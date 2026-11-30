"""v3 w4 — a malformed tool call, end to end through the real pipeline and settlement.

The pipeline refuses a malformed ``edit_file`` call at argument validation with
a ``deny`` decision; the settlement stores it as a ``denied`` tool_result. The
stored row now carries the decision's reason codes, the member view tells the
member it was an argument error, and a real permission refusal still reads as
one.
"""

from __future__ import annotations

import json

import pytest

from tests.integration.test_m1g24_workspace_artifact_authority_postgres import (
    _prepare_write,
    native_workspace,  # noqa: F401
)

pytestmark = pytest.mark.usefixtures("migrated_pg_url")


async def _run_and_settle(n, db, arguments, *, tool_name="edit_file"):
    from app.services import session_tool_runtime
    from app.services.session_permission_runtime import _execution_evidence

    invocation, arguments, turn = await _prepare_write(db, n, tool_name=tool_name, arguments=arguments)
    trace: dict = {}
    raw = await n.service.execute(
        tool_name,
        arguments,
        agent_id=n.agent,
        user_id=n.user,
        session_id=str(n.session),
        runtime_task_id=str(n.run),
        turn_id=turn,
        tool_call_id=invocation.provider_tool_use_id,
        emit_runtime_hooks=False,
        trace_metadata_sink=trace,
    )
    events = await session_tool_runtime.complete_tool_invocation(
        db,
        tenant_id=n.tenant,
        agent_id=n.agent,
        session_id=n.session,
        invocation_id=invocation.id,
        provider_result_content=str(raw),
        execution_evidence=_execution_evidence(trace),
        effective_arguments=trace["effective_arguments"],
        model_visible_content=str(raw),
    )
    return invocation, raw, trace, next(event for event in events if event.item_kind == "tool_result")


@pytest.mark.parametrize(
    "arguments",
    [
        {"path": "workspace/private-report.md"},
        {"path": "workspace/private-report.md", "new_string": "after"},
    ],
)
async def test_a_malformed_edit_file_is_settled_denied_with_its_reason_and_told_as_an_argument_error(
    native_workspace, owner_sessionmaker, arguments,  # noqa: F811
):
    from app.services.session_event_contract import serialize_session_event

    n = native_workspace
    async with owner_sessionmaker() as db:
        invocation, raw, trace, result = await _run_and_settle(n, db, arguments)

        assert "invalid_tool_arguments" in str(raw)
        # The decision ledger is what it was.
        assert trace["tool_decision"]["outcome"] == "deny"
        assert list(trace["tool_decision"]["reason_codes"]) == ["invalid_tool_arguments"]
        stored = result.metadata_json["v2_payload"]
        assert stored["outcome"] == "denied"
        assert stored["reason_codes"] == ["invalid_tool_arguments"]
        await db.commit()
        await db.refresh(invocation)
        assert invocation.effect_state == "prepared_not_started"
        assert n.target.read_text() == "PRIVATE_FOREIGN_FILE_BODY"

        member = serialize_session_event(result, audience="user")["payload"]
        assert member["outcome"] == "denied"
        assert member["member_summary"] == {
            "kind": "file_edit", "state": "not_done", "filename": "private-report.md",
            "error_class": "invalid_tool_arguments",
        }
        assert member["reason_codes"] == ["invalid_tool_arguments"]
        assert "当前没有权限完成这次操作。" not in json.dumps(member, ensure_ascii=False)
        # The operator view keeps the stored row as written.
        assert serialize_session_event(result)["payload"]["reason_codes"] == ["invalid_tool_arguments"]


async def test_a_real_permission_refusal_still_reads_as_a_permission_refusal(
    native_workspace, owner_sessionmaker,  # noqa: F811
):
    from app.services.session_event_contract import serialize_session_event

    n = native_workspace
    async with owner_sessionmaker() as db:
        # Well-formed arguments; the path leaves the workspace.
        invocation, raw, trace, result = await _run_and_settle(
            n, db, {"path": "../outside.md", "old_text": "a", "new_text": "b"},
        )

        assert "auth_or_permission" in str(raw)
        assert trace["tool_decision"]["outcome"] == "deny"
        codes = list(trace["tool_decision"]["reason_codes"])
        assert codes and "invalid_tool_arguments" not in codes
        stored = result.metadata_json["v2_payload"]
        assert stored["outcome"] == "denied" and stored["reason_codes"] == codes

        member = serialize_session_event(result, audience="user")["payload"]
        assert member["outcome"] == "denied"
        assert "error_class" not in member["member_summary"]
        # Governance reasons other than the argument code stay operator-only.
        assert "reason_codes" not in member
        assert not any(code in json.dumps(member) for code in codes), (codes, member)
