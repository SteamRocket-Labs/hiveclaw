"""A colleague's delegated task takes no follow-up messages (real PostgreSQL).

Decision 2026-12-02 (E2E run 61): when the member asked to amend or redo a colleague's task, the parent
posted into the colleague's earlier delegation session.  Every such follow-up (11 of 11 since 11-01) sent the
colleague into 12-25 unrelated rounds and the parent into 23-56 re-reads that never relayed an answer.  Amend =
a new ``delegate_to_agent`` hand-off with the full instruction, so ``send_agent_session_message`` refuses a
delegation child session after its authority checks and before any write or budget reservation.

These cases drive the REAL tool handler against Testcontainers PostgreSQL, with the delegation seeded by the
authority regression file.  The refusal's neighbors are pinned elsewhere and stay unchanged:

- a follow-up into a spawn_subagent child session is still admitted:
  ``tests/agents/test_subagent_spawn_tool.py::test_send_agent_session_message_still_admits_a_spawn_subagent_child_session``
  and, on PostgreSQL for a non-delegation session,
  ``test_a2a_delegation_session_message_authority.py::test_writable_web_session_unchanged_and_successor_stays_web_chat_turn``;
- denial (wrong peer, wrong root session, cross-tenant, tampered task) sits before the refusal:
  ``test_a2a_delegation_session_message_authority.py`` denial tests;
- the continuation machinery still serves stored records: the seeded-continuation tests in that file.
"""

from __future__ import annotations

import json
import uuid

import pytest
from sqlalchemy import func, select
from sqlalchemy import inspect as sa_inspect

from app.models.chat_session import ChatSession
from app.models.chat_transcript_event import ChatTranscriptEvent
from app.models.runtime_task import RuntimeTask
from app.models.session_v2 import SessionCommand, SessionTurnInput
from tests.integration.test_a2a_delegation_session_message_authority import (
    _bind_db_factories,
    _message_request,
    _seed_delegation,
    _terminalize_run,
)

COUNTED = (RuntimeTask, SessionCommand, SessionTurnInput, ChatTranscriptEvent)


async def _snapshot(owner_sessionmaker, seeded) -> dict:
    """Row counts of everything a follow-up could create, plus every column of the child session row."""

    async with owner_sessionmaker() as db:
        counts = {
            model.__name__: await db.scalar(
                select(func.count()).select_from(model).where(model.tenant_id == seeded["tenant_id"])
            )
            for model in COUNTED
        }
        session = await db.get(ChatSession, seeded["child_session_id"])
        columns = {attr.key: getattr(session, attr.key) for attr in sa_inspect(ChatSession).mapper.column_attrs}
    return {"counts": counts, "child_session": columns}


@pytest.mark.asyncio
@pytest.mark.parametrize("colleague_run", ["active", "completed"])
async def test_follow_up_into_a_colleagues_delegation_session_is_refused(
    owner_sessionmaker, monkeypatch, colleague_run
) -> None:
    """The refusal holds whether the colleague's run is still active or already completed, and writes nothing."""

    import app.tools.handlers.subagent as handler_mod

    _bind_db_factories(monkeypatch, owner_sessionmaker)
    seeded = await _seed_delegation(owner_sessionmaker)
    if colleague_run == "completed":
        await _terminalize_run(owner_sessionmaker, seeded["active_run_id"])

    reservations: list[dict] = []
    continuations: list[dict] = []

    async def spy_reserve(**kwargs):
        reservations.append(kwargs)

    async def spy_continue(**kwargs):
        continuations.append(kwargs)
        raise AssertionError("a refused follow-up must not reach the continuation lane")

    monkeypatch.setattr(handler_mod, "_reserve_agent_session_message_budget", spy_reserve)
    monkeypatch.setattr(handler_mod, "continue_agent_session_from_mailbox", spy_continue)

    before = await _snapshot(owner_sessionmaker, seeded)
    # A budget run on the context is what made the old handler reserve before continuing.
    request = _message_request(seeded, "Also cover appendix B.", budget_run_id=str(uuid.uuid4()))
    result = json.loads(await handler_mod.send_agent_session_message(request))

    assert result["ok"] is False, result
    assert result["error_code"] == "colleague_follow_up_unsupported", result
    assert "delegate_to_agent" in result["error"], result
    assert reservations == [] and continuations == [], (reservations, continuations)
    assert await _snapshot(owner_sessionmaker, seeded) == before
