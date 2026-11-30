"""A stored refinement receipt binds to the prompt it was made with: the current one or any earlier one.

Receipts keep the exact request they were made with. The blueprint prompt has been rewritten twice (wave 2 rewrote the
examples in plain voice, wave 3 named the audit words no field may use), so older receipts carry texts the current
prompt no longer has; every earlier text must still bind, an edited one must not.
"""

from __future__ import annotations

import hashlib
import json
from types import SimpleNamespace
from unittest.mock import AsyncMock
from uuid import uuid4

import pytest

# sha256 of _SOUL_REFINE_PROMPT as it stood at e7f788193 (`git show e7f788193:backend/app/tools/handlers/hr.py`).
PREVIOUS_PROMPT_SHA256 = "41e13fbd670d74b3141a481c61ed2578e2bd7a539d57daab7e3401ba17d62f96"
# sha256 of _SOUL_REFINE_PROMPT as UI v3 wave 2 left it (22e133755), the text receipts made during wave 2 carry.
WAVE2_PROMPT_SHA256 = "324b3ea71de883456bbf151ae277dee89cd28119fc1c77dbd920e48a832e1e3e"

BLUEPRINT = {
    "name": "小研",
    "role_description": "投研分析师",
    "personality": "严谨",
    "boundaries": "",
    "primary_users": ["投资经理"],
    "core_outputs": ["研报"],
}
MODEL_OUTPUT = {
    "role_description": "我帮投资经理筛选值得深入研究的公司，主要看一级市场的 AI 基础设施项目。",
    "personality": "我先说结论，再给依据。\n数字拿不准时，我直接说还要查什么。",
    "first_tasks": ["整理本周融资最多的五家公司。", "选一家公司列出主要竞争对手。", "写一份本周行业简报。"],
}


async def _made_with(monkeypatch, prompt: str) -> dict:
    """Make a refinement receipt with the real refinement code while it uses `prompt`."""
    from app.tools.handlers import hr

    async def model_call(**_kwargs):
        return {"choices": [{"message": {"content": json.dumps(MODEL_OUTPUT, ensure_ascii=False)}}]}

    capture: dict = {}
    with monkeypatch.context() as patched:
        patched.setattr("app.services.llm_client.chat_complete", model_call)
        patched.setattr(hr, "_SOUL_REFINE_PROMPT", prompt)
        output = await hr._refine_soul_inputs(
            **BLUEPRINT,
            model_config={"provider": "openai", "model": "refine-test", "api_key": "test-key"},
            source_capture=capture,
        )
    assert capture["status"] == "completed"
    return {"call": capture, "output": output}


async def _is_bound(made: dict) -> bool:
    from app.services.employee_creation_sources import _refinement_is_bound
    from app.services.hr_creation_service import _step_input_hash

    draft = SimpleNamespace(
        id=uuid4(),
        tenant_id=uuid4(),
        blueprint_hash="blueprint-hash",
        blueprint_json=BLUEPRINT,
        provisioning_json={"refined_inputs": made["output"]},
    )
    refinement = {"draft_id": str(draft.id), "blueprint_hash": draft.blueprint_hash, "call": made["call"]}
    step = SimpleNamespace(
        input_hash=_step_input_hash(draft.blueprint_hash, "model"),
        receipt_json={"model_used": True, "refinement": refinement},
    )
    return await _refinement_is_bound(SimpleNamespace(scalar=AsyncMock(return_value=step)), draft=draft, refinement=refinement)


def test_previous_prompt_is_kept_byte_for_byte_and_differs_from_the_current_one():
    from app.services.employee_creation_sources import _PREVIOUS_SOUL_REFINE_PROMPT
    from app.tools.handlers.hr import _SOUL_REFINE_PROMPT

    assert hashlib.sha256(_PREVIOUS_SOUL_REFINE_PROMPT.encode("utf-8")).hexdigest() == PREVIOUS_PROMPT_SHA256
    assert _SOUL_REFINE_PROMPT != _PREVIOUS_SOUL_REFINE_PROMPT


def test_wave2_prompt_is_kept_byte_for_byte_and_is_not_the_current_one():
    from app.services.employee_creation_sources import (
        _EARLIER_SOUL_REFINE_PROMPTS,
        _PREVIOUS_SOUL_REFINE_PROMPT,
        _WAVE2_SOUL_REFINE_PROMPT,
    )
    from app.tools.handlers.hr import _SOUL_REFINE_PROMPT

    assert hashlib.sha256(_WAVE2_SOUL_REFINE_PROMPT.encode("utf-8")).hexdigest() == WAVE2_PROMPT_SHA256
    assert _SOUL_REFINE_PROMPT != _WAVE2_SOUL_REFINE_PROMPT
    assert set(_EARLIER_SOUL_REFINE_PROMPTS) == {_WAVE2_SOUL_REFINE_PROMPT, _PREVIOUS_SOUL_REFINE_PROMPT}


async def test_receipt_made_with_the_current_prompt_binds(monkeypatch):
    from app.tools.handlers.hr import _SOUL_REFINE_PROMPT

    # v3 w2: the current prompt is the rewritten one, not the text older receipts carry.
    assert hashlib.sha256(_SOUL_REFINE_PROMPT.encode("utf-8")).hexdigest() != PREVIOUS_PROMPT_SHA256
    # v3 w3: and it is no longer the wave-2 text either.
    assert hashlib.sha256(_SOUL_REFINE_PROMPT.encode("utf-8")).hexdigest() != WAVE2_PROMPT_SHA256
    assert await _is_bound(await _made_with(monkeypatch, _SOUL_REFINE_PROMPT))


async def test_receipt_made_with_the_wave2_prompt_still_binds(monkeypatch):
    from app.services.employee_creation_sources import _WAVE2_SOUL_REFINE_PROMPT

    assert await _is_bound(await _made_with(monkeypatch, _WAVE2_SOUL_REFINE_PROMPT))


async def test_receipt_made_with_the_previous_prompt_still_binds(monkeypatch):
    from app.services.employee_creation_sources import _PREVIOUS_SOUL_REFINE_PROMPT

    assert await _is_bound(await _made_with(monkeypatch, _PREVIOUS_SOUL_REFINE_PROMPT))


@pytest.mark.parametrize("which", ["current", "wave2", "previous"])
async def test_receipt_made_with_an_edited_prompt_does_not_bind(monkeypatch, which):
    from app.services.employee_creation_sources import _PREVIOUS_SOUL_REFINE_PROMPT, _WAVE2_SOUL_REFINE_PROMPT
    from app.tools.handlers.hr import _SOUL_REFINE_PROMPT

    base = {"current": _SOUL_REFINE_PROMPT, "wave2": _WAVE2_SOUL_REFINE_PROMPT, "previous": _PREVIOUS_SOUL_REFINE_PROMPT}[which]
    assert await _is_bound(await _made_with(monkeypatch, base))
    assert not await _is_bound(await _made_with(monkeypatch, base.replace("</role>", "Be brief.\n</role>", 1)))
