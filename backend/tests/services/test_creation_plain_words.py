"""Unit tests for deterministic plain-words replacement in generated colleague fields."""

from __future__ import annotations

import json
from types import SimpleNamespace
from unittest.mock import AsyncMock
from uuid import uuid4

import pytest

AUDIT_WORDS = ("可回溯", "口径", "待确认", "如实说明")


def test_replace_audit_words_maps_all_four_words_and_preserves_other_bytes():
    from app.services.plain_words import AUDIT_WORD_REPLACEMENTS, replace_audit_words

    assert dict(AUDIT_WORD_REPLACEMENTS) == {
        "可回溯": "能查到出处",
        "口径": "统计方式",
        "待确认": "还没核实",
        "如实说明": "直接说明",
    }

    original = (
        "工作方式：以可回溯的事实为先。\n"
        "仅在统计口径一致时计算同比；冲突处标注「待确认」，做不到的部分如实说明。\n"
        "Partial tokens: 回溯 确认 说明 口 径, ASCII & punctuation! 123\t"
    )
    expected = (
        "工作方式：以能查到出处的事实为先。\n"
        "仅在统计统计方式一致时计算同比；冲突处标注「还没核实」，做不到的部分直接说明。\n"
        "Partial tokens: 回溯 确认 说明 口 径, ASCII & punctuation! 123\t"
    )

    replaced = replace_audit_words(original)
    assert replaced == expected
    assert not [word for word in AUDIT_WORDS if word in replaced]
    # Idempotent and byte-for-byte stable on clean text
    assert replace_audit_words(replaced) == replaced
    assert replace_audit_words("") == ""
    clean = "普通中文、English 123\r\n  leading/trailing spaces  "
    assert replace_audit_words(clean) == clean


def test_blueprint_preview_replaces_audit_words_in_generated_fields_and_keeps_name():
    from app.services.hr_creation_service import canonical_hr_blueprint_hash
    from app.tools.handlers.hr import _build_blueprint_preview_payload

    payload = _build_blueprint_preview_payload(
        {
            "name": "口径核对助手",
            "role_description": "以可回溯事实为先，统一口径，缺失项标待确认并如实说明。",
            "personality": "先给结论；口径冲突时如实说明，缺数标待确认并保持可回溯。",
            "boundaries": "未核实项必须标待确认；不允许隐瞒口径差异，要如实说明且可回溯。",
            "primary_users": ["销售团队（需要可回溯的统一口径数据）"],
            "core_outputs": ["每周周报（含待确认清单与如实说明）"],
            "welcome_message": "你好，我会提供可回溯的统一口径周报，缺项标待确认并如实说明。",
            "focus_content": "整理本周可回溯数据并核对口径，标出待确认项后如实说明。",
            "heartbeat_topics": "跟踪口径变化、待确认事项、可回溯来源并如实说明。",
            "company_charter": {
                "goals": ["确保可回溯"],
                "boundaries": ["统一口径"],
                "escalation": ["待确认项如实说明"],
            },
            "owner_agency_charter": {
                "full_authority": ["整理可回溯草稿"],
                "confirm_first": ["变更口径前请确认"],
                "never_do": ["把待确认写成定论而不如实说明"],
            },
            "triggers": [
                {
                    "name": "weekly_check",
                    "type": "cron",
                    "config": {"expr": "0 9 * * 1"},
                    "reason": "每周检查可回溯数据与口径差异，标出待确认项并如实说明。",
                }
            ],
        }
    )

    bp = payload["blueprint"]
    # Member-chosen name is preserved as typed.
    assert bp["name"] == "口径核对助手"
    # Hash binds the replaced blueprint.
    assert payload["blueprint_hash"] == canonical_hr_blueprint_hash(bp)

    generated_texts = [
        bp["role_description"],
        bp["personality"],
        bp["boundaries"],
        *bp["primary_users"],
        *bp["core_outputs"],
        bp["welcome_message"],
        bp["focus_content"],
        bp["heartbeat_topics"],
        *bp["company_charter"]["goals"],
        *bp["company_charter"]["boundaries"],
        *bp["company_charter"]["escalation"],
        *bp["owner_agency_charter"]["full_authority"],
        *bp["owner_agency_charter"]["confirm_first"],
        *bp["owner_agency_charter"]["never_do"],
        bp["triggers"][0]["reason"],
        payload["summary"]["mission"],
        *payload["summary"]["primary_users"],
        *payload["summary"]["core_outputs"],
        payload["summary"]["first_mission"],
    ]
    for text in generated_texts:
        assert not [word for word in AUDIT_WORDS if word in text], f"audit word leaked in: {text}"

    assert bp["role_description"] == "以能查到出处事实为先，统一统计方式，缺失项标还没核实并直接说明。"
    # Round-trip is idempotent and keeps the exact hash.
    round_trip = _build_blueprint_preview_payload(dict(bp))
    assert round_trip["blueprint"] == bp
    assert round_trip["blueprint_hash"] == payload["blueprint_hash"]


@pytest.mark.asyncio
async def test_soul_refinement_replaces_audit_words_before_receipt_binding(monkeypatch):
    from app.services.employee_creation_sources import _refinement_is_bound
    from app.services.hr_creation_service import _step_input_hash
    from app.tools.handlers import hr

    blueprint = hr._build_blueprint_preview_payload(
        {
            "name": "第五十二轮助手",
            "role_description": "销售周报助手",
            "personality": "直接",
            "boundaries": "只写草稿",
            "primary_users": ["销售团队"],
            "core_outputs": ["周报"],
        }
    )["blueprint"]

    dirty_model_output = {
        "role_description": "我负责整理每周销售数据，所有结论保持可回溯，统一统计口径，缺项标待确认并如实说明。",
        "personality": "先说结论。\n数据保持可回溯，口径不同时如实说明，没核实的标待确认。",
        "boundaries": "绝不编造数据；口径冲突标待确认，做不到的部分如实说明，结论必须可回溯。",
        "primary_users": ["销售主管（需要可回溯且口径统一的周报，待确认项如实说明）"],
        "core_outputs": ["每周销售周报（附可回溯来源、统一口径说明、待确认清单与如实说明）"],
        "quality_standards": ["结论可回溯、口径一致、待确认清晰、局限如实说明"],
        "first_tasks": [
            "核对本周可回溯销售表",
            "梳理统计口径差异与待确认项",
            "如实说明缺口并输出周报草稿",
        ],
    }

    async def fake_chat_complete(**_kwargs):
        return {"choices": [{"message": {"content": json.dumps(dirty_model_output, ensure_ascii=False)}}]}

    monkeypatch.setattr("app.services.llm_client.chat_complete", fake_chat_complete)

    capture: dict = {}
    output = await hr._refine_soul_inputs(
        name=blueprint["name"],
        role_description=blueprint["role_description"],
        personality=blueprint["personality"],
        boundaries=blueprint["boundaries"],
        primary_users=blueprint["primary_users"],
        core_outputs=blueprint["core_outputs"],
        model_config={"provider": "openai", "model": "refine-test", "api_key": "test-key"},
        source_capture=capture,
    )

    assert capture["status"] == "completed"
    assert capture["output"] == output
    for key in ("role_description", "personality", "boundaries"):
        assert not [word for word in AUDIT_WORDS if word in output[key]], f"{key} leaked: {output[key]}"
    for key in ("primary_users", "core_outputs", "quality_standards", "first_tasks"):
        for item in output[key]:
            assert not [word for word in AUDIT_WORDS if word in item], f"{key} leaked: {item}"

    assert "能查到出处" in output["role_description"]
    assert "统计方式" in output["role_description"]
    assert "还没核实" in output["role_description"]
    assert "直接说明" in output["role_description"]

    # The refinement receipt must verify cleanly with the replaced output.
    draft = SimpleNamespace(
        id=uuid4(),
        tenant_id=uuid4(),
        blueprint_hash="bp-test-hash",
        blueprint_json=blueprint,
        provisioning_json={"refined_inputs": output},
    )
    refinement = {"draft_id": str(draft.id), "blueprint_hash": draft.blueprint_hash, "call": capture}
    step = SimpleNamespace(
        input_hash=_step_input_hash(draft.blueprint_hash, "model"),
        receipt_json={"model_used": True, "refinement": refinement},
    )
    bound = await _refinement_is_bound(
        SimpleNamespace(scalar=AsyncMock(return_value=step)),
        draft=draft,
        refinement=refinement,
    )
    assert bound is True


def test_member_typed_soul_rendering_keeps_audit_words_as_typed():
    from app.services.agent_manager import _render_agent_soul_from_blueprint

    typed_name = "口径核对助手"
    typed_role = "按公司统一口径核对数据，缺失项标待确认、保留可回溯记录并如实说明。"
    soul = _render_agent_soul_from_blueprint(
        agent_name=typed_name,
        role_description=typed_role,
        creator_name="测试成员",
        created_at="2026-11-30",
        personality="按口径核对",
        boundaries="待确认项不外发",
    )
    assert typed_name in soul
    assert typed_role in soul
    assert "按口径核对" in soul
    assert "待确认项不外发" in soul
