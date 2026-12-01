from __future__ import annotations

from types import SimpleNamespace
from uuid import uuid4

import pytest


class _ScalarsResult:
    def __init__(self, rows):
        self._rows = rows

    def scalars(self):
        return self

    def all(self):
        return list(self._rows)


class _SharedCoordinationSession:
    def __init__(self):
        self.added = []
        self.execute_calls = 0
        self.commits = 0

    async def __aenter__(self):
        return self

    async def __aexit__(self, exc_type, exc, tb):
        return False

    def add(self, row):
        self.added.append(row)

    async def flush(self):
        pass

    async def commit(self):
        self.commits += 1

    async def rollback(self):  # pragma: no cover
        pass

    async def execute(self, _stmt):
        self.execute_calls += 1
        if self.execute_calls == 1:
            return _ScalarsResult([])
        return _ScalarsResult(self.added)


class _CaptureQuerySession:
    def __init__(self):
        self.statements = []

    async def __aenter__(self):
        return self

    async def __aexit__(self, exc_type, exc, tb):
        return False

    async def execute(self, stmt):
        self.statements.append(stmt)
        return _ScalarsResult([])


class _TeamRowsSession:
    def __init__(self, *, team, member):
        self._team = team
        self._member = member
        self.execute_calls = 0

    async def __aenter__(self):
        return self

    async def __aexit__(self, exc_type, exc, tb):
        return False

    async def execute(self, _stmt):
        self.execute_calls += 1
        if self.execute_calls in {1, 2}:
            return _ScalarsResult([])
        if self.execute_calls == 3:
            return _ScalarsResult([self._team])
        return _ScalarsResult([self._member])


class _ChildTeamRowsSession:
    def __init__(self, *, team, member):
        self._team = team
        self._member = member
        self.execute_calls = 0

    async def __aenter__(self):
        return self

    async def __aexit__(self, exc_type, exc, tb):
        return False

    async def execute(self, _stmt):
        self.execute_calls += 1
        if self.execute_calls in {1, 2, 3}:
            return _ScalarsResult([])
        if self.execute_calls == 4:
            return _ScalarsResult([self._member])
        if self.execute_calls == 5:
            return _ScalarsResult([self._team])
        return _ScalarsResult([self._member])


def test_render_team_context_block_surfaces_runtime_tasks_and_mailbox() -> None:
    from app.services.agent_team_context import render_team_context_block

    run_id = uuid4()
    block = render_team_context_block(
        tasks=[
            {
                "id": run_id,
                "task_type": "subagent",
                "status": "running",
                "child_agent_name": "researcher",
                "result_summary": "",
            }
        ],
        signals=[
            {
                "signal_type": "subagent_completed",
                "from_agent_id": "researcher",
                "content": "researcher completed market scan",
                "thread_id": str(run_id),
            }
        ],
    )

    assert "## Team Context" in block
    assert "subagent" in block
    assert "researcher" in block
    assert "running" in block
    assert "## Teammate Mailbox" in block
    assert "subagent_completed" in block
    assert "researcher completed market scan" in block
    assert "poll" not in block.lower()
    assert "Session/T0" in block
    assert "truth source" not in block


def test_render_team_context_block_surfaces_shared_task_list() -> None:
    from app.services.agent_team_context import render_team_context_block

    block = render_team_context_block(
        teams=[
            {
                "id": uuid4(),
                "name": "Review Team",
                "status": "active",
                "members": [{"member_name": "critic", "status": "idle", "chat_session_id": str(uuid4())}],
            }
        ],
        shared_tasks=[
            {
                "id": "todo-1",
                "title": "Review prompt and hook parity",
                "status": "pending",
                "owner": "critic",
                "description": "Compare against CC baseline.",
            }
        ],
    )

    assert "## Team Shared Task List" in block
    assert "Review prompt and hook parity" in block
    assert "owner=critic" in block
    assert "pending" in block


def test_render_team_context_preserves_complete_authorized_semantics() -> None:
    from app.services.agent_team_context import render_team_context_block

    task_tail = "TEAM_TASK_DECISIVE_TAIL"
    signal_tail = "TEAM_SIGNAL_DECISIVE_TAIL"
    task_id = uuid4()
    block = render_team_context_block(
        tasks=[
            {
                "id": task_id if index == 0 else uuid4(),
                "task_type": "subagent",
                "status": "completed",
                "child_agent_name": f"worker-{index}",
                "result_summary": ("t" * 400 + task_tail) if index == 0 else f"task-{index}",
            }
            for index in range(9)
        ],
        signals=[
            {
                "signal_type": "subagent_completed",
                "from_agent_id": f"worker-{index}",
                "thread_id": str(uuid4()),
                "content": ("s" * 400 + signal_tail) if index == 0 else f"signal-{index}",
            }
            for index in range(9)
        ],
    )

    assert str(task_id) in block
    assert task_tail in block
    assert signal_tail in block
    assert "worker-8" in block
    assert "signal-8" in block


@pytest.mark.asyncio
async def test_prompt_facing_team_context_reads_agent_team_rows(monkeypatch) -> None:
    from app.services import agent_team_context
    from app.services.agent_team_context import build_prompt_facing_team_context

    agent_id = uuid4()
    team_id = uuid4()
    session_id = uuid4()
    member_session_id = uuid4()
    team = SimpleNamespace(id=team_id, name="Review Team", status="active", parent_session_id=session_id)
    member = SimpleNamespace(
        id=uuid4(),
        team_id=team_id,
        member_name="critic",
        member_role="Review prompt and hook gaps",
        chat_session_id=member_session_id,
        status="idle",
        runtime_task_id=None,
        runtime_task_type="team_member",
    )
    shared_session = _TeamRowsSession(team=team, member=member)
    monkeypatch.setattr(agent_team_context, "tenant_scoped_session", lambda _tenant_id: shared_session)

    rendered = await build_prompt_facing_team_context(
        agent_id=agent_id,
        tenant_id=uuid4(),
        session_id=session_id,
    )

    assert "## Agent Team Workspace" in rendered
    assert "Review Team" in rendered
    assert "critic" in rendered
    assert "Review prompt and hook gaps" in rendered
    assert str(member_session_id) in rendered


@pytest.mark.asyncio
async def test_prompt_facing_team_context_does_not_mechanically_prune_authorized_rows(monkeypatch) -> None:
    from app.services import agent_team_context
    from app.services.agent_team_context import build_prompt_facing_team_context

    session = _CaptureQuerySession()
    monkeypatch.setattr(agent_team_context, "tenant_scoped_session", lambda _tenant_id: session)

    await build_prompt_facing_team_context(
        agent_id=uuid4(),
        tenant_id=uuid4(),
        session_id=None,
    )

    assert session.statements
    assert all(getattr(stmt, "_limit_clause", None) is None for stmt in session.statements)


@pytest.mark.asyncio
async def test_prompt_facing_team_context_resolves_team_from_member_session_and_parent_ledger(monkeypatch) -> None:
    from app.services import agent_team_context
    from app.services.agent_team_context import build_prompt_facing_team_context

    agent_id = uuid4()
    team_id = uuid4()
    parent_session_id = uuid4()
    member_session_id = uuid4()
    team = SimpleNamespace(id=team_id, name="Review Team", status="active", parent_session_id=parent_session_id)
    member = SimpleNamespace(
        id=uuid4(),
        team_id=team_id,
        member_name="critic",
        member_role="Review prompt and hook gaps",
        chat_session_id=member_session_id,
        status="idle",
        runtime_task_id=None,
        runtime_task_type="team_member",
    )
    shared_session = _ChildTeamRowsSession(team=team, member=member)
    ledger_calls = []

    def fake_read_agent_work_ledger_view(**kwargs):
        ledger_calls.append(kwargs)
        return {
            "todo_items": [
                {
                    "id": "todo-1",
                    "title": "Review prompt and hook parity",
                    "status": "pending",
                    "owner": "critic",
                }
            ]
        }

    monkeypatch.setattr(agent_team_context, "tenant_scoped_session", lambda _tenant_id: shared_session)
    monkeypatch.setattr(agent_team_context, "read_agent_work_ledger_view", fake_read_agent_work_ledger_view)

    rendered = await build_prompt_facing_team_context(
        agent_id=agent_id,
        tenant_id=uuid4(),
        session_id=member_session_id,
    )

    assert "## Agent Team Workspace" in rendered
    assert "Review Team" in rendered
    assert "critic" in rendered
    assert "## Team Shared Task List" in rendered
    assert "Review prompt and hook parity" in rendered
    assert "owner=critic" in rendered
    assert ledger_calls[0]["agent_id"] == agent_id
    assert ledger_calls[0]["session_id"] == str(parent_session_id)


@pytest.mark.asyncio
async def test_agent_runtime_context_includes_team_context(monkeypatch) -> None:
    from app.services import agent_context

    async def fake_team_context(**kwargs):
        assert kwargs["agent_id"]
        assert kwargs["tenant_id"] == "tenant-1"
        assert kwargs["session_id"] == "session-1"
        return "## Team Context\n- teammate state"

    async def fake_runtime_sections(*_args, **_kwargs):
        return ["\n## Current Time\n2026-06-15 00:00:00 (UTC)"]

    monkeypatch.setattr(agent_context, "_build_runtime_metadata_sections", fake_runtime_sections)
    monkeypatch.setattr(agent_context, "build_prompt_facing_team_context", fake_team_context)

    rendered = await agent_context.build_agent_runtime_context(
        uuid4(),
        current_user_name="Example Owner",
        tenant_id="tenant-1",
        session_id="session-1",
    )

    assert "## Team Context" in rendered
    assert "teammate state" in rendered


@pytest.mark.asyncio
async def test_default_gateway_scope_writes_mailbox_signal_read_by_team_context(monkeypatch) -> None:
    from app.agents import coordination_wiring
    from app.agents.coordination_wiring import gateway_scope
    from app.config import Settings
    from app.services import agent_team_context
    from app.services.agent_team_context import build_prompt_facing_team_context

    assert Settings().COORDINATION_BACKEND == "postgres"

    shared_session = _SharedCoordinationSession()
    monkeypatch.setattr(coordination_wiring, "tenant_scoped_session", lambda _tenant_id: shared_session)
    monkeypatch.setattr(agent_team_context, "tenant_scoped_session", lambda _tenant_id: shared_session)

    tenant_id = uuid4()
    sender_id = uuid4()
    receiver_id = uuid4()

    async with gateway_scope(tenant_id=tenant_id) as gateway:
        await gateway.send_signal(
            from_agent_id=str(sender_id),
            to_agent_id=str(receiver_id),
            content="researcher completed market scan",
            signal_type="subagent_completed",
            thread_id="thread-1",
        )

    rendered = await build_prompt_facing_team_context(
        agent_id=receiver_id,
        tenant_id=tenant_id,
        session_id="thread-1",
    )

    assert "## Teammate Mailbox" in rendered
    assert "subagent_completed" in rendered
    assert "researcher completed market scan" in rendered
    assert shared_session.commits == 1


class _CompletedOnlyTeamSession:
    """DB double for a session whose only delegation is completed: task rows first, then empty signal/team rows."""

    def __init__(self, *, task, chat_session):
        self._task, self._chat_session = task, chat_session
        self.execute_calls, self.added, self.commits = 0, [], 0

    async def __aenter__(self):
        return self

    async def __aexit__(self, exc_type, exc, tb):
        return False

    async def execute(self, _stmt):
        self.execute_calls += 1
        return _ScalarsResult([self._task] if self.execute_calls == 1 else [])

    async def get(self, model, _key, **_kwargs):
        return self._chat_session if model.__name__ == "ChatSession" else None

    def add(self, row):
        self.added.append(row)

    async def commit(self):
        self.commits += 1


async def _completed_only_block(monkeypatch, *, principal_agent_matches):
    """Build the team block of a private session holding one completed, published delegation."""
    from app.services import agent_team_context, content_input_receipts, runtime_result_sources

    agent_id, session_id, user_id, result_id = uuid4(), uuid4(), uuid4(), uuid4()
    task = SimpleNamespace(id=uuid4(), task_type="delegation", status="completed", child_agent_id=uuid4(),
        child_agent_name="Weekly colleague", prompt="List three points.", result_summary="Three points.",
        parent_session_id=str(session_id), child_session_id=str(uuid4()))
    chat_session = SimpleNamespace(audience_kind="private", user_id=user_id, tenant_id=uuid4(), agent_id=agent_id)
    db = _CompletedOnlyTeamSession(task=task, chat_session=chat_session)
    result_ref = {"source_kind": "runtime_result", "source_id": f"{agent_id}\n{session_id}\n{result_id}",
        "source_version": "a" * 64}

    async def published_result(*_args, **_kwargs):
        return result_ref

    async def actor(_db, _tenant_id, _request):
        principal = SimpleNamespace(agent_id=agent_id if principal_agent_matches else uuid4(),
            session_id=session_id, runtime_task_id=uuid4())
        return principal, SimpleNamespace(id=user_id)

    monkeypatch.setattr(agent_team_context, "tenant_scoped_session", lambda _tenant_id: db)
    monkeypatch.setattr(runtime_result_sources, "result_source_reference", published_result)
    monkeypatch.setattr(content_input_receipts, "_runtime_input_actor", actor)
    source_refs, unbound = [], []
    rendered = await agent_team_context.build_prompt_facing_team_context(
        agent_id=agent_id, tenant_id=chat_session.tenant_id, session_id=session_id, source_refs=source_refs,
        source_unbound=unbound, runtime_principal=object())
    return rendered, source_refs, unbound, db, (agent_id, session_id, result_ref)


@pytest.mark.asyncio
async def test_completed_only_team_block_is_recorded_for_its_own_principal(monkeypatch) -> None:
    rendered, source_refs, unbound, db, (agent_id, session_id, result_ref) = await _completed_only_block(
        monkeypatch, principal_agent_matches=True)

    assert "Weekly colleague" in rendered and not unbound
    assert source_refs[0] == result_ref
    team_ref = source_refs[-1]
    assert team_ref["source_kind"] == "runtime_team_context"
    assert len(team_ref["source_id"].split("\n")) == 3 and team_ref["source_id"].startswith(f"{agent_id}\n{session_id}\n")
    assert db.commits == 1 and len(db.added) == 1
    assert db.added[0].metadata_json["observation"]["pending_task_ids"] == []


@pytest.mark.asyncio
async def test_completed_only_team_block_keeps_the_two_part_ref_when_the_principal_is_another_agent(monkeypatch) -> None:
    """A principal of another agent must not drop the block: a completed-only block never needed a principal."""
    from app.services.session_model_inputs import _hash

    rendered, source_refs, unbound, db, (agent_id, session_id, result_ref) = await _completed_only_block(
        monkeypatch, principal_agent_matches=False)

    assert "Weekly colleague" in rendered and not unbound
    assert source_refs == [result_ref, {"source_kind": "runtime_team_context",
        "source_id": f"{agent_id}\n{session_id}", "source_version": _hash(rendered)}]
    assert db.commits == 0 and db.added == []


@pytest.mark.asyncio
@pytest.mark.parametrize(("raised", "expected"), [
    ("typed_503", ("content_source_unavailable", 503)),
    ("value_error", ("content_source_changed", 403)),
    ("attribute_error", ("content_source_changed", 403)),
])
async def test_two_part_team_context_refusal_keeps_its_typed_status(monkeypatch, raised, expected) -> None:
    """Re-deriving the team block may fail in code (403 changed) or refuse with its own typed status (kept as is)."""
    from app.services import agent_team_context, content_input_receipts, runtime_result_sources
    from app.services.content_input_receipts import ContentInputReceiptError
    from app.services.runtime_result_sources import validate_runtime_return_dependency

    agent_id, session_id, tenant_id = uuid4(), uuid4(), uuid4()
    chat_session = SimpleNamespace(tenant_id=tenant_id, agent_id=agent_id)

    class Db:
        async def get(self, _model, _key, **_kwargs):
            return chat_session

    async def no_checkpoint(*_args, **_kwargs):
        return None

    async def authorized(*_args, **_kwargs):
        return None

    async def rebuilt(**_kwargs):
        raise {"typed_503": ContentInputReceiptError("content_source_unavailable", "Not available.", 503),
            "value_error": ValueError("changed"), "attribute_error": AttributeError("no principal")}[raised]

    monkeypatch.setattr(runtime_result_sources, "_return_session_checkpoint", no_checkpoint)
    monkeypatch.setattr(content_input_receipts, "_authorize_session_input_source", authorized)
    monkeypatch.setattr(agent_team_context, "build_prompt_facing_team_context", rebuilt)

    with pytest.raises(ContentInputReceiptError) as refusal:
        await validate_runtime_return_dependency(Db(), tenant_id, {"source_kind": "runtime_team_context",
            "source_id": f"{agent_id}\n{session_id}", "source_version": "b" * 64},
            user=SimpleNamespace(id=uuid4()), runtime_request=None)
    assert (refusal.value.code, refusal.value.status_code) == expected
