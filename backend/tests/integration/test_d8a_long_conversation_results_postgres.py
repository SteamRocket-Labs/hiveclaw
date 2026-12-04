"""A colleague's completed result stays readable by the assistant that delegated it.

Golden task 7 (run 59): one conversation hands many small tasks to the same few
colleagues. These cases drive the real runtime path: the parent turn delegates
through the native tool, each child completes through the real orchestrator, the
completion notification is delivered, and a later parent turn reads the results
with check_async_task, list_async_tasks and read_runtime_result.
"""

import json
from datetime import datetime, timedelta, timezone
from uuid import UUID

import pytest
from sqlalchemy import func, or_, select

from app.models.agent import Agent
from app.models.capability_policy import CapabilityPolicy
from app.models.chat_session import ChatSession
from app.models.chat_transcript_event import ChatTranscriptEvent
from app.models.runtime_notification_outbox import RuntimeNotificationOutbox
from app.models.runtime_task import RuntimeTask
from app.models.user import User
from tests.integration import test_web_chat_worker_restart_kernel_recovery as kernel_cases
from tests.integration.test_failed_delegation_continuation import _call, _execute, _failed_child
from tests.integration.test_r19a_consumed_result import auxiliary_models  # noqa: F401  (fixture)

pytestmark = pytest.mark.usefixtures("migrated_pg_url")


async def _run_child(owner, monkeypatch, task_id, content, *, worker, rounds=()):
    """Run one queued delegation through the real orchestrator; return its final row.

    ``rounds`` are (tool, arguments) calls the colleague makes, one per round, before it answers ``content``.
    """
    import app.runtime.invoker as invoker
    from app.agents import orchestrator
    from app.services.runtime_task_fence import reset_runtime_task_fence, set_runtime_task_fence

    async with owner() as db:
        child = await db.get(RuntimeTask, task_id)
        child.status, child.claimed_by, child.claim_version, child.attempt_count = "running", worker, 1, 1
        child.claim_expires_at = datetime.now(timezone.utc) + timedelta(minutes=10)
        await db.commit()
    client = kernel_cases.ScriptedLLMClient([
        {"tool_calls": [_call(name, arguments, f"{name}-{index}")], "finish_reason": "tool_calls"}
        for index, (name, arguments) in enumerate(rounds)] + [{"content": content}])
    monkeypatch.setattr(invoker, "create_llm_client", lambda **_kwargs: client)
    token = set_runtime_task_fence(task_id=task_id, worker_id=worker, claim_version=1)
    try:
        await orchestrator.dispatch_persisted_async_delegation(task_id.hex, wait_for_completion=True)
    finally:
        reset_runtime_task_fence(token)
    async with owner() as db:
        return await db.get(RuntimeTask, task_id)


async def _complete_child(owner, monkeypatch, task_id, content, *, worker, rounds=()):
    child = await _run_child(owner, monkeypatch, task_id, content, worker=worker, rounds=rounds)
    assert child.status == "completed" and child.result_summary == content, (
        child.status, child.metadata_json.get("terminal_reason"), child.result_summary)


async def _prepare_pages(app_factory, seed, *, expected):
    """Publish the terminal results and prepare (not deliver) the integration page(s) for the parent."""
    from app.services.direct_invocation_terminal_boundary_processor import DirectInvocationTerminalBoundaryProcessor
    from app.services.runtime_notification_outbox import RuntimeNotificationOutboxService
    from app.services.runtime_terminal_boundary_outbox import RuntimeTerminalBoundaryOutboxService

    processor = DirectInvocationTerminalBoundaryProcessor(session_factory=app_factory, data_root=seed["data_root"])
    boundary, delivered_count = RuntimeTerminalBoundaryOutboxService(session_factory=app_factory), 0
    while True:
        drained = await boundary.drain_once(
            tenant_id=seed["tenant_id"], worker_id="d8a-terminal", canonical_validator=processor.validate,
            process_callback=processor, task_types=("delegation",))
        assert not drained["retried"] and not drained["dead_lettered"], drained
        if not drained["claimed"]:
            break
        delivered_count += drained["delivered"]
    assert delivered_count == expected, delivered_count
    service = RuntimeNotificationOutboxService(session_factory=app_factory)
    claimed = await service.claim_batch(worker_id="d8a-return", limit=100)
    pages = await service.prepare_integration_pages(worker_id="d8a-return",
        claimed=[item for item in claimed if item.tenant_id == seed["tenant_id"]])
    assert pages
    return service, pages


async def _deliver_completions(owner, app_factory, seed, *, expected):
    """Publish the terminal results and deliver the integration page(s) to the parent."""
    service, pages = await _prepare_pages(app_factory, seed, expected=expected)
    returned = []
    for page in pages:
        delivered = await service._deliver_page(page)
        assert delivered.get("ok") is True, delivered
        async with owner() as db:
            run = await db.scalar(select(RuntimeTask).where(RuntimeTask.parent_agent_id == seed["agent_id"],
                RuntimeTask.metadata_json["integration_page_id"].astext == str(page.id)))
            assert run is not None
            returned.append(run.id)
        await service._mark_page_delivered(page=page, worker_id="d8a-return", receipt=delivered)
    async with owner() as db:
        refs = {UUID(row.source_run_id): row.result_ref for row in await db.scalars(
            select(RuntimeNotificationOutbox).where(RuntimeNotificationOutbox.tenant_id == seed["tenant_id"]))}
    return refs, returned


async def _read_in_run(owner, monkeypatch, run_id, rounds):
    """Execute a parent run whose model scripts the given tool-call rounds; return its tool results."""
    import app.runtime.invoker as invoker

    script = [{"tool_calls": [_call(name, arguments, f"{name}-{index}-{position}")
        for position, (name, arguments) in enumerate(calls)], "finish_reason": "tool_calls"}
        for index, calls in enumerate(rounds)] + [{"content": "Done."}]
    client = kernel_cases.ScriptedLLMClient(script)
    monkeypatch.setattr(invoker, "create_llm_client", lambda **_kwargs: client)
    await _execute(owner, run_id, f"d8a-parent-{run_id.hex[:6]}")
    async with owner() as db:
        run = await db.get(RuntimeTask, run_id)
        events = list(await db.scalars(select(ChatTranscriptEvent).where(
            ChatTranscriptEvent.run_id == run_id, ChatTranscriptEvent.item_kind == "tool_result")
            .order_by(ChatTranscriptEvent.sequence)))
        results = []
        for event in events:
            payload = event.metadata_json["v2_payload"]
            results.append(json.loads(payload.get("model_visible_content", payload["content"])))
        return run, results


def _page(body, task_id):
    """The record for one task from any reader's body."""
    if isinstance(body, list):
        return next(row for row in body if UUID(row["task_id"]) == task_id)
    if isinstance(body, dict) and isinstance(body.get("task"), dict):
        return body["task"]
    return body


def _native_context(monkeypatch):
    """The production prompt carries the collaborator directory and resident files; the shared harness stubs them."""
    import app.runtime.invoker as invoker
    from app.services.agent_context import build_agent_context, build_agent_runtime_context
    from app.services.memory_service import build_memory_context

    async def restore(_seed):
        monkeypatch.setattr(invoker, "build_agent_context", build_agent_context, raising=False)
        monkeypatch.setattr(invoker, "build_agent_runtime_context", build_agent_runtime_context, raising=False)
        monkeypatch.setattr(invoker, "build_memory_context", build_memory_context, raising=False)

    return restore


@pytest.mark.parametrize("native_context", [False, True])
async def test_two_tasks_to_one_colleague_stay_readable(
    owner_sessionmaker, app_user_sessionmaker, monkeypatch, tmp_path, auxiliary_models, native_context,
):
    """(a) Two async tasks to the same colleague in one turn, both completed; the parent reads both."""
    first_text, second_text = "Three sales points: quality, service, value.", "T04 Mondays: 7, 14, 21, 28"
    seed, _ = await _failed_child(owner_sessionmaker, app_user_sessionmaker, monkeypatch, tmp_path,
        second_child=True, child_success=True, deliver=False,
        before_parent=_native_context(monkeypatch) if native_context else None)
    first_id, second_id = seed["child_id"], seed["running_id"]
    await _complete_child(owner_sessionmaker, monkeypatch, second_id, second_text, worker="d8a-child-2")
    refs, returned = await _deliver_completions(owner_sessionmaker, app_user_sessionmaker, seed, expected=2)
    assert set(refs) == {first_id, second_id} and len(returned) == 1, (refs, returned)

    run, results = await _read_in_run(owner_sessionmaker, monkeypatch, returned[0], [
        [("check_async_task", {"task_id": str(first_id)}), ("check_async_task", {"task_id": str(second_id)})],
        [("read_runtime_result", {"result_ref": refs[first_id]}), ("read_runtime_result", {"result_ref": refs[second_id]})],
        [("list_async_tasks", {})],
    ])
    assert run.status == "completed", (run.status, run.metadata_json)
    check_first, check_second, read_first, read_second, listing = results
    for body, task_id in ((check_first, first_id), (check_second, second_id)):
        assert _page(body, task_id).get("result_publication") is None, body
    assert _page(check_first, first_id)["result"] == first_text
    assert _page(check_second, second_id)["result"] == second_text
    for page, text in ((read_first, first_text), (read_second, second_text)):
        assert page["status"] == "ok" and text in page["content"], page
    for task_id, text in ((first_id, first_text), (second_id, second_text)):
        assert _page(listing, task_id)["result"] == text


def _lighthouse_story(*, tail=""):
    return "".join(f"Paragraph {index}: the lighthouse keeper climbs the stairs once more. "
        for index in range(90)).rstrip() + tail


@pytest.mark.parametrize("story", [_lighthouse_story(), _lighthouse_story(tail="\n"), "T01 = 1591\n"],
    ids=["long", "long_trailing_newline", "short_trailing_newline"])
async def test_long_result_is_read_in_pages(
    owner_sessionmaker, app_user_sessionmaker, monkeypatch, tmp_path, auxiliary_models, story,
):
    """(b) A ~5000-character result, or one ending in whitespace, is read through every reader and in pages."""
    seed, _ = await _failed_child(owner_sessionmaker, app_user_sessionmaker, monkeypatch, tmp_path,
        second_child=True, child_success=True, deliver=False)
    long_id = seed["running_id"]
    await _complete_child(owner_sessionmaker, monkeypatch, long_id, story, worker="d8a-child-long")
    refs, returned = await _deliver_completions(owner_sessionmaker, app_user_sessionmaker, seed, expected=2)
    run, results = await _read_in_run(owner_sessionmaker, monkeypatch, returned[0], [
        [("check_async_task", {"task_id": str(long_id)})],
        [("read_runtime_result", {"result_ref": refs[long_id], "limit": 2000})],
        [("read_runtime_result", {"result_ref": refs[long_id], "limit": 2000, "offset": 2000})],
        [("read_runtime_result", {"result_ref": refs[long_id], "limit": 2000, "offset": 4000})],
        [("read_runtime_result", {"result_ref": refs[long_id], "limit": 2000, "offset": 6000})],
        [("list_async_tasks", {})],
    ])
    assert run.status == "completed", (run.status, run.metadata_json)
    assert _page(results[0], long_id)["result"] == story
    first_page = results[1]
    assert first_page["status"] == "ok", first_page
    paged = "".join(page["content"] for page in results[1:5] if page["status"] == "ok")
    assert json.loads(paged)["summary"].strip() == story.strip()
    assert _page(results[5], long_id)["result"] == story


async def test_follow_up_into_a_completed_colleague_session_is_refused_and_keeps_the_original_result(
    owner_sessionmaker, app_user_sessionmaker, monkeypatch, tmp_path, auxiliary_models,
):
    """(c) A follow-up into a completed colleague session is refused; the original result is still read."""
    from app.services.web_chat_runtime import start_web_chat_run

    seed, _ = await _failed_child(owner_sessionmaker, app_user_sessionmaker, monkeypatch, tmp_path,
        child_success=True, deliver=False)
    refs, returned = await _deliver_completions(owner_sessionmaker, app_user_sessionmaker, seed, expected=1)
    async with owner_sessionmaker() as db:
        child_session = (await db.get(RuntimeTask, seed["child_id"])).child_session_id
    first_run, first = await _read_in_run(owner_sessionmaker, monkeypatch, returned[0], [
        [("read_runtime_result", {"result_ref": refs[seed["child_id"]]})],
        [("send_agent_session_message", {"child_session_id": child_session, "message": "Also add the totals."})],
    ])
    assert first_run.status == "completed", (first_run.status, first_run.metadata_json)
    # Decision 2026-12-02 (E2E run 61): a colleague's delegated task takes no follow-ups; amend = new hand-off.
    assert first[1]["ok"] is False and first[1]["error_code"] == "colleague_follow_up_unsupported", first[1]
    async with owner_sessionmaker() as db:
        assert await db.scalar(select(func.count()).select_from(RuntimeTask).where(
            RuntimeTask.tenant_id == seed["tenant_id"], RuntimeTask.task_type == "a2a_continuation")) == 0
        queued = await start_web_chat_run(db=db, agent=await db.get(Agent, seed["agent_id"]),
            user=await db.get(User, seed["user_id"]), session=await db.get(ChatSession, seed["session_id"]),
            content="What did the colleague return?", extra_metadata={"source": "websocket_message"})
        await db.commit()
    run, results = await _read_in_run(owner_sessionmaker, monkeypatch, UUID(queued["run_id"]), [
        [("check_async_task", {"task_id": str(seed["child_id"])}), ("list_async_tasks", {})],
        [("read_runtime_result", {"result_ref": refs[seed["child_id"]]})],
    ])
    assert run.status == "completed", (run.status, run.metadata_json)
    assert _page(results[0], seed["child_id"])["result"] == "Three sales points: quality, service, value."
    assert _page(results[1], seed["child_id"])["result"] == "Three sales points: quality, service, value."
    assert results[2]["status"] == "ok" and "Three sales points" in results[2]["content"], results[2]


@pytest.mark.parametrize("interject", [False, True])
async def test_delegation_after_a_queued_member_message_is_not_refused(
    owner_sessionmaker, app_user_sessionmaker, monkeypatch, tmp_path, auxiliary_models, interject,
):
    """(d) A member message accepted while the parent turn runs, then a delegation in that turn."""
    from app.services.web_chat_runtime import ActiveWebChatRunExists, start_web_chat_run

    seed, _ = await _failed_child(owner_sessionmaker, app_user_sessionmaker, monkeypatch, tmp_path,
        child_success=True, deliver=False, before_parent=_native_context(monkeypatch))
    refs, returned = await _deliver_completions(owner_sessionmaker, app_user_sessionmaker, seed, expected=1)
    if interject:
        async with owner_sessionmaker() as db:
            with pytest.raises(ActiveWebChatRunExists):
                await start_web_chat_run(db=db, agent=await db.get(Agent, seed["agent_id"]),
                    user=await db.get(User, seed["user_id"]), session=await db.get(ChatSession, seed["session_id"]),
                    content="T03 change: write autumn instead of spring.", extra_metadata={"source": "websocket_message"})
            await db.commit()

    run, results = await _read_in_run(owner_sessionmaker, monkeypatch, returned[0], [
        [("read_runtime_result", {"result_ref": refs[seed["child_id"]]})],
        [("delegate_to_agent", {"agent_name": "Weekly colleague", "message": "T03: write one autumn sentence."})],
    ])
    assert run.status == "completed", (run.status, run.metadata_json)
    assert results[0]["status"] == "ok" and "Three sales points" in results[0]["content"], results[0]
    async with owner_sessionmaker() as db:
        children = list(await db.scalars(select(RuntimeTask).where(RuntimeTask.parent_session_id == str(seed["session_id"]),
            RuntimeTask.task_type == "delegation", RuntimeTask.id != seed["child_id"])))
    assert len(children) == 1, [(c.status, c.metadata_json) for c in children]
    fresh = await _run_child(owner_sessionmaker, monkeypatch, children[0].id, "T03 autumn wind.", worker="d8a-child-3")
    assert fresh.status == "completed", (fresh.status, fresh.metadata_json.get("terminal_reason"))


class _InterjectingClient(kernel_cases.ScriptedLLMClient):
    """A scripted model that has the member send a message while its last round is in flight."""

    def __init__(self, script, *, interject_at, interject):
        super().__init__(script)
        self._interject_at, self._interject = interject_at, interject

    async def stream(self, **kwargs):
        if len(self.requests) + 1 == self._interject_at:
            await self._interject()
        return await super().stream(**kwargs)


async def test_delegation_in_the_turn_that_took_over_a_queued_message(
    owner_sessionmaker, app_user_sessionmaker, monkeypatch, tmp_path, auxiliary_models,
):
    """(d2) The message arrives while the parent turn is ending; the same turn absorbs it and delegates."""
    import app.runtime.invoker as invoker
    from app.services.web_chat_runtime import ActiveWebChatRunExists, start_web_chat_run

    seed, _ = await _failed_child(owner_sessionmaker, app_user_sessionmaker, monkeypatch, tmp_path,
        child_success=True, deliver=False, before_parent=_native_context(monkeypatch))
    refs, returned = await _deliver_completions(owner_sessionmaker, app_user_sessionmaker, seed, expected=1)

    async def member_message():
        async with owner_sessionmaker() as db:
            with pytest.raises(ActiveWebChatRunExists):
                await start_web_chat_run(db=db, agent=await db.get(Agent, seed["agent_id"]),
                    user=await db.get(User, seed["user_id"]), session=await db.get(ChatSession, seed["session_id"]),
                    content="T03 change: write autumn instead of spring.", extra_metadata={"source": "websocket_message"})
            await db.commit()

    client = _InterjectingClient([
        {"tool_calls": [_call("read_runtime_result", {"result_ref": refs[seed["child_id"]]}, "read-1")],
            "finish_reason": "tool_calls"},
        {"content": "Read it."},
        {"tool_calls": [_call("delegate_to_agent", {"agent_name": "Weekly colleague",
            "message": "T03: write one autumn sentence."}, "delegate-2")], "finish_reason": "tool_calls"},
        {"content": "Dispatched."},
    ], interject_at=2, interject=member_message)
    monkeypatch.setattr(invoker, "create_llm_client", lambda **_kwargs: client)
    await _execute(owner_sessionmaker, returned[0], "d8a-page-run")
    async with owner_sessionmaker() as db:
        run = await db.get(RuntimeTask, returned[0])
        children = list(await db.scalars(select(RuntimeTask).where(RuntimeTask.parent_session_id == str(seed["session_id"]),
            RuntimeTask.task_type == "delegation", RuntimeTask.id != seed["child_id"])))
    assert run.status == "completed", (run.status, run.metadata_json)
    assert len(children) == 1
    fresh = await _run_child(owner_sessionmaker, monkeypatch, children[0].id, "T03 autumn wind.", worker="d8a-child-4")
    meta = fresh.metadata_json
    assert fresh.status == "completed", (fresh.status, meta.get("terminal_reason"))


@pytest.mark.parametrize("tail", ["", "\n"], ids=["clean", "trailing_newline"])
async def test_delegation_after_reading_a_result_is_not_refused_as_unbound(
    owner_sessionmaker, app_user_sessionmaker, monkeypatch, tmp_path, auxiliary_models, tail,
):
    """(d3) Read a colleague result, then delegate in the same turn (the turn that took over the member's message)."""
    seed, _ = await _failed_child(owner_sessionmaker, app_user_sessionmaker, monkeypatch, tmp_path,
        second_child=True, child_success=True, deliver=False, before_parent=_native_context(monkeypatch))
    answer_id = seed["running_id"]
    await _complete_child(owner_sessionmaker, monkeypatch, answer_id, "T01 = 1591" + tail, worker="d8a-child-answer")
    refs, returned = await _deliver_completions(owner_sessionmaker, app_user_sessionmaker, seed, expected=2)
    run, results = await _read_in_run(owner_sessionmaker, monkeypatch, returned[0], [
        [("check_async_task", {"task_id": str(answer_id)})],
        [("delegate_to_agent", {"agent_name": "Weekly colleague", "message": "T06: compute 1234+5678."})],
    ])
    assert run.status == "completed", (run.status, run.metadata_json)
    async with owner_sessionmaker() as db:
        children = list(await db.scalars(select(RuntimeTask).where(RuntimeTask.parent_session_id == str(seed["session_id"]),
            RuntimeTask.task_type == "delegation", RuntimeTask.id.not_in((seed["child_id"], answer_id)))))
    assert len(children) == 1
    fresh = await _run_child(owner_sessionmaker, monkeypatch, children[0].id, "T06 = 6912", worker="d8a-child-5")
    meta = fresh.metadata_json
    assert fresh.status == "completed", (fresh.status, meta.get("terminal_reason"))


@pytest.mark.parametrize("reader", ["check_async_task", "read_runtime_result"])
@pytest.mark.parametrize("tail", ["", "\n"], ids=["clean", "trailing_newline"])
async def test_delegation_in_the_next_turn_after_reading_results_is_not_refused(
    owner_sessionmaker, app_user_sessionmaker, monkeypatch, tmp_path, auxiliary_models, tail, reader,
):
    """(e) Turn 1 reads a result; the member's next message makes turn 2 delegate again (golden task 7, batch 2)."""
    from app.services.web_chat_runtime import start_web_chat_run

    seed, _ = await _failed_child(owner_sessionmaker, app_user_sessionmaker, monkeypatch, tmp_path,
        second_child=True, child_success=True, deliver=False, before_parent=_native_context(monkeypatch))
    answer_id = seed["running_id"]
    await _complete_child(owner_sessionmaker, monkeypatch, answer_id, "T01 = 1591" + tail, worker="d8a-child-answer")
    refs, returned = await _deliver_completions(owner_sessionmaker, app_user_sessionmaker, seed, expected=2)
    first_run, _ = await _read_in_run(owner_sessionmaker, monkeypatch, returned[0], [
        [("check_async_task", {"task_id": str(answer_id)}) if reader == "check_async_task"
            else ("read_runtime_result", {"result_ref": refs[answer_id]})],
    ])
    assert first_run.status == "completed", (first_run.status, first_run.metadata_json)
    async with owner_sessionmaker() as db:
        queued = await start_web_chat_run(db=db, agent=await db.get(Agent, seed["agent_id"]),
            user=await db.get(User, seed["user_id"]), session=await db.get(ChatSession, seed["session_id"]),
            content="Hand over five more.", extra_metadata={"source": "websocket_message"})
        await db.commit()
    run, _ = await _read_in_run(owner_sessionmaker, monkeypatch, UUID(queued["run_id"]), [
        [("delegate_to_agent", {"agent_name": "Weekly colleague", "message": "T06: compute 1234+5678."})],
    ])
    assert run.status == "completed", (run.status, run.metadata_json)
    async with owner_sessionmaker() as db:
        children = list(await db.scalars(select(RuntimeTask).where(RuntimeTask.parent_session_id == str(seed["session_id"]),
            RuntimeTask.task_type == "delegation", RuntimeTask.id.not_in((seed["child_id"], answer_id)))))
    assert len(children) == 1
    fresh = await _run_child(owner_sessionmaker, monkeypatch, children[0].id, "T06 = 6912", worker="d8a-child-6")
    assert fresh.status == "completed", (fresh.status, fresh.metadata_json.get("terminal_reason"))


async def test_delegation_while_another_colleague_task_is_still_running(
    owner_sessionmaker, app_user_sessionmaker, monkeypatch, tmp_path, auxiliary_models,
):
    """(f) One colleague finished, another (the long story) still runs; the next batch is delegated meanwhile."""
    seed, _ = await _failed_child(owner_sessionmaker, app_user_sessionmaker, monkeypatch, tmp_path,
        second_child=True, child_success=True, deliver=False, before_parent=_native_context(monkeypatch))
    refs, returned = await _deliver_completions(owner_sessionmaker, app_user_sessionmaker, seed, expected=1)
    run, results = await _read_in_run(owner_sessionmaker, monkeypatch, returned[0], [
        [("read_runtime_result", {"result_ref": refs[seed["child_id"]]})],
        [("delegate_to_agent", {"agent_name": "Weekly colleague", "message": "T06: compute 1234+5678."})],
    ])
    assert run.status == "completed", (run.status, run.metadata_json)
    assert results[0]["status"] == "ok", results[0]
    async with owner_sessionmaker() as db:
        children = list(await db.scalars(select(RuntimeTask).where(RuntimeTask.parent_session_id == str(seed["session_id"]),
            RuntimeTask.task_type == "delegation", RuntimeTask.id.not_in((seed["child_id"], seed["running_id"])))))
    assert len(children) == 1, [(c.status, c.metadata_json) for c in children]
    fresh = await _run_child(owner_sessionmaker, monkeypatch, children[0].id, "T06 = 6912", worker="d8a-child-7")
    assert fresh.status == "completed", (fresh.status, fresh.metadata_json.get("terminal_reason"))


async def _tool_results(owner, run_id):
    """The stored tool result of each call in a run, by provider call id."""
    from app.models.session_v2 import SessionToolInvocation

    async with owner() as db:
        calls = list(await db.scalars(select(SessionToolInvocation).where(SessionToolInvocation.run_id == run_id)))
        out = {}
        for call in calls:
            event = await db.get(ChatTranscriptEvent, call.result_event_id) if call.result_event_id else None
            if event is not None:
                payload = event.metadata_json["v2_payload"]
                out[call.provider_tool_use_id] = json.loads(payload.get("model_visible_content", payload["content"]))
        return out


async def _grant_workspace_files(owner, tenant_id):
    async with owner() as db:
        for capability in ("workspace.file.read", "workspace.file.write"):
            db.add(CapabilityPolicy(tenant_id=tenant_id, capability=capability, allowed=True, requires_approval=False))
        await db.commit()


def _change_framing(monkeypatch):
    """A later release rewords the colleague framing text; recorded runs keep the old wording."""
    from app.agents import orchestrator

    original = orchestrator._build_delegated_worker_prompt
    monkeypatch.setattr(orchestrator, "_build_delegated_worker_prompt",
        lambda profile, parent_name=None: original(profile, parent_name=parent_name) + "\nA later release sentence.")


async def _older_worker_file_setup(owner, app_factory, monkeypatch, tmp_path):
    """A colleague writes a file; a later colleague reads it; both results are delivered to the parent."""
    note = "Mondays in December 2026: 7, 14, 21, 28"

    async def grant(seed):
        await _grant_workspace_files(owner, seed["tenant_id"])

    seed, _ = await _failed_child(owner, app_factory, monkeypatch, tmp_path,
        second_child=True, child_success=True, deliver=False, before_parent=_native_context(monkeypatch),
        before_child_completion=grant, child_rounds=[("write_file", {"path": "workspace/mondays.md", "content": note})])
    _change_framing(monkeypatch)
    await _complete_child(owner, monkeypatch, seed["running_id"], "T04 " + note, worker="d8a-reader",
        rounds=[("read_file", {"path": "workspace/mondays.md"})])
    refs, returned = await _deliver_completions(owner, app_factory, seed, expected=2)
    return seed, note, refs, returned


async def test_result_that_depends_on_an_older_workers_file_survives_a_framing_change(
    owner_sessionmaker, app_user_sessionmaker, monkeypatch, tmp_path, auxiliary_models,
):
    """(g) Run 59: a colleague wrote a file under older framing text; a later colleague reads it; the parent reads."""
    seed, note, refs, returned = await _older_worker_file_setup(
        owner_sessionmaker, app_user_sessionmaker, monkeypatch, tmp_path)
    writer_id, reader_id = seed["child_id"], seed["running_id"]
    run, results = await _read_in_run(owner_sessionmaker, monkeypatch, returned[0], [
        [("read_runtime_result", {"result_ref": refs[reader_id]}), ("read_runtime_result", {"result_ref": refs[writer_id]})],
        [("list_async_tasks", {})],
    ])
    assert run.status == "completed", (run.status, run.metadata_json)
    read_reader, read_writer, listing = results
    assert read_reader["status"] == "ok" and "T04 " + note in read_reader["content"], read_reader
    assert read_writer["status"] == "ok" and "Three sales points" in read_writer["content"], read_writer
    assert _page(listing, reader_id)["result"] == "T04 " + note
    assert _page(listing, writer_id)["result"] == "Three sales points: quality, service, value."


async def test_colleague_results_stay_readable_after_the_member_renames_their_assistant(
    owner_sessionmaker, app_user_sessionmaker, monkeypatch, tmp_path, auxiliary_models,
):
    """(j) A display name is not authority: renaming the parent assistant (AgentUpdate.name) must not strand results."""
    seed, _ = await _failed_child(owner_sessionmaker, app_user_sessionmaker, monkeypatch, tmp_path,
        second_child=True, child_success=True, deliver=False)
    first_id, second_id = seed["child_id"], seed["running_id"]
    await _complete_child(owner_sessionmaker, monkeypatch, second_id, "T04 Mondays: 7, 14, 21, 28", worker="d8a-renamed")
    refs, returned = await _deliver_completions(owner_sessionmaker, app_user_sessionmaker, seed, expected=2)
    async with owner_sessionmaker() as db:
        parent = await db.get(Agent, seed["agent_id"])
        parent.name = f"{parent.name} (renamed by the member)"
        await db.commit()

    run, results = await _read_in_run(owner_sessionmaker, monkeypatch, returned[0], [
        [("read_runtime_result", {"result_ref": refs[first_id]}), ("read_runtime_result", {"result_ref": refs[second_id]})],
        [("list_async_tasks", {})],
    ])
    assert run.status == "completed", (run.status, run.metadata_json)
    read_first, read_second, listing = results
    assert read_first["status"] == "ok" and "Three sales points" in read_first["content"], read_first
    assert read_second["status"] == "ok" and "T04 Mondays" in read_second["content"], read_second
    assert _page(listing, second_id)["result"] == "T04 Mondays: 7, 14, 21, 28"


async def _drain_web_boundaries(owner, seed):
    """Deliver every finished web turn's terminal boundary, as the worker lane does."""
    from app.services.runtime_terminal_boundary_outbox import RuntimeTerminalBoundaryOutboxService
    from app.services.web_terminal_boundary_processor import validate_web_terminal_boundary

    async def deliver(item):
        return {"source_ref": f"runtime-terminal-boundary://{item.id}"}

    boundary = RuntimeTerminalBoundaryOutboxService(session_factory=owner)
    while (await boundary.drain_once(tenant_id=seed["tenant_id"], worker_id="d8a-web-boundary",
            canonical_validator=validate_web_terminal_boundary, process_callback=deliver))["claimed"]:
        pass


async def _start_member_turn(owner, seed, content):
    """A member message through the ingress the REST route uses; its command carries the session permission frame."""
    from app.api.chat_sessions import _session_permission_metadata
    from app.models.session_v2 import SessionInputAdmission
    from app.services.session_input_dispatch import dispatch_admitted_input_fast_path
    from app.services.session_live_input import submit_live_human_input

    async with owner() as db:
        session = await db.get(ChatSession, seed["session_id"])
        receipt = await submit_live_human_input(db=db, agent=await db.get(Agent, seed["agent_id"]),
            user=await db.get(User, seed["user_id"]), session=session, content=content,
            source="legacy_rest_start_session_run",
            runtime_metadata={**_session_permission_metadata("default", session), "model_routing_locked": False})
        await db.commit()
    assert receipt["intent"] == "start_turn", receipt
    await _drain_web_boundaries(owner, seed)
    async with owner() as db:
        admission = await db.scalar(select(SessionInputAdmission).where(
            SessionInputAdmission.input_id == UUID(receipt["input_id"])))
        outcome = await dispatch_admitted_input_fast_path(db, admission_id=admission.id, worker_id="d8a-member-start")
        await db.commit()
    assert outcome.state == "dispatched" and outcome.receipt.get("run_id"), outcome
    return UUID(str(outcome.receipt["run_id"]))


def _stored_session_frames():
    """Session rows as the product writes them: POST /sessions (default frame) and a changed mode with a granted tool."""
    from app.api.chat_sessions import _session_permission_metadata

    grant = {"scope": "session", "status": "active", "tool_name": "write_file", "input_hash": "a" * 64}
    return {
        "none": None,
        "session_frame": lambda session: _session_permission_metadata("default", session),
        "mode_and_grants": lambda session: {
            **_session_permission_metadata("auto", session), "session_permission_grants": [grant]},
    }


async def _store_session_frame(owner, seed, frame):
    async with owner() as db:
        session = await db.get(ChatSession, seed["session_id"])
        session.transcript_metadata_json = {**(session.transcript_metadata_json or {}), **frame(session)}
        await db.commit()


def _write_inline_skill(seed):
    """A skill with its own tool list: loading it puts a plan into the shared session context."""
    skill_dir = seed["data_root"] / str(seed["agent_id"]) / "skills" / "review"
    skill_dir.mkdir(parents=True)
    (skill_dir / "SKILL.md").write_text("\n".join([
        "---", "name: Review", "description: Review work before the final response.", "allowed-tools:", "  - read_file",
        "---", "# Review", "Check evidence before answering."]), encoding="utf-8")


async def _returned_result_successor(
    owner, app_factory, monkeypatch, seed, *, stored_frame=None, member_rounds=(), join_message=None,
):
    """A member turn runs; both colleague results return while it finishes; their steer rolls over into a FIFO turn.

    With ``join_message`` another member turn is running when the steer is recovered; the steer joins that turn
    instead (decision 2026-12-03, E2E run 62) and that running turn is returned.
    """
    import app.runtime.invoker as invoker
    import app.services.web_chat_runtime as web_chat_runtime
    from uuid import uuid5

    from app.models.session_v2 import SessionTurnInput
    from app.services.session_input_dispatch import recover_dispatched_terminal_steers_once

    await _complete_child(owner, monkeypatch, seed["running_id"], "T04 Mondays: 7, 14, 21, 28", worker="d8a-second")
    service, pages = await _prepare_pages(app_factory, seed, expected=2)
    assert len(pages) == 1, pages
    if stored_frame is not None:
        await _store_session_frame(owner, seed, stored_frame)
    member_run = await _start_member_turn(owner, seed, "T03: write one spring sentence.")
    native_invoke = web_chat_runtime.invoke_agent

    async def invoke_then_return_results(request):
        result = await native_invoke(request)
        # The engine has taken its last round input: the returned results can only wait for the turn to end.
        delivered = await service._deliver_page(pages[0])
        assert delivered.get("ok") is True, delivered
        return result

    monkeypatch.setattr(web_chat_runtime, "invoke_agent", invoke_then_return_results)
    client = kernel_cases.ScriptedLLMClient([
        {"tool_calls": [_call(name, arguments, f"member-{index}")], "finish_reason": "tool_calls"}
        for index, (name, arguments) in enumerate(member_rounds)] + [{"content": "Noted."}])
    monkeypatch.setattr(invoker, "create_llm_client", lambda **_kwargs: client)
    await _execute(owner, member_run, "d8a-member")
    monkeypatch.setattr(web_chat_runtime, "invoke_agent", native_invoke)
    async with owner() as db:
        member = await db.get(RuntimeTask, member_run)
        steer = await db.scalar(select(SessionTurnInput).where(SessionTurnInput.session_id == seed["session_id"],
            SessionTurnInput.target_run_id == member_run, SessionTurnInput.intent == "steer_current_turn"))
        assert member.status == "completed" and steer is not None and steer.status == "queued", (member.status, steer)
        steer_id = steer.id
    await _drain_web_boundaries(owner, seed)
    running_turn = await _start_member_turn(owner, seed, join_message) if join_message else None
    async with owner() as db:
        recovery = await recover_dispatched_terminal_steers_once(
            db, worker_id="d8a-rollover", stale_after=timedelta(seconds=0), tenant_id=seed["tenant_id"])
        assert recovery["dispatched"] == 1, recovery
        if running_turn is not None:
            joined = await db.get(SessionTurnInput, steer_id)
            assert joined.status == "queued" and joined.target_run_id == running_turn, (joined.status, joined.target_run_id)
            assert joined.rolled_over_to_turn_id is None
            assert await db.get(RuntimeTask, uuid5(steer_id, "session-v2-successor-run")) is None
            return await db.get(RuntimeTask, running_turn)
        successor = await db.get(RuntimeTask, uuid5(steer_id, "session-v2-successor-run"))
        assert successor is not None and successor.metadata_json.get("session_v2_rolled_over_input_id") == str(steer_id)
    return successor


@pytest.mark.parametrize("stored", ["none", "session_frame", "mode_and_grants"])
async def test_delegation_in_the_turn_started_by_a_returned_result_is_not_refused(
    owner_sessionmaker, app_user_sessionmaker, monkeypatch, tmp_path, auxiliary_models, stored,
):
    """(k) Run 59: colleague results return while the assistant is busy; their steer rolls over into a FIFO turn.

    The session row may already store a permission frame (POST /sessions, a changed mode, a session grant).
    """
    seed, _ = await _failed_child(owner_sessionmaker, app_user_sessionmaker, monkeypatch, tmp_path,
        second_child=True, child_success=True, deliver=False, before_parent=_native_context(monkeypatch))
    successor = await _returned_result_successor(owner_sessionmaker, app_user_sessionmaker, monkeypatch, seed,
        stored_frame=_stored_session_frames()[stored])
    run, results = await _read_in_run(owner_sessionmaker, monkeypatch, successor.id, [
        [("delegate_to_agent", {"agent_name": "Weekly colleague", "message": "T06: compute 1234+5678."})],
    ])
    assert run.status == "completed", (run.status, run.metadata_json)
    assert results[0]["status"] == "queued", results[0]
    async with owner_sessionmaker() as db:
        children = list(await db.scalars(select(RuntimeTask).where(RuntimeTask.parent_session_id == str(seed["session_id"]),
            RuntimeTask.task_type == "delegation", RuntimeTask.id.not_in((seed["child_id"], seed["running_id"])))))
    assert len(children) == 1, [(c.status, c.metadata_json) for c in children]
    fresh = await _run_child(owner_sessionmaker, monkeypatch, children[0].id, "T06 = 6912", worker="d8a-child-k")
    assert fresh.status == "completed", (fresh.status, fresh.metadata_json.get("terminal_reason"))


@pytest.mark.parametrize("taken_by", ["successor_turn", "running_turn"])
async def test_returned_results_are_readable_in_the_turn_that_takes_them(
    owner_sessionmaker, app_user_sessionmaker, monkeypatch, tmp_path, auxiliary_models, taken_by,
):
    """(g) Colleague results return while the assistant finishes; their steer is taken by the next turn.

    ``successor_turn``: no other turn is running, so it rolls over into its own FIFO turn (the baseline).
    ``running_turn``: the member's next message already started a turn; the steer joins it (decision 2026-12-03,
    E2E run 62). Either way the results are delivered into that turn and read there exactly the same.
    """
    from app.models.runtime_notification_outbox import RuntimeNotificationOutbox
    from app.models.session_v2 import SessionTurnInput

    seed, _ = await _failed_child(owner_sessionmaker, app_user_sessionmaker, monkeypatch, tmp_path,
        second_child=True, child_success=True, deliver=False, before_parent=_native_context(monkeypatch))
    first_text, second_text = "Three sales points: quality, service, value.", "T04 Mondays: 7, 14, 21, 28"
    taking_turn = await _returned_result_successor(owner_sessionmaker, app_user_sessionmaker, monkeypatch, seed,
        join_message="T09: also list the Fridays." if taken_by == "running_turn" else None)
    first_id, second_id = seed["child_id"], seed["running_id"]
    async with owner_sessionmaker() as db:
        refs = {UUID(row.source_run_id): row.result_ref for row in await db.scalars(
            select(RuntimeNotificationOutbox).where(RuntimeNotificationOutbox.tenant_id == seed["tenant_id"]))}
    run, results = await _read_in_run(owner_sessionmaker, monkeypatch, taking_turn.id, [
        [("check_async_task", {"task_id": str(first_id)}), ("check_async_task", {"task_id": str(second_id)})],
        [("read_runtime_result", {"result_ref": refs[first_id]}), ("read_runtime_result", {"result_ref": refs[second_id]})],
    ])
    assert run.status == "completed", (run.status, run.metadata_json)
    check_first, check_second, read_first, read_second = results
    assert _page(check_first, first_id)["result"] == first_text
    assert _page(check_second, second_id)["result"] == second_text
    for page, text in ((read_first, first_text), (read_second, second_text)):
        assert page["status"] == "ok" and text in page["content"], page
    async with owner_sessionmaker() as db:
        steers = list(await db.scalars(select(SessionTurnInput).where(
            SessionTurnInput.session_id == seed["session_id"], SessionTurnInput.intent == "steer_current_turn",
            or_(SessionTurnInput.target_run_id == taking_turn.id, SessionTurnInput.rolled_over_to_turn_id.is_not(None)))))
    assert len(steers) == 1, [(s.status, s.target_run_id, s.rolled_over_to_turn_id) for s in steers]
    steer = steers[0]
    if taken_by == "running_turn":
        # The steer that carries the page reached the model in that turn, at one of its rounds, and opened no turn.
        assert steer.target_run_id == taking_turn.id and steer.status in {"bound", "applied"}, (
            steer.status, steer.target_run_id)
        assert steer.bound_round_id and steer.rolled_over_to_turn_id is None
    else:
        assert steer.rolled_over_to_turn_id and steer.target_run_id is None, (steer.status, steer.target_run_id)


@pytest.mark.parametrize("next_turn", ["returned_result_successor", "member_message"])
async def test_delegation_after_a_turn_that_loaded_a_skill_is_not_refused(
    owner_sessionmaker, app_user_sessionmaker, monkeypatch, tmp_path, auxiliary_models, next_turn,
):
    """(k3) A skill plan stays in the shared session context after load_skill; the next turn must not inherit it."""
    from app.models.session_v2 import SessionTurnInput  # noqa: F401  (imported where the helper reads it)

    seed, _ = await _failed_child(owner_sessionmaker, app_user_sessionmaker, monkeypatch, tmp_path,
        second_child=True, child_success=True, deliver=False, before_parent=_native_context(monkeypatch))
    _write_inline_skill(seed)
    delegate = [[("delegate_to_agent", {"agent_name": "Weekly colleague", "message": "T06: compute 1234+5678."})]]
    if next_turn == "returned_result_successor":
        turn = await _returned_result_successor(owner_sessionmaker, app_user_sessionmaker, monkeypatch, seed,
            member_rounds=[("load_skill", {"name": "Review"})])
    else:
        import app.runtime.invoker as invoker

        await _complete_child(owner_sessionmaker, monkeypatch, seed["running_id"], "T04 Mondays: 7, 14, 21, 28",
            worker="d8a-second")
        await _prepare_pages(app_user_sessionmaker, seed, expected=2)
        first = await _start_member_turn(owner_sessionmaker, seed, "T03: review it.")
        client = kernel_cases.ScriptedLLMClient([
            {"tool_calls": [_call("load_skill", {"name": "Review"}, "load-skill")], "finish_reason": "tool_calls"},
            {"content": "Noted."}])
        monkeypatch.setattr(invoker, "create_llm_client", lambda **_kwargs: client)
        await _execute(owner_sessionmaker, first, "d8a-skill-turn")
        turn_id = await _start_member_turn(owner_sessionmaker, seed, "T06: compute 1234+5678.")
        async with owner_sessionmaker() as db:
            turn = await db.get(RuntimeTask, turn_id)
    async with owner_sessionmaker() as db:
        plans = (await db.get(RuntimeTask, turn.id)).metadata_json.get("skill_execution_plans")
    assert plans is None  # the plan lives in the shared context only, never in the run's own record
    run, results = await _read_in_run(owner_sessionmaker, monkeypatch, turn.id, delegate)
    assert run.status == "completed", (run.status, run.metadata_json)
    assert results[0]["status"] == "queued", results[0]
    async with owner_sessionmaker() as db:
        children = list(await db.scalars(select(RuntimeTask).where(RuntimeTask.parent_session_id == str(seed["session_id"]),
            RuntimeTask.task_type == "delegation", RuntimeTask.id.not_in((seed["child_id"], seed["running_id"])))))
    assert len(children) == 1, [(c.status, c.metadata_json) for c in children]
    fresh = await _run_child(owner_sessionmaker, monkeypatch, children[0].id, "T06 = 6912", worker="d8a-child-k3")
    assert fresh.status == "completed", (fresh.status, fresh.metadata_json.get("terminal_reason"))


async def test_successor_turn_whose_permission_inputs_differ_from_its_command_is_still_refused(
    owner_sessionmaker, app_user_sessionmaker, monkeypatch, tmp_path, auxiliary_models,
):
    """(k2) The refusal stays when the run carries a permission input that its steer command did not."""
    # The steer command of a returned result carries the member's frame; the run below is changed away from it.
    seed, _ = await _failed_child(owner_sessionmaker, app_user_sessionmaker, monkeypatch, tmp_path,
        second_child=True, child_success=True, deliver=False, before_parent=_native_context(monkeypatch))
    successor = await _returned_result_successor(owner_sessionmaker, app_user_sessionmaker, monkeypatch, seed)
    async with owner_sessionmaker() as db:
        run = await db.get(RuntimeTask, successor.id)
        assert run.metadata_json["permission_mode"] == "default"  # what the command carried
        run.metadata_json = {**run.metadata_json, "permission_mode": "bypassPermissions",
            "permission_profile": {**run.metadata_json["permission_profile"], "mode": "bypassPermissions"}}
        await db.commit()
    run, results = await _read_in_run(owner_sessionmaker, monkeypatch, successor.id, [
        [("delegate_to_agent", {"agent_name": "Weekly colleague", "message": "T06: compute 1234+5678."})],
    ])
    assert run.status == "completed", (run.status, run.metadata_json)
    async with owner_sessionmaker() as db:
        children = list(await db.scalars(select(RuntimeTask).where(RuntimeTask.parent_session_id == str(seed["session_id"]),
            RuntimeTask.task_type == "delegation", RuntimeTask.id.not_in((seed["child_id"], seed["running_id"])))))
    assert len(children) == 1
    refused = await _run_child(owner_sessionmaker, monkeypatch, children[0].id, "T06 = 6912", worker="d8a-child-k2")
    assert (refused.status, refused.metadata_json.get("terminal_reason")) == (
        "failed", "delegation_instruction_sources_unbound")


@pytest.mark.parametrize("interject", [False, True], ids=["same_turn", "queued_member_message"])
async def test_delegation_after_a_framing_refused_read_is_not_refused(
    owner_sessionmaker, app_user_sessionmaker, monkeypatch, tmp_path, auxiliary_models, interject,
):
    """(i) The parent holds a result that framing drift made unreadable on main, then delegates (also after a 202)."""
    import app.runtime.invoker as invoker
    from app.services.web_chat_runtime import ActiveWebChatRunExists, start_web_chat_run

    seed, _note, refs, returned = await _older_worker_file_setup(
        owner_sessionmaker, app_user_sessionmaker, monkeypatch, tmp_path)
    reader_id = seed["running_id"]

    async def member_message():
        async with owner_sessionmaker() as db:
            with pytest.raises(ActiveWebChatRunExists):
                await start_web_chat_run(db=db, agent=await db.get(Agent, seed["agent_id"]),
                    user=await db.get(User, seed["user_id"]), session=await db.get(ChatSession, seed["session_id"]),
                    content="T03 change: write autumn instead of spring.", extra_metadata={"source": "websocket_message"})
            await db.commit()

    delegate = _call("delegate_to_agent", {"agent_name": "Weekly colleague", "message": "T06: compute 1234+5678."}, "delegate-late")
    client = _InterjectingClient([
        {"tool_calls": [_call("read_runtime_result", {"result_ref": refs[reader_id]}, "read-reader")],
            "finish_reason": "tool_calls"},
        {"content": "Read it."},
        {"tool_calls": [delegate], "finish_reason": "tool_calls"},
        {"content": "Dispatched."},
    ] if interject else [
        {"tool_calls": [_call("read_runtime_result", {"result_ref": refs[reader_id]}, "read-reader")],
            "finish_reason": "tool_calls"},
        {"tool_calls": [delegate], "finish_reason": "tool_calls"},
        {"content": "Dispatched."},
    ], interject_at=2 if interject else 0, interject=member_message)
    monkeypatch.setattr(invoker, "create_llm_client", lambda **_kwargs: client)
    await _execute(owner_sessionmaker, returned[0], "d8a-refused-parent")
    results = await _tool_results(owner_sessionmaker, returned[0])
    assert results["read-reader"]["status"] == "ok", results["read-reader"]
    async with owner_sessionmaker() as db:
        run = await db.get(RuntimeTask, returned[0])
        children = list(await db.scalars(select(RuntimeTask).where(RuntimeTask.parent_session_id == str(seed["session_id"]),
            RuntimeTask.task_type == "delegation", RuntimeTask.id.not_in((seed["child_id"], reader_id)))))
    assert run.status == "completed", (run.status, run.metadata_json)
    assert len(children) == 1
    fresh = await _run_child(owner_sessionmaker, monkeypatch, children[0].id, "T06 = 6912", worker="d8a-child-late")
    assert fresh.status == "completed", (fresh.status, fresh.metadata_json.get("terminal_reason"))


async def _context_dependency(owner, task_id):
    """The delegation_context source a colleague's run recorded, as a model-input dependency."""
    from app.models.invocation_span import InvocationSpan
    from app.services.session_model_inputs import _hash

    async with owner() as db:
        span = await db.scalar(select(InvocationSpan).where(
            InvocationSpan.runtime_task_id == task_id, InvocationSpan.span_type == "delegation_context"))
        assert span is not None
        return {"source_kind": "delegation_context", "source_id": str(span.id),
            "source_version": _hash(span.metadata_json["delegation_context"])}


async def _context_refusal(owner, seed, dependency):
    """(code, status) the recorded delegation context is refused with, or None when it is accepted."""
    from app.services.content_input_receipts import ContentInputReceiptError
    from app.services.delegation_context_sources import validate_delegation_context_source

    async with owner() as db:
        user = await db.get(User, seed["user_id"])
        try:
            await validate_delegation_context_source(db, seed["tenant_id"], dependency, user=user, runtime_request=None)
        except ContentInputReceiptError as exc:
            return exc.code, exc.status_code
    return None


@pytest.mark.parametrize("framing_changed", [False, True], ids=["same_framing", "later_framing"])
async def test_recorded_delegation_context_is_still_refused_when_authority_changes(
    owner_sessionmaker, app_user_sessionmaker, monkeypatch, tmp_path, auxiliary_models, framing_changed,
):
    """(h) Harness wording and display names may change; every real authority change of the recorded run is refused."""
    from datetime import datetime, timezone
    from uuid import uuid4

    from app.services.session_model_inputs import _hash

    seed, _ = await _failed_child(owner_sessionmaker, app_user_sessionmaker, monkeypatch, tmp_path,
        child_success=True, deliver=False)
    dependency = await _context_dependency(owner_sessionmaker, seed["child_id"])
    assert await _context_refusal(owner_sessionmaker, seed, dependency) is None
    if framing_changed:
        _change_framing(monkeypatch)
        assert await _context_refusal(owner_sessionmaker, seed, dependency) is None  # wording is not authority

    async with owner_sessionmaker() as db:
        task = await db.get(RuntimeTask, seed["child_id"])
        child_session_id = UUID(task.child_session_id)
        other_user = User(id=uuid4(), username=f"d8a-{uuid4().hex[:8]}", email=f"{uuid4().hex[:8]}@d8a.test",
            password_hash="x", display_name="Other member", tenant_id=seed["tenant_id"])
        db.add(other_user)
        await db.commit()
        other_user_id, stored = other_user.id, task.metadata_json
        changed = {**stored["authority_snapshot"], "depth": stored["authority_snapshot"].get("depth", 0) + 1}
        changed_task_metadata = {**stored, "authority_snapshot": changed, "authority_snapshot_hash": _hash(changed),
            "execution_receipt": {**stored["execution_receipt"], "capability_snapshot_hash": _hash(changed)}}

    def on_task(**values):
        async def apply(db):
            task = await db.get(RuntimeTask, seed["child_id"])
            for key, value in values.items():
                setattr(task, key, value)
        return apply

    def on_session(**values):
        async def apply(db):
            session = await db.get(ChatSession, child_session_id)
            for key, value in values.items():
                setattr(session, key, value)
        return apply

    async def on_parent(db, **values):
        parent = await db.get(Agent, seed["agent_id"])
        for key, value in values.items():
            setattr(parent, key, value)

    async def parent_deleted(db):
        await on_parent(db, deleted_at=datetime.now(timezone.utc))

    async with owner_sessionmaker() as db:
        task = await db.get(RuntimeTask, seed["child_id"])
        session = await db.get(ChatSession, child_session_id)
        parent = await db.get(Agent, seed["agent_id"])
        original = {"task": (task.root_user_id, task.metadata_json, task.parent_agent_id), "session": (
            session.runtime_task_id, session.user_id, session.peer_agent_id, session.parent_session_id),
            "parent": (parent.deleted_at, parent.name)}
        # The recorded framing carries this name; the live check must not depend on it staying the same.
        assert stored.get("parent_agent_name") == parent.name

    cases = {
        "child session no longer bound to the task": on_session(runtime_task_id=seed["run_id"]),
        "child session owned by another member": on_session(user_id=other_user_id),
        "child session peer is another agent": on_session(peer_agent_id=seed["child_agent_id"]),
        "child session detached from the parent session": on_session(parent_session_id=child_session_id),
        "parent agent deleted": parent_deleted,
        "parent agent replaced by another agent": on_task(parent_agent_id=seed["child_agent_id"]),
        "task owner changed": on_task(root_user_id=other_user_id),
        "authority snapshot changed": on_task(metadata_json=changed_task_metadata),
        "authority snapshot changed without its hash": on_task(metadata_json={**stored,
            "authority_snapshot": changed}),
        "tool profile changed without the snapshot": on_task(metadata_json={**stored,
            "tool_profile": "research_readonly"}),
    }
    for label, mutate in cases.items():
        async with owner_sessionmaker() as db:
            await mutate(db)
            await db.commit()
        refusal = await _context_refusal(owner_sessionmaker, seed, dependency)
        async with owner_sessionmaker() as db:
            task = await db.get(RuntimeTask, seed["child_id"])
            task.root_user_id, task.metadata_json, task.parent_agent_id = original["task"]
            session = await db.get(ChatSession, child_session_id)
            (session.runtime_task_id, session.user_id, session.peer_agent_id,
                session.parent_session_id) = original["session"]
            parent = await db.get(Agent, seed["agent_id"])
            parent.deleted_at, parent.name = original["parent"]
            await db.commit()
        assert refusal == ("content_source_changed", 403), (label, refusal)
        assert await _context_refusal(owner_sessionmaker, seed, dependency) is None, label

    # A display name is not authority: a member can rename their own assistant (AgentUpdate.name), and the results
    # their colleagues already returned must stay readable (was refused before D8a round 3; run 59 harm).
    async with owner_sessionmaker() as db:
        await on_parent(db, name="A different parent")
        await db.commit()
    assert await _context_refusal(owner_sessionmaker, seed, dependency) is None, "parent agent renamed"
