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
from app.models.user import User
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
        "仅在统计口径一致且基期数据齐全时计算核心指标的同比与环比，并只呈现可由数据验证的变化因素；"
        "对数据缺失项、异常值与口径冲突显式标注「待确认」，做不到的部分如实说明，绝不以推测或估算补数。"
    )
    expected_run52_role = (
        "你是「[E2E] 第五十二轮助手」，面向销售团队的每周销售数据整理数字员工。\n\n"
        "工作方式：以能查到出处的事实为先，所有结论都能指回原始数据。"
        "仅在统计标准一致且基期数据齐全时计算核心指标的同比与环比，并只呈现可由数据验证的变化因素；"
        "对数据缺失项、异常值与标准冲突显式标注「还没核实」，做不到的部分直接说明，绝不以推测或估算补数。"
    )
    initial = await _direct_call(
        context,
        name="[E2E] 第五十二轮助手",
        role_description=run52_role,
        core_outputs=["可回溯的每周销售汇总表（附待确认清单）"],
        boundaries="所有口径差异必须如实说明，缺失项标注待确认，保持可回溯性。",
    )
    assert initial.get("draft_status") == "confirmed", initial
    assert initial["blueprint"]["name"] == "[E2E] 第五十二轮助手"
    assert initial["blueprint"]["role_description"] == expected_run52_role
    assert initial["blueprint"]["boundaries"] == "所有标准差异必须直接说明，缺失项标注还没核实，保持能查到出处。"
    assert initial["blueprint"]["core_outputs"] == ["能查到出处的每周销售汇总表（附还没核实清单）"]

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
    refined_role_long = (
        "你是「[E2E] 第五十二轮助手」，面向销售团队的每周销售数据整理数字员工。\n\n"
        "工作方式：以可回溯的事实为先，保证每条结论的可回溯性，所有结论都能指回原始数据。"
        "仅在统计口径一致且基期数据齐全时计算核心指标的同比与环比，并只呈现可由数据验证的变化因素；"
        "对数据缺失项、异常值与对外口径冲突显式标注「待确认」，做不到的部分如实说明，绝不以推测或估算补数。"
    )
    expected_refined_role_long = (
        "你是「[E2E] 第五十二轮助手」，面向销售团队的每周销售数据整理数字员工。\n\n"
        "工作方式：以能查到出处的事实为先，保证每条结论的能查到出处，所有结论都能指回原始数据。"
        "仅在统计标准一致且基期数据齐全时计算核心指标的同比与环比，并只呈现可由数据验证的变化因素；"
        "对数据缺失项、异常值与对外标准冲突显式标注「还没核实」，做不到的部分直接说明，绝不以推测或估算补数。"
    )
    refined_role = (
        refined_role_long
        if refine_longer
        else "整理销售周报，口径统一且可回溯，缺项标待确认并如实说明。"
    )
    expected_stored_role = expected_refined_role_long if refine_longer else expected_run52_role
    refined_with_audit_words = {
        "role_description": refined_role,
        "personality": "先给结论。\n数字保持可回溯。\n口径冲突时如实说明。\n缺项标待确认。",
        "boundaries": "不编造来源；口径不一致时标待确认并如实说明，保证结论可回溯性。",
        "primary_users": ["销售团队（需要可回溯且口径统一的周报）"],
        "core_outputs": ["每周销售周报（附待确认事项与如实说明）"],
        "quality_standards": ["每条结论可回溯、统计口径一致、待确认清晰、局限如实说明"],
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
        # v3 w4: round 2 asserts exact natural stored text for the run 52 sentence.
        assert employee.role_description == expected_stored_role
        assert not [w for w in AUDIT_WORDS if w in (employee.role_description or "")], employee.role_description

        # Stored soul.md has none of the four audit words.
        soul_path = agent_manager._agent_dir(employee.id) / "soul.md"
        soul_text = soul_path.read_text(encoding="utf-8")
        assert not [w for w in AUDIT_WORDS if w in soul_text], soul_text
        assert "能查到出处性" not in soul_text
        assert "统计统计方式" not in soul_text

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


async def test_direct_creation_preserves_member_display_name_in_primary_users(
    direct_origin,
    owner_sessionmaker,
    app_user_sessionmaker,
    monkeypatch,
):
    from app.services.agent_manager import agent_manager
    from app.services.hr_provisioning_runtime import execute_claimed_hr_provisioning

    user, context, _model_id, _input_id = direct_origin
    member_display_name = "口径组 张三"
    async with owner_sessionmaker() as db:
        db_user = await db.get(User, user.id)
        db_user.display_name = member_display_name
        await db.commit()

    initial = await _direct_call(
        context,
        name="周报小助手",
        role_description="按统计口径整理周报，缺项标待确认并如实说明，保证可回溯性。",
        core_outputs=["销售周报"],
        boundaries="只写草稿。",
    )
    assert initial.get("draft_status") == "confirmed", initial
    assert initial["blueprint"]["primary_users"] == [member_display_name]
    assert initial["summary"]["primary_users"] == [member_display_name]
    assert initial["blueprint"]["role_description"] == "按统计标准整理周报，缺项标还没核实并直接说明，保证能查到出处。"

    # When refinement omits primary_users, the member's own display name stays unchanged through provisioning.
    async def fake_chat_complete(**_kwargs):
        return {
            "choices": [
                {
                    "message": {
                        "content": json.dumps(
                            {
                                "role_description": "短描述",
                                "personality": "先说结论。",
                                "boundaries": "只写草稿。",
                                "primary_users": [],
                                "core_outputs": ["销售周报"],
                                "quality_standards": ["结论清楚"],
                                "first_tasks": ["整理本周数据", "检查空项", "输出周报草稿"],
                            },
                            ensure_ascii=False,
                        )
                    }
                }
            ]
        }

    monkeypatch.setattr("app.services.llm_client.chat_complete", fake_chat_complete)

    task_id = uuid.UUID(initial["provisioning_task_id"])
    async with owner_sessionmaker() as db:
        task = await db.get(RuntimeTask, task_id)
        task.status = "running"
        task.claimed_by = "plainwords-display-name-worker"
        task.claim_version = 1
        await db.commit()

    assert await execute_claimed_hr_provisioning(task_id) == "completed"

    async with app_user_sessionmaker() as db:
        await pin_rls_tenant_context(db, user.tenant_id)
        draft = await db.get(HrCreationDraft, uuid.UUID(initial["blueprint_id"]))
        assert draft is not None and draft.status == "completed"
        assert draft.blueprint_json["primary_users"] == [member_display_name]
        assert draft.provisioning_json["refined_inputs"]["primary_users"] == [member_display_name]
        employee = await db.get(Agent, draft.created_agent_id)
        assert employee is not None
        soul_text = (agent_manager._agent_dir(employee.id) / "soul.md").read_text(encoding="utf-8")
        assert member_display_name in soul_text


async def test_manual_agent_create_post_endpoint_keeps_audit_words_as_typed(
    direct_origin,
    owner_sessionmaker,
    app_user_sessionmaker,
):
    from app.services.agent_manager import agent_manager

    user, _context, model_id, _input_id = direct_origin
    async with owner_sessionmaker() as db:
        db_user = await db.get(User, user.id)
        db_user.role = "org_admin"
        await db.commit()
        admin_user = await db.get(User, user.id)

    typed_name = "口径核对助手"
    typed_role = "按公司统一口径核对数据，缺失项标待确认、保留可回溯性记录并如实说明。"
    typed_personality = "按统计口径与对外口径逐项核对，如实说明差异。"
    typed_boundaries = "待确认项不外发，必须保持可回溯。"

    async with _agents_client(admin_user, app_user_sessionmaker) as client:
        response = await client.post(
            "/api/agents/",
            json={
                "name": typed_name,
                "role_description": typed_role,
                "personality": typed_personality,
                "boundaries": typed_boundaries,
                "primary_model_id": str(model_id),
                "permission_scope_type": "company",
                "permission_access_level": "use",
            },
        )
        assert response.status_code == 201, response.text
        body = response.json()
        assert body["name"] == typed_name
        assert body["role_description"] == typed_role
        created_id = uuid.UUID(body["id"])

    async with owner_sessionmaker() as db:
        saved = await db.get(Agent, created_id)
        assert saved is not None
        assert saved.name == typed_name
        assert saved.role_description == typed_role

    soul_text = (agent_manager._agent_dir(created_id) / "soul.md").read_text(encoding="utf-8")
    assert typed_name in soul_text
    assert typed_role in soul_text
    assert typed_personality in soul_text
    assert typed_boundaries in soul_text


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
