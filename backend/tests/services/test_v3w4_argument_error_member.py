"""v3 w4 — a malformed tool call is told to the member as wrong arguments.

A call refused at argument validation settles as a ``denied`` outcome (the
decision ledger is unchanged), but the member view used to print the permission
sentence for it. The stored tool_result now carries the decision's typed
reason codes for denied outcomes, and the shared member projection picks the
argument-error sentence from the exact code ``invalid_tool_arguments``. Rows
stored without reason codes, and every other refusal, keep today's behaviour.
"""

from __future__ import annotations

import copy
import json

import pytest

from app.services.session_event_contract import (
    MEMBER_PERMISSION_DENIED_MESSAGE,
    _apply_member_tool_summary,
    member_permission_payload,
)
from app.tools.collector import collect_tools
from app.tools.result_envelope import _ERROR_COPY
from app.tools.service import _validate_tool_arguments_block
from tests.services.test_member_tool_summary import _native_row, _operator_payload, _user_payload

PERMISSION = "当前没有权限完成这次操作。"
ARGUMENTS = "这次操作缺少必要信息，或提供的信息不正确。"
ARGUMENT_REFUSAL_REASON_CODE = "invalid_tool_arguments"


def _refused_row(tool_name: str, arguments: dict, *, reason_codes=None):
    # The validator caches the registered schemas on first use; build them from
    # the full registry so this file never leaves a partial cache for later tests.
    collect_tools()
    block = _validate_tool_arguments_block(tool_name, arguments)
    assert block is not None, "the fixture arguments must be refused by the real validator"
    row = _native_row(tool_name, block, outcome="denied")
    if reason_codes is not None:
        row.metadata_json["v2_payload"]["reason_codes"] = reason_codes
    return row


def test_member_copy_is_the_envelope_argument_sentence_and_not_the_permission_sentence():
    from app.services.session_event_contract import ARGUMENT_REFUSAL_REASON_CODE as code
    from app.services.session_event_contract import MEMBER_ARGUMENT_ERROR_MESSAGE

    assert MEMBER_ARGUMENT_ERROR_MESSAGE == ARGUMENTS == _ERROR_COPY["invalid_tool_arguments"][0]
    assert MEMBER_PERMISSION_DENIED_MESSAGE == PERMISSION == _ERROR_COPY["auth_or_permission"][0]
    assert code == ARGUMENT_REFUSAL_REASON_CODE == "invalid_tool_arguments"


@pytest.mark.parametrize(
    "arguments",
    [
        {"path": "workspace/report.md"},
        {"path": "workspace/report.md", "new_string": "after"},
        {"path": "workspace/report.md", "old_text": 3, "new_text": "after"},
    ],
)
def test_edit_file_argument_refusal_carries_the_typed_argument_class_for_the_member(arguments):
    row = _refused_row("edit_file", arguments, reason_codes=[ARGUMENT_REFUSAL_REASON_CODE])
    payload = row.metadata_json["v2_payload"]
    before = copy.deepcopy(payload)
    member = _user_payload(row)
    assert member["outcome"] == "denied"
    assert member["member_summary"] == {"kind": "file_edit", "state": "not_done", "error_class": "invalid_tool_arguments"}
    assert member["content"] == member["result"] == member["model_visible_content"] == ""
    # Only the one member-safe code is kept, so a second pass decides the same.
    assert member["reason_codes"] == ["invalid_tool_arguments"]
    assert PERMISSION not in json.dumps(member, ensure_ascii=False)
    assert _apply_member_tool_summary(member, item_kind="tool_result") == member
    assert member_permission_payload({"item_kind": "tool_result", "payload": dict(payload)})["payload"] == member
    # The stored row (the model's input) and the operator view keep the codes untouched.
    assert payload == before
    assert _operator_payload(row)["reason_codes"] == ["invalid_tool_arguments"]


def test_a_tool_without_a_member_kind_gets_the_argument_sentence_not_the_permission_sentence():
    row = _native_row("other_tool", "model-facing refusal teaching", outcome="denied")
    row.metadata_json["v2_payload"]["reason_codes"] = [ARGUMENT_REFUSAL_REASON_CODE]
    member = _user_payload(row)
    assert member["content"] == member["result"] == member["model_visible_content"] == ARGUMENTS
    assert "member_summary" not in member
    assert "model-facing" not in json.dumps(member, ensure_ascii=False)
    assert _apply_member_tool_summary(member, item_kind="tool_result") == member


@pytest.mark.parametrize("tool_name", ["edit_file", "other_tool"])
def test_a_real_permission_refusal_keeps_the_permission_sentence(tool_name):
    # A workspace path escape settles as denied with its own reason code.
    row = _native_row(tool_name, "model-facing refusal teaching", outcome="denied")
    row.metadata_json["v2_payload"]["reason_codes"] = ["workspace_path_authority_denied"]
    member = _user_payload(row)
    summary = member.get("member_summary") or {}
    assert "error_class" not in summary
    if tool_name == "edit_file":
        assert summary == {"kind": "file_edit", "state": "not_done"}
        assert member["content"] == member["result"] == ""
    else:
        assert member["content"] == member["result"] == member["model_visible_content"] == PERMISSION
    # Refusal reasons other than the argument code never ride in the member view.
    assert "reason_codes" not in member
    assert "workspace_path_authority_denied" not in json.dumps(member)
    assert _apply_member_tool_summary(member, item_kind="tool_result") == member


@pytest.mark.parametrize("tool_name", ["edit_file", "other_tool"])
def test_an_older_denied_row_without_reason_codes_is_unchanged(tool_name):
    row = _native_row(tool_name, "model-facing refusal teaching", outcome="denied")
    member = _user_payload(row)
    assert "reason_codes" not in member
    assert "error_class" not in (member.get("member_summary") or {})
    if tool_name == "other_tool":
        assert member["content"] == member["result"] == PERMISSION
    else:
        assert member["member_summary"] == {"kind": "file_edit", "state": "not_done"}


def test_an_argument_reason_on_a_row_that_was_not_denied_is_ignored():
    # The code only means something on a denied outcome.
    row = _native_row("edit_file", "ok", outcome="success")
    row.metadata_json["v2_payload"]["reason_codes"] = [ARGUMENT_REFUSAL_REASON_CODE]
    member = _user_payload(row)
    assert "error_class" not in (member.get("member_summary") or {})
