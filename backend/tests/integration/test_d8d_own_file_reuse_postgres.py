"""A colleague's own earlier workspace file must not break the requester's current conversation.

Golden task 7 (run 60): one human U talks to assistant A in conversation P1; A hands a task to U's own colleague C,
whose run records its collaborator directory and writes ``workspace/<x>.md``. In a later conversation P2 of U, A hands
C another task; C reads and rewrites the same path. Then (a) A could not read C's P2 result and (b) every later
delegation from A was refused at child start. The file version is U's own derivative in U's own private work
(owner decision 2026-11-18, RL1 group 3, option A): a lost or no longer verifiable upstream source blocks only reading
that source itself, outward sending and sharing.
"""

from datetime import datetime, timezone
from uuid import UUID, uuid4

import pytest
from sqlalchemy import select

from app.models.agent import Agent
from app.models.chat_session import ChatSession
from app.models.runtime_task import RuntimeTask
from app.models.user import User
from tests.integration.test_d8a_long_conversation_results_postgres import (
    _complete_child,
    _deliver_completions,
    _grant_workspace_files,
    _native_context,
    _page,
    _read_in_run,
    _run_child,
)
from tests.integration.test_failed_delegation_continuation import _failed_child
from tests.integration.test_r19a_consumed_result import auxiliary_models  # noqa: F401  (fixture)

pytestmark = pytest.mark.usefixtures("migrated_pg_url")

PATH = "workspace/T05_lighthouse.md"
SECOND_STORY = "T05: the lighthouse keeper rewrites the story, second version."
SECOND_RESULT = "Second version of the lighthouse story."


async def _add_colleague(owner, seed, name):
    """A private colleague owned by the same human."""
    from app.services.agent_manager import AgentManager

    async with owner() as db:
        parent = await db.get(Agent, seed["agent_id"])
        agent = Agent(id=uuid4(), tenant_id=seed["tenant_id"], name=name, creator_id=seed["user_id"],
            owner_user_id=seed["user_id"], primary_model_id=parent.primary_model_id)
        db.add(agent)
        await db.flush()
        await AgentManager().initialize_agent_files(db, agent, original_author_id=seed["user_id"])
        await db.commit()
        return agent.id


async def _two_conversations(owner, app_factory, monkeypatch, tmp_path, *, retired_colleague=False, reads_first=True):
    """P1: C lists its collaborators and writes the file. P2 (a new session of A for the same human): A hands C another
    task; C reads and rewrites the same path; the result returns to P2. Returns the seed plus P2's identifiers."""
    from app.services.web_chat_runtime import start_web_chat_run

    restore_native_context = _native_context(monkeypatch)

    async def before_parent(seed):
        await restore_native_context(seed)
        if retired_colleague:
            seed["retired_id"] = await _add_colleague(owner, seed, "Retired colleague")

    async def grant(seed):
        await _grant_workspace_files(owner, seed["tenant_id"])

    seed, _ = await _failed_child(owner, app_factory, monkeypatch, tmp_path, child_success=True, deliver=False,
        before_parent=before_parent, before_child_completion=grant,
        child_rounds=[("read_context_resource", {"ref": "a2a-collaborators"}),
            ("write_file", {"path": PATH, "content": "First version of the lighthouse story."})])
    await _deliver_completions(owner, app_factory, seed, expected=1)
    if retired_colleague:
        async with owner() as db:  # the colleague C once listed is gone now
            (await db.get(Agent, seed["retired_id"])).deleted_at = datetime.now(timezone.utc)
            await db.commit()

    async with owner() as db:
        p2 = ChatSession(id=uuid4(), agent_id=seed["agent_id"], tenant_id=seed["tenant_id"],
            user_id=seed["user_id"], source_channel="web")
        db.add(p2)
        await db.commit()
        p2_id = p2.id
        queued = await start_web_chat_run(db=db, agent=await db.get(Agent, seed["agent_id"]),
            user=await db.get(User, seed["user_id"]), session=p2,
            content="Hand T05 to the colleague.", extra_metadata={"source": "websocket_message"})
        await db.commit()
    _, results = await _read_in_run(owner, monkeypatch, UUID(queued["run_id"]), [
        [("delegate_to_agent", {"agent_name": "Weekly colleague", "message": SECOND_STORY})]])
    assert results[0]["status"] == "queued", results[0]
    async with owner() as db:
        second = await db.scalar(select(RuntimeTask).where(RuntimeTask.parent_session_id == str(p2_id),
            RuntimeTask.task_type == "delegation"))
    assert second is not None
    await _complete_child(owner, monkeypatch, second.id, SECOND_RESULT, worker="d8d-c2", rounds=[
        *([("read_file", {"path": PATH})] if reads_first else []),
        ("write_file", {"path": PATH, "content": SECOND_RESULT})])
    refs, returned = await _deliver_completions(owner, app_factory, {**seed, "session_id": p2_id}, expected=1)
    return {**seed, "p2_session_id": p2_id, "p2_task_id": second.id, "p2_result_ref": refs[second.id],
        "p2_return_run": returned[-1]}


@pytest.mark.parametrize("retired_colleague, reads_first", [(False, True), (True, True), (True, False)],
    ids=["history_intact", "old_history_cannot_be_reproved", "rewritten_without_reading_it"])
async def test_colleague_result_from_its_own_earlier_file_is_readable_and_the_next_delegation_starts(
    owner_sessionmaker, app_user_sessionmaker, monkeypatch, tmp_path, auxiliary_models, retired_colleague, reads_first,
):
    """(a) A reads C's result and (b) A hands the next task to another colleague, although C rewrote a file that its
    own earlier conversation of the same person produced. With ``retired_colleague`` one colleague listed in C's old
    collaborator directory is gone, so that old observation can no longer be re-proved by anyone."""
    seed = await _two_conversations(owner_sessionmaker, app_user_sessionmaker, monkeypatch, tmp_path,
        retired_colleague=retired_colleague, reads_first=reads_first)
    await _add_colleague(owner_sessionmaker, seed, "Second colleague")
    run, results = await _read_in_run(owner_sessionmaker, monkeypatch, seed["p2_return_run"], [
        [("check_async_task", {"task_id": str(seed["p2_task_id"])})],
        [("read_runtime_result", {"result_ref": seed["p2_result_ref"]})],
        [("delegate_to_agent", {"agent_name": "Second colleague", "message": "T06: compute 1234+5678."})],
    ])
    assert run.status == "completed", (run.status, run.metadata_json)
    check, read, delegation = results
    assert _page(check, seed["p2_task_id"]).get("result") == SECOND_RESULT, check
    assert read.get("status") == "ok" and SECOND_RESULT in read.get("content", ""), read
    assert delegation["status"] == "queued", delegation
    async with owner_sessionmaker() as db:
        third = await db.scalar(select(RuntimeTask).where(RuntimeTask.parent_session_id == str(seed["p2_session_id"]),
            RuntimeTask.task_type == "delegation", RuntimeTask.id != seed["p2_task_id"]))
    fresh = await _run_child(owner_sessionmaker, monkeypatch, third.id, "T06 = 6912", worker="d8d-c3")
    assert fresh.status == "completed", (fresh.status, fresh.metadata_json.get("terminal_reason"))


async def _hand_colleague_to_another_human(owner, seed):
    async with owner() as db:
        stranger = User(id=uuid4(), username=f"d8d-{uuid4().hex[:8]}", email=f"{uuid4().hex[:8]}@d8d.test",
            password_hash="x", display_name="Another member", tenant_id=seed["tenant_id"])
        db.add(stranger)
        await db.flush()
        colleague = await db.get(Agent, seed["child_agent_id"])
        colleague.owner_user_id = colleague.creator_id = stranger.id
        await db.commit()


async def test_the_same_lineage_is_still_refused_for_a_colleague_another_human_owns(
    owner_sessionmaker, app_user_sessionmaker, monkeypatch, tmp_path, auxiliary_models,
):
    """The same file lineage under a colleague owned by someone else is not the reader's own derivative."""
    seed = await _two_conversations(owner_sessionmaker, app_user_sessionmaker, monkeypatch, tmp_path)
    await _hand_colleague_to_another_human(owner_sessionmaker, seed)
    run, results = await _read_in_run(owner_sessionmaker, monkeypatch, seed["p2_return_run"], [
        [("check_async_task", {"task_id": str(seed["p2_task_id"])})],
        [("read_runtime_result", {"result_ref": seed["p2_result_ref"]})],
    ])
    assert run.status == "completed", (run.status, run.metadata_json)
    check, read = results
    assert _page(check, seed["p2_task_id"]).get("result") is None, check
    assert (_page(check, seed["p2_task_id"]).get("result_publication") or {}).get("status") == "source_access_denied", check
    assert read.get("status") == "source_access_denied" and read.get("reason_code") == "content_source_access_denied", read


async def test_records_of_an_earlier_version_made_in_another_humans_conversation_are_still_refused(
    owner_sessionmaker, app_user_sessionmaker, monkeypatch, tmp_path, auxiliary_models,
):
    """Only the reader's own earlier private work is skipped: if the first version came out of a conversation of
    another human, the reader gets no free pass on its records."""
    seed = await _two_conversations(owner_sessionmaker, app_user_sessionmaker, monkeypatch, tmp_path,
        retired_colleague=True)
    async with owner_sessionmaker() as db:
        stranger = User(id=uuid4(), username=f"d8d-{uuid4().hex[:8]}", email=f"{uuid4().hex[:8]}@d8d.test",
            password_hash="x", display_name="Another member", tenant_id=seed["tenant_id"])
        db.add(stranger)
        await db.flush()
        earlier = await db.get(RuntimeTask, seed["child_id"])
        (await db.get(ChatSession, UUID(earlier.child_session_id))).user_id = stranger.id
        await db.commit()
    run, results = await _read_in_run(owner_sessionmaker, monkeypatch, seed["p2_return_run"], [
        [("check_async_task", {"task_id": str(seed["p2_task_id"])})],
        [("read_runtime_result", {"result_ref": seed["p2_result_ref"]})],
    ])
    assert run.status == "completed", (run.status, run.metadata_json)
    check, read = results
    assert _page(check, seed["p2_task_id"]).get("result") is None, check
    assert read.get("status") == "source_access_denied", read


async def test_a_refused_delegation_instruction_source_is_named_in_the_log(
    owner_sessionmaker, app_user_sessionmaker, monkeypatch, tmp_path, auxiliary_models,
):
    """Run 60 left no log line naming the source that stopped 16 delegations; the refusal logs its code and source."""
    from loguru import logger

    seed = await _two_conversations(owner_sessionmaker, app_user_sessionmaker, monkeypatch, tmp_path)
    await _add_colleague(owner_sessionmaker, seed, "Second colleague")
    await _hand_colleague_to_another_human(owner_sessionmaker, seed)
    await _read_in_run(owner_sessionmaker, monkeypatch, seed["p2_return_run"], [
        [("delegate_to_agent", {"agent_name": "Second colleague", "message": "T06: compute 1234+5678."})]])
    async with owner_sessionmaker() as db:
        third = await db.scalar(select(RuntimeTask).where(RuntimeTask.parent_session_id == str(seed["p2_session_id"]),
            RuntimeTask.task_type == "delegation", RuntimeTask.id != seed["p2_task_id"]))
    lines = []
    sink = logger.add(lines.append, level="WARNING", format="{message}")
    try:
        refused = await _run_child(owner_sessionmaker, monkeypatch, third.id, "T06 = 6912", worker="d8d-c4")
    finally:
        logger.remove(sink)
    assert (refused.status, refused.metadata_json.get("terminal_reason")) == (
        "failed", "delegation_instruction_source_access_denied")
    assert any("Source refusal operation=delegation_instruction code=content_source_" in line
        and "source_kind=agent_directory_observation" in line and "source_id=unknown" not in line
        for line in lines), lines
