"""A colleague's own earlier workspace file must not break the requester's current conversation.

Golden task 7 (run 60): one human U talks to assistant A in conversation P1; A hands a task to U's own colleague C,
whose run records its collaborator directory and writes ``workspace/<x>.md``. In a later conversation P2 of U, A hands
C another task; C reads and rewrites the same path. Then (a) A could not read C's P2 result and (b) every later
delegation from A was refused at child start. Owner decision 2026-12-02 (tracker decision table; RL1 rule A of
2026-11-18): when a person's own assistant works with a colleague the same person owns, inside that person's private
conversation, reading the colleague's result and starting the child check present facts only. Another person's
colleague, group or shared audiences, and every outward send keep the full source walk.
"""

import json
import types
from datetime import datetime, timezone
from uuid import UUID, uuid4

import pytest
from sqlalchemy import select

from app.models.agent import Agent, AgentPermission
from app.models.capability_policy import CapabilityPolicy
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


def _run_code_locally(monkeypatch):
    """The suite already runs inside an OS sandbox; replace only the nested sandbox startup and run the real code on the
    real admitted workspace. The code must see the version C just wrote."""
    import asyncio

    from app.services.agent_tool_domains import code_exec
    from app.services.code_execution.contracts import CodeExecutionResult

    async def local_command(command, *, work_dir, env, **_kwargs):
        process = await asyncio.create_subprocess_exec(*command, cwd=work_dir, env=env,
            stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.PIPE)
        stdout, stderr = await process.communicate()
        assert process.returncode == 0 and stdout.decode().strip() == str(len(SECOND_RESULT)), (stdout, stderr)
        return CodeExecutionResult(stdout=stdout.decode(), stderr=stderr.decode(), exit_code=process.returncode)

    monkeypatch.setattr(code_exec, "execute_agent_command", local_command)


async def _two_conversations(owner, app_factory, monkeypatch, tmp_path, *, retired_colleague=False, reads_first=True,
    reads_back=False, retire_now=True, p2_rounds=None):
    """P1: C lists its collaborators and writes the file. P2 (a new session of A for the same human): A hands C another
    task; C reads and rewrites the same path (with ``reads_back``, then runs code that reads the version it just wrote);
    the result returns to P2 (``p2_rounds`` replaces C's P2 tool calls). Returns the seed plus P2's identifiers."""
    from app.services.web_chat_runtime import start_web_chat_run

    if reads_back:
        _run_code_locally(monkeypatch)

    restore_native_context = _native_context(monkeypatch)

    async def before_parent(seed):
        await restore_native_context(seed)
        if retired_colleague:
            seed["retired_id"] = await _add_colleague(owner, seed, "Retired colleague")

    async def grant(seed):
        await _grant_workspace_files(owner, seed["tenant_id"])
        if reads_back:
            async with owner() as db:
                db.add(CapabilityPolicy(tenant_id=seed["tenant_id"], capability="workspace.code.execute",
                    allowed=True, requires_approval=False))
                await db.commit()

    seed, _ = await _failed_child(owner, app_factory, monkeypatch, tmp_path, child_success=True, deliver=False,
        before_parent=before_parent, before_child_completion=grant,
        child_rounds=[("read_context_resource", {"ref": "a2a-collaborators"}),
            ("write_file", {"path": PATH, "content": "First version of the lighthouse story."})])
    await _deliver_completions(owner, app_factory, seed, expected=1)
    if retired_colleague and retire_now:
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
    await _complete_child(owner, monkeypatch, second.id, SECOND_RESULT, worker="d8d-c2", rounds=p2_rounds or [
        *([("read_file", {"path": PATH})] if reads_first else []),
        ("write_file", {"path": PATH, "content": SECOND_RESULT}),
        *([("execute_code", {"language": "python",
            "code": f"print(len(open({PATH.removeprefix('workspace/')!r}, encoding='utf-8').read()))"})]
            if reads_back else [])])
    refs, returned = await _deliver_completions(owner, app_factory, {**seed, "session_id": p2_id}, expected=1)
    return {**seed, "p2_session_id": p2_id, "p2_task_id": second.id, "p2_result_ref": refs[second.id],
        "p2_return_run": returned[-1]}


@pytest.mark.parametrize("retired_colleague, reads_first, reads_back",
    [(False, True, False), (True, True, False), (True, False, False), (False, True, True), (True, True, True)],
    ids=["history_intact", "old_history_cannot_be_reproved", "rewritten_without_reading_it",
        "reads_the_new_version_back_in_code", "old_history_cannot_be_reproved_and_reads_it_back"])
async def test_colleague_result_from_its_own_earlier_file_is_readable_and_the_next_delegation_starts(
    owner_sessionmaker, app_user_sessionmaker, monkeypatch, tmp_path, auxiliary_models, retired_colleague, reads_first,
    reads_back,
):
    """(a) A reads C's result and (b) A hands the next task to another colleague, although C rewrote a file that its
    own earlier conversation of the same person produced. With ``retired_colleague`` one colleague listed in C's old
    collaborator directory is gone, so that old observation can no longer be re-proved by anyone."""
    seed = await _two_conversations(owner_sessionmaker, app_user_sessionmaker, monkeypatch, tmp_path,
        retired_colleague=retired_colleague, reads_first=reads_first, reads_back=reads_back)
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


async def _hand_colleague_to_another_human(owner, seed, agent_id=None, *, company_wide=False, creator_stays=False):
    """Another member now owns the colleague; with ``company_wide`` everyone may still use it (a public colleague), with
    ``creator_stays`` the requester remains its creator and only the owner changes."""
    async with owner() as db:
        stranger = User(id=uuid4(), username=f"d8d-{uuid4().hex[:8]}", email=f"{uuid4().hex[:8]}@d8d.test",
            password_hash="x", display_name="Another member", tenant_id=seed["tenant_id"])
        db.add(stranger)
        await db.flush()
        colleague = await db.get(Agent, agent_id or seed["child_agent_id"])
        colleague.owner_user_id = stranger.id
        if not creator_stays:
            colleague.creator_id = stranger.id
        if company_wide:
            db.add(AgentPermission(agent_id=colleague.id, tenant_id=seed["tenant_id"], scope_type="company",
                access_level="use"))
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


def _plain_tool_results(monkeypatch):
    """_read_in_run parses every tool result as JSON; a result that is a plain sentence (a refused or a memory call)
    is kept as ``{"text": ...}``."""
    from tests.integration import test_d8a_long_conversation_results_postgres as d8a

    def tolerant_loads(text, *args, **kwargs):
        try:
            return json.loads(text, *args, **kwargs)
        except ValueError:
            return {"text": text}

    monkeypatch.setattr(d8a, "json", types.SimpleNamespace(**{**vars(json), "loads": tolerant_loads}))


async def _result_check(app_factory, seed, *, direct, by_session=False):
    """Check C's returned result at the parent's own session, the way a real caller does.

    ``direct``: the parent's own read (check_async_task, read_runtime_result) calls validate_runtime_result_sources with
    its runtime request and ``parent_read=True``. Otherwise the check is the one a dependency walk makes (memory recall,
    an outward send, a child start for another colleague): the runtime_result dependency under the recipient purpose an
    outward send sets, which never passes ``parent_read``.

    ``by_session``: the same ``parent_read=True`` check given the session and user instead of the runtime request. It
    skips runtime identity resolution (which already refuses a completed return in a group session), so it reaches the
    session's own audience condition in ``published_return``."""
    from app.core.source_read_purpose import source_recipient_read
    from app.database import tenant_scoped_session
    from app.models.runtime_result import RuntimeResultObject
    from app.services.content_input_receipts import _validate_input_dependencies
    from app.services.personal_knowledge_access import AgentRuntimePrincipal
    from app.services.runtime_result_sources import validate_runtime_result_sources

    result_id = UUID(seed["p2_result_ref"].split("//", 1)[1].split("/", 1)[0])
    async with tenant_scoped_session(seed["tenant_id"], session_factory=app_factory) as db:
        result = await db.get(RuntimeResultObject, result_id)
        user, session = await db.get(User, seed["user_id"]), await db.get(ChatSession, seed["p2_session_id"])
        if direct and by_session:
            return await validate_runtime_result_sources(db, None, result, user=user, session=session, parent_read=True)
        if direct:
            principal = AgentRuntimePrincipal(agent_id=seed["agent_id"], requester_user_id=seed["user_id"],
                session_id=str(seed["p2_session_id"]), runtime_task_id=str(seed["p2_return_run"]),
                purpose="interactive_session")
            return await validate_runtime_result_sources(db, principal, result, parent_read=True)
        dependency = {"source_kind": "runtime_result",
            "source_id": f"{session.agent_id}\n{session.id}\n{result.id}", "source_version": result.sha256}
        with source_recipient_read(session_id=session.id, user_id=user.id):
            await _validate_input_dependencies(db, seed["tenant_id"], [dependency], user=user)
        return True


async def _delegate_and_start(owner, monkeypatch, seed, agent_name="Second colleague"):
    """P2's parent hands one more task to ``agent_name``; the returned child run starts it."""
    run, results = await _read_in_run(owner, monkeypatch, seed["p2_return_run"], [
        [("delegate_to_agent", {"agent_name": agent_name, "message": "T06: compute 1234+5678."})]])
    assert results[0]["status"] == "queued", results[0]
    async with owner() as db:
        return await db.scalar(select(RuntimeTask).where(RuntimeTask.parent_session_id == str(seed["p2_session_id"]),
            RuntimeTask.task_type == "delegation", RuntimeTask.id != seed["p2_task_id"]))


@pytest.mark.parametrize("creator_stays", [False, True], ids=["owned_and_created_by_another", "created_by_the_requester_owned_by_another"])
async def test_n1_a_colleague_another_human_owns_still_gets_the_full_walk_at_child_start_and_the_refusal_is_logged(
    owner_sessionmaker, app_user_sessionmaker, monkeypatch, tmp_path, auxiliary_models, creator_stays,
):
    """N1. The same unverifiable history, but the colleague the next task goes to is a public colleague that belongs
    to another person (the requester may use it, does not own it).
    Run 60 left no log line for the 16 refused delegations; the refusal logs its operation and code."""
    from loguru import logger

    seed = await _two_conversations(owner_sessionmaker, app_user_sessionmaker, monkeypatch, tmp_path,
        retired_colleague=True)
    second = await _add_colleague(owner_sessionmaker, seed, "Second colleague")
    third = await _delegate_and_start(owner_sessionmaker, monkeypatch, seed)
    await _hand_colleague_to_another_human(owner_sessionmaker, seed, agent_id=second, company_wide=True,
        creator_stays=creator_stays)
    lines = []
    sink = logger.add(lines.append, level="WARNING", format="{message}")
    try:
        refused = await _run_child(owner_sessionmaker, monkeypatch, third.id, "T06 = 6912", worker="d8d-n1")
    finally:
        logger.remove(sink)
    assert (refused.status, refused.metadata_json.get("terminal_reason")) == (
        "failed", "delegation_instruction_source_access_denied")
    assert any("Source refusal operation=delegation_instruction code=content_source_" in line for line in lines), lines


async def test_n5_a_result_is_refused_when_its_present_facts_fail(
    owner_sessionmaker, app_user_sessionmaker, monkeypatch, tmp_path, auxiliary_models,
):
    """N5. The own colleague is deactivated or deleted after the result, or the result is not published to this
    conversation: the walk runs again and the unverifiable history refuses the read. (N2, another person's colleague,
    is the test above.)"""
    from sqlalchemy import delete

    from app.models.runtime_notification_outbox import RuntimeNotificationOutbox
    from app.models.runtime_result import RuntimeResultIntegrationPage
    from app.services.content_input_receipts import ContentInputReceiptError

    seed = await _two_conversations(owner_sessionmaker, app_user_sessionmaker, monkeypatch, tmp_path,
        retired_colleague=True)
    assert await _result_check(app_user_sessionmaker, seed, direct=True) is True  # the skip applies while the facts hold
    for column in ("deactivated_at", "deleted_at"):
        async with owner_sessionmaker() as db:
            setattr(await db.get(Agent, seed["child_agent_id"]), column, datetime.now(timezone.utc))
            await db.commit()
        with pytest.raises(ContentInputReceiptError):
            await _result_check(app_user_sessionmaker, seed, direct=True)
        async with owner_sessionmaker() as db:
            setattr(await db.get(Agent, seed["child_agent_id"]), column, None)
            await db.commit()
    assert await _result_check(app_user_sessionmaker, seed, direct=True) is True
    async with owner_sessionmaker() as db:
        await db.execute(delete(RuntimeNotificationOutbox).where(RuntimeNotificationOutbox.parent_session_id == seed["p2_session_id"]))
        await db.execute(delete(RuntimeResultIntegrationPage).where(
            RuntimeResultIntegrationPage.parent_session_id == seed["p2_session_id"]))
        await db.commit()
    with pytest.raises(ContentInputReceiptError):
        await _result_check(app_user_sessionmaker, seed, direct=True)


async def test_n3_a_group_conversation_keeps_the_full_walk(
    owner_sessionmaker, app_user_sessionmaker, monkeypatch, tmp_path, auxiliary_models,
):
    """N3. Same unverifiable history; the parent conversation is a group conversation: result and child start."""
    from loguru import logger

    from app.services.content_input_receipts import ContentInputReceiptError

    seed = await _two_conversations(owner_sessionmaker, app_user_sessionmaker, monkeypatch, tmp_path,
        retired_colleague=True)
    await _add_colleague(owner_sessionmaker, seed, "Second colleague")
    third = await _delegate_and_start(owner_sessionmaker, monkeypatch, seed)
    # While the conversation is private, the session-based read takes the present-facts path.
    assert await _result_check(app_user_sessionmaker, seed, direct=True, by_session=True) is True
    async with owner_sessionmaker() as db:
        (await db.get(ChatSession, seed["p2_session_id"])).audience_kind = "group"
        await db.commit()
    with pytest.raises(ContentInputReceiptError):
        await _result_check(app_user_sessionmaker, seed, direct=True)
    # The same read in a group conversation fails published_return's audience condition and gets the full walk.
    with pytest.raises(ContentInputReceiptError):
        await _result_check(app_user_sessionmaker, seed, direct=True, by_session=True)
    lines = []
    sink = logger.add(lines.append, level="WARNING", format="{message}")
    try:
        refused = await _run_child(owner_sessionmaker, monkeypatch, third.id, "T06 = 6912", worker="d8d-n3")
    finally:
        logger.remove(sink)
    assert refused.status == "failed", (refused.status, refused.metadata_json.get("terminal_reason"))
    assert str(refused.metadata_json.get("terminal_reason")).startswith("delegation_instruction_source_"), refused.metadata_json
    # A refusal that reaches a concrete source names it (run 60 left no log line at all).
    assert any("operation=delegation_instruction code=content_source_" in line and "source_kind=agent_directory_observation" in line
        and "source_id=unknown" not in line for line in lines), lines


@pytest.mark.parametrize("self_reference", [False, True], ids=["reads_the_new_version_back_in_code", "reaches_itself"])
async def test_the_walk_that_still_runs_accepts_a_read_after_write_and_refuses_a_real_cycle(
    owner_sessionmaker, app_user_sessionmaker, monkeypatch, tmp_path, auxiliary_models, self_reference,
):
    """A dependency walk (outward send, memory recall, another colleague's child start) never takes the parent's direct-read
    skip, so the full walk still runs. Code that reads the version its run just wrote names it in
    its own inputs, which is not a cycle (D8d item C2); a receipt listing itself among its recorded inputs still is."""
    from app.models.chat_artifact import ChatArtifact
    from app.models.organization_identity import ContentInputReceipt
    from app.services.content_input_receipts import ContentInputReceiptError

    seed = await _two_conversations(owner_sessionmaker, app_user_sessionmaker, monkeypatch, tmp_path, reads_back=True)
    if not self_reference:
        assert await _result_check(app_user_sessionmaker, seed, direct=False) is True
        return
    async with owner_sessionmaker() as db:
        artifact = await db.scalar(select(ChatArtifact).where(ChatArtifact.runtime_task_id == seed["p2_task_id"],
            ChatArtifact.path == PATH))
        pin = await db.get(ContentInputReceipt, UUID(artifact.snapshot_json["content_input_receipt_id"]))
        pin.dependencies_json = [*pin.dependencies_json, {
            "source_kind": "workspace_artifact", "source_id": str(pin.id), "source_version": pin.content_sha256}]
        await db.commit()
    with pytest.raises(ContentInputReceiptError) as refused:
        await _result_check(app_user_sessionmaker, seed, direct=False)
    assert refused.value.code == "content_source_unavailable", refused.value.code


async def test_n4_an_email_attachment_built_from_the_own_colleague_result_still_meets_the_full_walk(
    owner_sessionmaker, app_user_sessionmaker, monkeypatch, tmp_path, auxiliary_models,
):
    """N4. The parent reads its own colleague's result (history not provable), writes a summary from it and mails that
    file. Reading the result is allowed (present facts); the outward revalidation walks the whole chain and refuses.
    Pattern: test_rl1_round3_boundaries_postgres.py::test_outward_effect_requires_authorized_body_and_attachment_sources."""
    from app.models.capability_policy import CapabilityPolicy
    from app.services import email_accounts, email_service, runtime_task_worker
    from app.services.owner_action_policy import save_owner_action_policy

    seed = await _two_conversations(owner_sessionmaker, app_user_sessionmaker, monkeypatch, tmp_path,
        retired_colleague=True)
    async with owner_sessionmaker() as db:
        db.add(CapabilityPolicy(tenant_id=seed["tenant_id"], capability="channel.email.send", allowed=True,
            requires_approval=False))
        await save_owner_action_policy(db, tenant_id=seed["tenant_id"], agent_id=seed["agent_id"],
            actions={"tool.external_effect": "full_authority", "tool.local_read": "full_authority",
                "tool.local_write": "full_authority"}, changed_by_user_id=seed["user_id"])
        await db.commit()
    sent = []

    async def mailbox(*args, **kwargs):
        return {"email_address": "sender@example.test", "auth_code": "local-test-only"}

    async def deliver(*, body, _prepared_attachments, **kwargs):
        sent.append((body, _prepared_attachments))
        return "Delivered to the local test sink"

    async def notify(**kwargs):
        pass

    monkeypatch.setattr(email_accounts, "resolve_email_config", mailbox)
    monkeypatch.setattr(email_service, "send_email", deliver)
    monkeypatch.setattr(runtime_task_worker, "notify_runtime_task_worker", notify)
    summary = "workspace/T05_summary.md"
    _plain_tool_results(monkeypatch)
    run, results = await _read_in_run(owner_sessionmaker, monkeypatch, seed["p2_return_run"], [
        [("read_runtime_result", {"result_ref": seed["p2_result_ref"]})],
        [("write_file", {"path": summary, "content": f"Summary: {SECOND_RESULT}"})],
        [("send_email", {"to": "recipient@example.test", "subject": "Summary", "body": "See attached.",
            "attachments": [summary]})],
    ])
    assert run.status == "completed", (run.status, run.metadata_json)
    read, written, mailed = results
    assert read.get("status") == "ok" and SECOND_RESULT in read.get("content", ""), read
    assert sent == [], "UNVERIFIED_COLLEAGUE_HISTORY_REACHED_THE_EMAIL_SINK"
    assert "could not be verified for sharing" in str(mailed), (written, mailed)


async def test_b1_reading_the_own_colleague_result_does_not_waive_its_history_for_another_persons_colleague(
    owner_sessionmaker, app_user_sessionmaker, monkeypatch, tmp_path, auxiliary_models,
):
    """B1. In the requester's private conversation the parent reads its own colleague C's result (present facts only),
    then hands a task to a public colleague another person owns. That child start walks the instruction's sources; the
    walk reaches C's result through validate_runtime_return_dependency, which never passes ``parent_read``, so C's
    history, here unverifiable, still refuses the child start as on main (delegate_to_agent has no outward check)."""
    seed = await _two_conversations(owner_sessionmaker, app_user_sessionmaker, monkeypatch, tmp_path,
        retired_colleague=True)
    second = await _add_colleague(owner_sessionmaker, seed, "Second colleague")
    await _hand_colleague_to_another_human(owner_sessionmaker, seed, agent_id=second, company_wide=True)
    run, results = await _read_in_run(owner_sessionmaker, monkeypatch, seed["p2_return_run"], [
        [("read_runtime_result", {"result_ref": seed["p2_result_ref"]})],
        [("delegate_to_agent", {"agent_name": "Second colleague", "message": "T06: compute 1234+5678."})]])
    read, delegation = results
    assert read.get("status") == "ok" and SECOND_RESULT in read.get("content", ""), read
    assert delegation["status"] == "queued", delegation
    async with owner_sessionmaker() as db:
        third = await db.scalar(select(RuntimeTask).where(RuntimeTask.parent_session_id == str(seed["p2_session_id"]),
            RuntimeTask.task_type == "delegation", RuntimeTask.id != seed["p2_task_id"]))
    refused = await _run_child(owner_sessionmaker, monkeypatch, third.id, "T06 = 6912", worker="d8d-b1")
    assert (refused.status, refused.metadata_json.get("terminal_reason")) == (
        "failed", "delegation_instruction_source_access_denied")


async def test_s2_memory_written_after_reading_the_own_colleague_result_is_withheld_once_a_source_behind_it_changes(
    owner_sessionmaker, app_user_sessionmaker, monkeypatch, tmp_path, auxiliary_models,
):
    """S2. Pattern: test_a4v_revoked_document_derived_memory_postgres.py (read a source, save memory in the same session,
    withdraw the source, recall through the automatic surface). Here the source is the own colleague's result: memory
    saved from a round that read it is recalled through the dependency walk, which never passes ``parent_read``. Once
    a source behind the result (the colleague's own soul file, which its run read) no longer matches what the run
    recorded, that walk refuses and the memory is withheld, as on main
    (owner decision 2026-12-02 keeps memory derived from a withdrawn source blocked)."""
    from pathlib import Path

    from app.config import get_settings
    from app.services import memory_service

    marker, path = "D8D_MEMORY_MARKER", "workspace/T05_other.md"
    # C writes a new file in the one run the parent reads: a memory write walks the round's sources as the parent's
    # runtime reader, which refuses records of other runs and of directory reads (run 59), on main as well.
    seed = await _two_conversations(owner_sessionmaker, app_user_sessionmaker, monkeypatch, tmp_path,
        p2_rounds=[("write_file", {"path": path, "content": SECOND_RESULT})])
    async with owner_sessionmaker() as db:
        db.add(CapabilityPolicy(tenant_id=seed["tenant_id"], capability="agent.memory.write", allowed=True,
            requires_approval=False))
        await db.commit()
    _plain_tool_results(monkeypatch)
    run, results = await _read_in_run(owner_sessionmaker, monkeypatch, seed["p2_return_run"], [
        [("read_runtime_result", {"result_ref": seed["p2_result_ref"]})],
        [("save_memory", {"content": f"Remember {marker}: the colleague wrote a second lighthouse story.",
            "category": "project"})]])
    assert len(results) == 2 and results[0].get("status") == "ok", results
    assert "Saved memory" in str(results[1]), results[1]

    async def recalled():
        context = await memory_service.build_memory_context(seed["agent_id"], seed["tenant_id"],
            session_id=str(seed["p2_session_id"]), runtime_task_id=str(seed["p2_return_run"]),
            current_user_id=seed["user_id"], return_result=True)
        return context.content

    assert marker in await recalled()  # positive control: the memory is recalled while its sources verify
    soul = Path(get_settings().AGENT_DATA_DIR) / str(seed["child_agent_id"]) / "soul.md"
    soul.write_text(soul.read_text() + "\nA rule added after the memory was saved.\n")
    assert marker not in await recalled()


async def _parent_memory(owner, app_factory, monkeypatch, seed):
    """A real explicit memory of the parent assistant A, saved before P2's returned run starts, so that run's rounds recall
    it and name it among their sources, as in production (run60_deps_probe.out: 6 explicit_memory sources in every parent
    round). Returns the memory context (to retire it later), its source dependency and its entry id."""
    from pathlib import Path
    from types import SimpleNamespace
    from uuid import uuid5

    from app.config import get_settings
    from app.memory.write_gate import MemoryWriteDecision
    from app.models.organization_identity import ContentInputReceipt
    from app.services import agent_tools
    from app.services.explicit_memory_authority import source_dependency
    from tests.integration.test_m4c_explicit_memory_scope_postgres import memory_call, new_owner_work

    n = SimpleNamespace(tenant=seed["tenant_id"], user=seed["user_id"], agent=seed["agent_id"],
        root=Path(get_settings().AGENT_DATA_DIR) / str(seed["agent_id"]), service=agent_tools._get_tool_runtime_service())
    n.session, n.run = await new_owner_work(n, owner)

    async def review(content, *, category, **_kwargs):
        return MemoryWriteDecision(original_content=content, content=content, category=category,
            sensitivity="PL1_public", metadata={"threat_gate_method": "controlled_reference_reviewer"})

    monkeypatch.setattr("app.memory.explicit_overlay.prepare_memory_write_with_llm", review)
    async with owner() as db:
        for capability in ("agent.memory.write", "agent.memory.read"):
            db.add(CapabilityPolicy(tenant_id=seed["tenant_id"], capability=capability, allowed=True,
                requires_approval=False))
        await db.commit()
    content = "Remember D8D_PARENT_MEMORY: the weekly planning meeting is on Mondays."
    saved, written = await memory_call(n, app_factory, "save_memory", {"content": content, "category": "project"},
        command=f"Remember this private fact: {content}")
    assert "Saved memory" in saved and content in saved, saved
    async with owner() as db:
        receipt = await db.get(ContentInputReceipt, uuid5(written.id, "explicit-memory-source"))
        return n, source_dependency(receipt), receipt.authority_json["entry_id"]


@pytest.mark.parametrize("retired", [False, True], ids=["memory_valid", "memory_retired_before_the_child_starts"])
async def test_the_next_delegation_starts_although_the_parents_rounds_recall_memory_and_the_history_is_unverifiable(
    owner_sessionmaker, app_user_sessionmaker, monkeypatch, tmp_path, auxiliary_models, retired,
):
    """Run 60 shape: the parent's rounds name explicit_memory sources (production probe run60_deps_probe.out) next to the
    colleague history that cannot be re-proved. The child start for the requester's own colleague in the requester's
    private conversation checks the recalled memory (11-10: memory derived from a withdrawn source stays blocked, so a
    retired memory still refuses it) and the colleague's execution access, but not the rest of the history."""
    from app.models.session_v2 import SessionModelResult

    seed = await _two_conversations(owner_sessionmaker, app_user_sessionmaker, monkeypatch, tmp_path,
        retired_colleague=True)
    await _add_colleague(owner_sessionmaker, seed, "Second colleague")
    memory, source, entry = await _parent_memory(owner_sessionmaker, app_user_sessionmaker, monkeypatch, seed)
    third = await _delegate_and_start(owner_sessionmaker, monkeypatch, seed)
    async with owner_sessionmaker() as db:
        models = list(await db.scalars(select(SessionModelResult).where(
            SessionModelResult.run_id == seed["p2_return_run"])))
    assert models and all(source in model.model_request_snapshot_json["input_bindings"]["dependencies"]
        for model in models), "the parent's rounds must recall the memory"
    if retired:
        from tests.integration.test_m4c_explicit_memory_scope_postgres import memory_call

        gone, _call_row = await memory_call(memory, app_user_sessionmaker, "retire_memory",
            {"memory_id": entry, "reason": "privacy"}, command="Withdraw this memory for privacy")
        assert json.loads(gone)["status"] == "completed", gone
    child = await _run_child(owner_sessionmaker, monkeypatch, third.id, "T06 = 6912", worker="d8d-mem")
    if retired:
        assert child.status == "failed", (child.status, child.metadata_json.get("terminal_reason"))
        assert str(child.metadata_json.get("terminal_reason")).startswith("delegation_instruction_source_"), child.metadata_json
    else:
        assert child.status == "completed", (child.status, child.metadata_json.get("terminal_reason"))
