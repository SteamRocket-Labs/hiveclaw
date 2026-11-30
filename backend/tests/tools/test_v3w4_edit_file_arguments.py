"""v3 w4 — ``edit_file`` also accepts the argument names ``fs_write`` uses.

The model mixes up ``fs_write`` edit mode (old_string / new_string) and
``edit_file`` (old_text / new_text). The alias is applied in the shared
execution pipeline, after the pre-tool hook and before argument validation, so
every later decision, hash and receipt sees the tool's own names. A call that
already uses the tool's own names must reach the executor byte-identical.
"""

from __future__ import annotations

import json
from pathlib import Path
from types import SimpleNamespace
from uuid import uuid4

import pytest

from app.services.approval_ticket import hash_tool_input
from app.tools.collector import collect_tools
from tests.tools.test_service import _FakeGovernanceResolver, _FakeRegistry, _FakeRuntimeResolver


def _service(registry):
    from app.tools.governance import ToolGovernanceContext
    from app.tools.runtime import ToolExecutionContext
    from app.tools.service import ToolRuntimeService

    context = ToolExecutionContext(
        agent_id=uuid4(),
        user_id=uuid4(),
        tenant_id="tenant-1",
        workspace=Path("/tmp/ws"),
        session_id="session-1",
    )
    governance_context = ToolGovernanceContext(
        agent_id=context.agent_id,
        user_id=context.user_id,
        tenant_id=context.tenant_id,
        tool_name="edit_file",
        arguments={},
    )

    async def run_governance(_context, _deps, *, event_callback=None):
        return None

    service = ToolRuntimeService(
        runtime_resolver=_FakeRuntimeResolver(context),
        governance_resolver=_FakeGovernanceResolver(governance_context, SimpleNamespace()),
        registry=registry,
        ensure_registry=lambda: None,
        governance_runner=run_governance,
        fallback_executor=lambda *_a, **_k: "fallback",
        direct_fallback_executor=lambda *_a, **_k: "direct-fallback",
        activity_logger=None,
    )
    return service, context


async def _execute(arguments: dict, *, hooks: bool = False):
    # The validator caches the registered schemas on first use; build them from
    # the full registry so this file never leaves a partial cache for later tests.
    collect_tools()
    registry = _FakeRegistry("OK")
    service, context = _service(registry)
    trace: dict = {}
    result = await service.execute(
        "edit_file",
        arguments,
        agent_id=context.agent_id,
        user_id=context.user_id,
        emit_runtime_hooks=hooks,
        trace_metadata_sink=trace,
    )
    return result, registry, trace


def _error(result) -> dict:
    text = str(result)
    return json.loads(text.split("<tool_error>", 1)[1].split("</tool_error>", 1)[0])


# -- the alias itself ---------------------------------------------------------


def test_alias_names_are_renamed_only_when_the_tools_own_name_is_absent():
    from app.tools.validation import canonical_tool_arguments

    alias = {"path": "a.md", "old_string": "x", "new_string": "y", "replace_all": True}
    assert canonical_tool_arguments("edit_file", alias) == {
        "path": "a.md", "old_text": "x", "new_text": "y", "replace_all": True,
    }
    # The model's own mix: one name from each pair.
    assert canonical_tool_arguments("edit_file", {"path": "a.md", "old_text": "x", "new_string": "y"}) == {
        "path": "a.md", "old_text": "x", "new_text": "y",
    }
    assert alias == {"path": "a.md", "old_string": "x", "new_string": "y", "replace_all": True}


@pytest.mark.parametrize(
    "arguments",
    [
        {"path": "a.md", "old_text": "x", "new_text": "y"},
        # The existing names win when both are present; nothing is dropped or rewritten.
        {"path": "a.md", "old_text": "x", "new_text": "y", "old_string": "other", "new_string": "other"},
        {"path": "a.md"},
    ],
)
def test_a_call_that_uses_the_own_names_is_returned_untouched(arguments):
    from app.tools.validation import canonical_tool_arguments

    assert canonical_tool_arguments("edit_file", arguments) is arguments


def test_other_tools_and_non_mappings_are_never_renamed():
    from app.tools.validation import canonical_tool_arguments

    arguments = {"path": "a.md", "old_string": "x", "new_string": "y", "mode": "edit"}
    assert canonical_tool_arguments("fs_write", arguments) is arguments
    assert canonical_tool_arguments("write_file", arguments) is arguments
    assert canonical_tool_arguments("edit_file", None) is None


# -- through the real pipeline -----------------------------------------------


@pytest.mark.asyncio
async def test_edit_file_with_fs_write_argument_names_reaches_the_executor_with_its_own_names():
    result, registry, trace = await _execute(
        {"path": "workspace/notes.md", "old_string": "before", "new_string": "after"}
    )

    assert result == "OK", str(result)
    assert registry.calls[0].arguments == {"path": "workspace/notes.md", "old_text": "before", "new_text": "after"}
    # The decision's input hash and the effective arguments the settlement
    # compares against are both computed over the same (canonical) arguments.
    assert trace["tool_decision"]["outcome"] == "allow"
    assert trace["effective_arguments"] == registry.calls[0].arguments
    assert trace["input_hash"] == hash_tool_input("edit_file", trace["effective_arguments"])


@pytest.mark.asyncio
async def test_edit_file_with_mixed_argument_names_is_accepted():
    # Production (weekly session): new_string + old_text + path.
    result, registry, _trace = await _execute(
        {"path": "workspace/notes.md", "old_text": "before", "new_string": "after"}
    )

    assert result == "OK", str(result)
    assert registry.calls[0].arguments == {"path": "workspace/notes.md", "old_text": "before", "new_text": "after"}


@pytest.mark.asyncio
async def test_edit_file_with_its_own_names_behaves_exactly_as_before():
    arguments = {"path": "workspace/notes.md", "old_text": "before", "new_text": "after", "replace_all": True}
    result, registry, trace = await _execute(dict(arguments))

    assert result == "OK", str(result)
    assert registry.calls[0].arguments == arguments
    assert trace["effective_arguments"] == arguments
    assert trace["input_hash"] == hash_tool_input("edit_file", arguments)


@pytest.mark.asyncio
async def test_both_name_pairs_present_keeps_the_existing_names_value():
    arguments = {
        "path": "workspace/notes.md", "old_text": "before", "new_text": "after",
        "old_string": "ignored", "new_string": "ignored",
    }
    result, registry, trace = await _execute(dict(arguments))

    assert result == "OK", str(result)
    assert registry.calls[0].arguments == arguments
    assert trace["input_hash"] == hash_tool_input("edit_file", arguments)


def test_the_executed_arguments_really_edit_the_file(tmp_path):
    from app.tools.handlers.filesystem import edit_file
    from app.tools.validation import canonical_tool_arguments

    target = tmp_path / "workspace" / "notes.md"
    target.parent.mkdir()
    target.write_text("one before two\n")
    executed = canonical_tool_arguments(
        "edit_file", {"path": "workspace/notes.md", "old_string": "before", "new_string": "after"}
    )

    result = edit_file(tmp_path, executed)

    assert "tool_error" not in result, result
    assert target.read_text() == "one after two\n"


# -- what stays refused, and why ---------------------------------------------


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("arguments", "missing"),
    [
        ({"path": "workspace/notes.md"}, "$.old_text is required"),
        ({"path": "workspace/notes.md", "new_string": "after"}, "$.old_text is required"),
        ({"path": "workspace/notes.md", "old_string": "before"}, "$.new_text is required"),
        ({"old_string": "before", "new_string": "after"}, "$.path is required"),
    ],
)
async def test_a_call_still_missing_a_required_argument_is_refused_with_the_argument_reason(arguments, missing):
    result, registry, trace = await _execute(arguments)

    assert registry.calls == []
    assert _error(result)["error_class"] == "invalid_tool_arguments"
    assert missing in _error(result)["diagnostic_message"]
    # The decision ledger is what it was: a denied decision carrying the typed
    # reason the member projection reads.
    assert trace["tool_decision"]["outcome"] == "deny"
    assert list(trace["tool_decision"]["reason_codes"]) == ["invalid_tool_arguments"]


@pytest.mark.asyncio
async def test_a_wrong_typed_argument_is_still_refused():
    result, registry, trace = await _execute(
        {"path": "workspace/notes.md", "old_string": 3, "new_string": "after"}
    )

    assert registry.calls == []
    assert _error(result)["error_class"] == "invalid_tool_arguments"
    assert list(trace["tool_decision"]["reason_codes"]) == ["invalid_tool_arguments"]
