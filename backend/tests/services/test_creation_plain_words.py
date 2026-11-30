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

    # v3 w4: round 2 maps 可回溯性→能查到出处 (longest-first) and 口径→标准 so phrases like 统计口径/对外口径 read naturally.
    assert dict(AUDIT_WORD_REPLACEMENTS) == {
        "可回溯性": "能查到出处",
        "可回溯": "能查到出处",
        "口径": "标准",
        "待确认": "还没核实",
        "如实说明": "直接说明",
    }

    original = (
        "工作方式：以可回溯的事实为先，保证结论的可回溯性。\n"
        "仅在统计口径一致且基期数据齐全时计算同比；对外口径与统一口径冲突处标注「待确认」，做不到的部分如实说明。\n"
        "相邻词：口径待确认、可回溯性如实说明。\n"
        "Partial tokens: 回溯 确认 说明 口 径, ASCII & punctuation! 123\t"
    )
    expected = (
        "工作方式：以能查到出处的事实为先，保证结论的能查到出处。\n"
        "仅在统计标准一致且基期数据齐全时计算同比；对外标准与统一标准冲突处标注「还没核实」，做不到的部分直接说明。\n"
        "相邻词：标准还没核实、能查到出处直接说明。\n"
        "Partial tokens: 回溯 确认 说明 口 径, ASCII & punctuation! 123\t"
    )

    replaced = replace_audit_words(original)
    assert replaced == expected
    assert "能查到出处性" not in replaced
    assert "统计统计方式" not in replaced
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
            "personality": "先给结论；口径冲突时如实说明，缺数标待确认并保持可回溯性。",
            "boundaries": "未核实项必须标待确认；不允许隐瞒对外口径差异，要如实说明且可回溯。",
            # v3 w4: round 2 leaves primary_users untouched in blueprint preview because direct creation passes requester.display_name.
            "primary_users": ["口径组 张三"],
            "core_outputs": ["每周周报（含待确认清单与如实说明）"],
            "welcome_message": "你好，我会提供可回溯的统一口径周报，缺项标待确认并如实说明。",
            "focus_content": "整理本周可回溯数据并核对口径，标出待确认项后如实说明。",
            "heartbeat_topics": "跟踪口径变化、待确认事项、可回溯来源并如实说明。",
            "company_charter": {
                "goals": ["确保可回溯性"],
                "boundaries": ["统一口径"],
                "escalation": ["待确认项如实说明"],
            },
            "owner_agency_charter": {
                "full_authority": ["整理可回溯草稿"],
                "confirm_first": ["变更对外口径前请确认"],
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
            "source_attributions": [
                {
                    "field": "role_description",
                    "source_type": "suggested_by_general_knowledge",
                    "value_summary": "默认按统一口径整理，保证可回溯性并如实说明。",
                },
                {
                    "field": "boundaries",
                    "source_type": "unknown_or_needs_company_source",
                    "value_summary": "对外口径与待确认事项需要公司知识库补充。",
                },
            ],
        }
    )

    bp = payload["blueprint"]
    # Member-chosen name and member display name in primary_users are preserved as typed.
    assert bp["name"] == "口径核对助手"
    assert bp["primary_users"] == ["口径组 张三"]
    assert payload["summary"]["primary_users"] == ["口径组 张三"]
    # Hash binds the replaced blueprint (including source_attributions).
    assert payload["blueprint_hash"] == canonical_hr_blueprint_hash(bp)

    generated_texts = [
        bp["role_description"],
        bp["personality"],
        bp["boundaries"],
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
        *(item["value_summary"] for item in bp["source_attributions"]),
        *(item["value_summary"] for item in payload["knowledge_debt"]),
        payload["summary"]["mission"],
        *payload["summary"]["core_outputs"],
        payload["summary"]["first_mission"],
    ]
    for text in generated_texts:
        assert not [word for word in AUDIT_WORDS if word in text], f"audit word leaked in: {text}"

    # v3 w4: round 2 maps 口径→标准.
    assert bp["role_description"] == "以能查到出处事实为先，统一标准，缺失项标还没核实并直接说明。"
    assert bp["source_attributions"][0]["value_summary"] == "默认按统一标准整理，保证能查到出处并直接说明。"
    assert bp["source_attributions"][1]["value_summary"] == "对外标准与还没核实事项需要公司知识库补充。"
    assert payload["knowledge_debt"][0]["value_summary"] == "对外标准与还没核实事项需要公司知识库补充。"
    # Round-trip is idempotent and keeps the exact hash.
    round_trip = _build_blueprint_preview_payload(dict(bp))
    assert round_trip["blueprint"] == bp
    assert round_trip["blueprint_hash"] == payload["blueprint_hash"]


def test_source_attributions_value_summary_replaced_before_blueprint_hash():
    from app.services.hr_creation_service import canonical_hr_blueprint_hash
    from app.tools.handlers.hr import _build_blueprint_preview_payload

    payload = _build_blueprint_preview_payload(
        {
            "name": "销售助手",
            "role_description": "整理销售周报。",
            "source_attributions": [
                {
                    "field": "role_description",
                    "source_type": "suggested_by_general_knowledge",
                    "value_summary": "按统计口径与统一口径汇总，保证可回溯性，缺口如实说明。",
                },
                {
                    "field": "boundaries",
                    "source_type": "unknown_or_needs_company_source",
                    "value_summary": "对外口径冲突项先标待确认，保留可回溯记录。",
                },
            ],
        }
    )

    bp = payload["blueprint"]
    assert payload["blueprint_hash"] == canonical_hr_blueprint_hash(bp)
    assert bp["source_attributions"][0]["value_summary"] == "按统计标准与统一标准汇总，保证能查到出处，缺口直接说明。"
    assert bp["source_attributions"][1]["value_summary"] == "对外标准冲突项先标还没核实，保留能查到出处记录。"
    assert payload["knowledge_debt"][0]["value_summary"] == "对外标准冲突项先标还没核实，保留能查到出处记录。"
    for item in (*bp["source_attributions"], *payload["knowledge_debt"]):
        assert not [word for word in AUDIT_WORDS if word in item["value_summary"]]


@pytest.mark.asyncio
@pytest.mark.parametrize("ensure_ascii", [False, True])
async def test_soul_refinement_replaces_audit_words_before_receipt_binding(monkeypatch, ensure_ascii):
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
        "role_description": "我负责整理每周销售数据，所有结论保持可回溯性，统一统计口径，缺项标待确认并如实说明。",
        "personality": "先说结论。\n数据保持可回溯，对外口径不同时如实说明，没核实的标待确认。",
        "boundaries": "绝不编造数据；口径冲突标待确认，做不到的部分如实说明，结论必须可回溯。",
        "primary_users": ["销售主管（需要可回溯且口径统一的周报，待确认项如实说明）"],
        "core_outputs": ["每周销售周报（附可回溯来源、统一口径说明、待确认清单与如实说明）"],
        "quality_standards": ["结论可回溯性高、统计口径一致、待确认清晰、局限如实说明"],
        "first_tasks": [
            "核对本周可回溯销售表",
            "梳理统计口径差异与待确认项",
            "如实说明缺口并输出周报草稿",
        ],
    }

    async def fake_chat_complete(**_kwargs):
        return {"choices": [{"message": {"content": json.dumps(dirty_model_output, ensure_ascii=ensure_ascii)}}]}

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

    # v3 w4: round 2 maps 可回溯性→能查到出处 and 口径→标准.
    assert output["role_description"] == (
        "我负责整理每周销售数据，所有结论保持能查到出处，统一统计标准，缺项标还没核实并直接说明。"
    )
    assert output["primary_users"] == ["销售主管（需要能查到出处且标准统一的周报，还没核实项直接说明）"]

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
