"""End-to-end PostgreSQL tests for plain-words replacement during colleague creation."""

from __future__ import annotations

import hashlib
import json
import uuid

import pytest
from fastapi import FastAPI
from httpx import ASGITransport, AsyncClient
from sqlalchemy import select

from app.api.agents import router as agents_router
from app.core.security import get_current_user
from app.database import get_db, pin_rls_tenant_context
from app.models.agent import Agent
from app.models.config_revision import ConfigRevision
from app.models.hr_creation import HrCreationDraft
from app.models.runtime_task import RuntimeTask
from app.models.session_v2 import SessionToolInvocation
from tests.integration import test_m1g_originated_creation_postgres as creation

origin = creation.origin
direct_origin = creation.direct_origin
_direct_call = creation._direct_call

pytestmark = pytest.mark.usefixtures("migrated_pg_url")

AUDIT_WORDS = ("可回溯", "口径", "待确认", "如实说明")


def _agents_client(user, sessionmaker):
    async def scoped_db():
        async with sessionmaker() as db:
            await pin_rls_tenant_context(db, user.tenant_id)
            yield db
            await db.commit()

    app = FastAPI()
    app.include_router(agents_router, prefix="/api")
    app.dependency_overrides[get_current_user] = lambda: user
    app.dependency_overrides[get_db] = scoped_db
    return AsyncClient(transport=ASGITransport(app=app), base_url="http://plainwords")


@pytest.mark.parametrize("refine_longer", [True, False])
async def test_direct_creation_replaces_audit_words_and_verifies_receipts(
    direct_origin,
    owner_sessionmaker,
    app_user_sessionmaker,
    monkeypatch,
    refine_longer,
):
    from app.services.agent_context import _strip_primary_heading, agent_identity_content
    from app.services.agent_manager import agent_manager
    from app.services.employee_creation_sources import (
        creation_tool_result_bound,
        load_employee_creation_context,
    )
    from app.services.hr_provisioning_runtime import execute_claimed_hr_provisioning

    user, context, _model_id, _input_id = direct_origin

    # Mirror run 52 step 3: the creating assistant passes a long role_description
    # containing audit words, AND the refinement LLM emits either a longer or shorter
    # description also containing audit words.
    run52_role = (
        "你是「[E2E] 第五十二轮助手」，面向销售团队的每周销售数据整理数字员工。\n\n"
        "工作方式：以可回溯的事实为先，所有结论都能指回原始数据。"
        "仅在统计口径一致时计算同比与环比；对数据缺失项与口径冲突显式标注「待确认」，"
        "做不到的部分如实说明，绝不以推测补数。"
    )
    initial = await _direct_call(
        context,
        name="[E2E] 第五十二轮助手",
        role_description=run52_role,
        core_outputs=["可回溯的每周销售汇总表（附待确认清单）"],
        boundaries="所有口径差异必须如实说明，缺失项标注待确认，保持可回溯。",
    )
    assert initial.get("draft_status") == "confirmed", initial
    assert initial["blueprint"]["name"] == "[E2E] 第五十二轮助手"
    assert not [w for w in AUDIT_WORDS if w in initial["blueprint"]["role_description"]]
    assert not [w for w in AUDIT_WORDS if w in initial["blueprint"]["boundaries"]]
    assert not [w for w in AUDIT_WORDS if w in " ".join(initial["blueprint"]["core_outputs"])]

    # Tool result receipt binds cleanly even though blueprint text was sanitized.
    async with app_user_sessionmaker() as db:
        await pin_rls_tenant_context(db, user.tenant_id)
        invocation = await db.scalar(
            select(SessionToolInvocation).where(
                SessionToolInvocation.tenant_id == user.tenant_id,
                SessionToolInvocation.tool_name == "create_employee_from_request",
            )
        )
        assert invocation is not None
        assert await creation_tool_result_bound(
            db,
            tenant_id=user.tenant_id,
            agent_id=context.agent_id,
            invocation=invocation,
            content=json.dumps(initial, ensure_ascii=False, default=str),
        )

    # Also exercise the soul-refinement LLM returning all four audit words.
    refined_role = (
        "你是「[E2E] 第五十二轮助手」，面向销售团队的每周销售数据整理数字员工。"
        "工作方式：以可回溯的事实为先，所有结论都能指回原始数据；仅在统计口径一致时计算同比与环比，"
        "对缺失项与口径冲突标注「待确认」，做不到的部分如实说明，绝不以推测补数，且保留来源记录供核查。"
        if refine_longer
        else "整理销售周报，口径统一且可回溯，缺项标待确认并如实说明。"
    )
    refined_with_audit_words = {
        "role_description": refined_role,
        "personality": "先给结论。\n数字保持可回溯。\n口径冲突时如实说明。\n缺项标待确认。",
        "boundaries": "不编造来源；口径不一致时标待确认并如实说明，保证结论可回溯。",
        "primary_users": ["销售团队（需要可回溯且口径统一的周报）"],
        "core_outputs": ["每周销售周报（附待确认事项与如实说明）"],
        "quality_standards": ["每条结论可回溯、口径一致、待确认清晰、局限如实说明"],
        "first_tasks": [
            "整理本周可回溯销售数据",
            "核对统计口径并列待确认项",
            "如实说明数据缺口并写草稿",
        ],
    }

    async def fake_chat_complete(**_kwargs):
        return {
            "choices": [
                {"message": {"content": json.dumps(refined_with_audit_words, ensure_ascii=False)}}
            ]
        }

    monkeypatch.setattr("app.services.llm_client.chat_complete", fake_chat_complete)

    task_id = uuid.UUID(initial["provisioning_task_id"])
    async with owner_sessionmaker() as db:
        task = await db.get(RuntimeTask, task_id)
        task.status = "running"
        task.claimed_by = "plainwords-test-worker"
        task.claim_version = 1
        await db.commit()

    assert await execute_claimed_hr_provisioning(task_id) == "completed"

    async with app_user_sessionmaker() as db:
        await pin_rls_tenant_context(db, user.tenant_id)
        draft = await db.get(HrCreationDraft, uuid.UUID(initial["blueprint_id"]))
        assert draft is not None and draft.status == "completed"
        employee = await db.get(Agent, draft.created_agent_id)
        assert employee is not None

        assert employee.name == "[E2E] 第五十二轮助手"
        # Stored role_description has none of the four audit words.
        assert not [w for w in AUDIT_WORDS if w in (employee.role_description or "")], employee.role_description
        assert "能查到出处" in employee.role_description
        assert "统计方式" in employee.role_description
        assert "还没核实" in employee.role_description
        assert "直接说明" in employee.role_description

        # Stored soul.md has none of the four audit words.
        soul_path = agent_manager._agent_dir(employee.id) / "soul.md"
        soul_text = soul_path.read_text(encoding="utf-8")
        assert not [w for w in AUDIT_WORDS if w in soul_text], soul_text

        # Creation receipt revision exists with unbound=[] and verifies through load_employee_creation_context.
        revision = await db.scalar(
            select(ConfigRevision).where(
                ConfigRevision.tenant_id == user.tenant_id,
                ConfigRevision.entity_type == "agent_hr_bootstrap",
                ConfigRevision.entity_id == employee.id,
            )
        )
        assert revision is not None
        assert revision.content["unbound"] == []

        loaded = await load_employee_creation_context(
            db,
            tenant_id=user.tenant_id,
            agent_id=employee.id,
            user=user,
            runtime_request=None,
        )
        assert loaded["identity"] == agent_identity_content(employee.name, employee.role_description)
        assert loaded["soul"]["content_sha256"] == hashlib.sha256(soul_text.encode("utf-8")).hexdigest()
        assert loaded["soul"]["resource_sha256"] == hashlib.sha256(
            _strip_primary_heading(soul_text.strip()).strip().encode("utf-8")
        ).hexdigest()


async def test_member_typed_identity_update_keeps_audit_words_as_typed(
    direct_origin,
    owner_sessionmaker,
    app_user_sessionmaker,
):
    user, context, _model_id, _input_id = direct_origin
    typed_name = "口径核对专员"
    typed_role = "按公司口径整理数据，缺失项标待确认、保证可回溯并如实说明。"

    async with _agents_client(user, app_user_sessionmaker) as client:
        response = await client.patch(
            f"/api/agents/{context.agent_id}",
            json={"name": typed_name, "role_description": typed_role},
        )
        assert response.status_code == 200, response.text
        body = response.json()
        assert body["name"] == typed_name
        assert body["role_description"] == typed_role

    async with owner_sessionmaker() as db:
        saved = await db.get(Agent, context.agent_id)
        assert saved.name == typed_name
        assert saved.role_description == typed_role
