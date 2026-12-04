"""fold1: a member's message and a colleague result join the turn that is running.

Production run 62 (2026-12-02): member messages waited 7-12 minutes behind whole
turns, and colleague results whose own turn had ended opened extra integration
turns while another turn was running.

Decision 2026-12-03 (E2E run 62): a member's message and a colleague result join
the running turn.

* Item 1: an ``auto`` input that found no run at accept time but finds one at
  dispatch resolves exactly as accept-time ``auto`` would have, so it steers it.
* Item 2: a steer whose own turn has ended joins the turn that is running
  instead of opening another one.
"""

from __future__ import annotations

import uuid
from datetime import datetime, timedelta, timezone
from types import SimpleNamespace

import pytest
from sqlalchemy import func, select

from tests.services.test_session_input_control_v2 import (
    _accepted_input,
    _authority,
    _mark_web_terminal_boundary_delivered,
    _seed_session,
)
from tests.services.test_session_input_start_race import _add_active_run, _sweep

pytestmark = pytest.mark.usefixtures("migrated_pg_url")

CONTENT = "Also move task T07 to Friday"


async def _allow(**_kwargs):
    from app.runtime.hooks import HookResult

    return HookResult()


async def _accept_live_input(
    owner_sessionmaker, ids, monkeypatch, *, input_id=None, content=CONTENT, requested_kind="auto", runtime_metadata=None
):
    """Accept and admit one input through the live ingress while the dispatcher lags behind.

    The admission is durable and the dispatch sweep has not reached it, which is the
    window in which a turn can start (the production race).
    """

    from app.models.agent import Agent
    from app.models.chat_session import ChatSession
    from app.models.user import User
    from app.services import session_input_dispatch
    from app.services.session_live_input import submit_live_human_input

    _tenant_id, user_id, agent_id, session_id = ids
    input_id = input_id or uuid.uuid4()

    async def dispatch_lags(db, **_kwargs):
        return SimpleNamespace(state="pending", receipt={})

    monkeypatch.setattr(session_input_dispatch, "dispatch_admitted_input_fast_path", dispatch_lags)
    async with owner_sessionmaker() as db:
        payload = await submit_live_human_input(
            db=db,
            agent=await db.get(Agent, agent_id),
            user=await db.get(User, user_id),
            session=await db.get(ChatSession, session_id),
            content=content,
            source="fold1",
            input_id=input_id,
            idempotency_key=f"fold1:{input_id}",
            requested_kind=requested_kind,
            runtime_metadata=runtime_metadata,
        )
        await db.commit()
    return payload


async def _run_ended(owner_sessionmaker, run_id, *, agent_id, session_id) -> None:
    from app.models.runtime_task import RuntimeTask

    async with owner_sessionmaker() as db:
        run = await db.get(RuntimeTask, run_id)
        run.status = "completed"
        run.completed_at = datetime.now(timezone.utc)
        await _mark_web_terminal_boundary_delivered(db, task=run, agent_id=agent_id, session_id=session_id)
        await db.commit()


async def _bind_at_next_round(owner_sessionmaker, *, ids, run_id):
    from app.services.session_human_input import bind_admitted_inputs_to_round

    tenant_id, _user_id, agent_id, session_id = ids
    async with owner_sessionmaker() as db:
        bound = await bind_admitted_inputs_to_round(
            db,
            tenant_id=tenant_id,
            agent_id=agent_id,
            session_id=session_id,
            run_id=run_id,
            turn_id=f"turn-{run_id.hex}",
            round_id="round-2",
            model_request_snapshot_ref="model-request:round-2",
        )
        await db.commit()
        return [row.id for row in bound]


async def _recover_terminal_steers(owner_sessionmaker, tenant_id):
    from app.services.session_input_dispatch import recover_dispatched_terminal_steers_once

    async with owner_sessionmaker() as db:
        return await recover_dispatched_terminal_steers_once(
            db, worker_id="fold1-terminal-steer", stale_after=timedelta(seconds=0), tenant_id=tenant_id
        )


async def _session_runs(owner_sessionmaker, *, tenant_id, session_id) -> int:
    from app.models.runtime_task import RuntimeTask

    async with owner_sessionmaker() as db:
        return await db.scalar(
            select(func.count()).select_from(RuntimeTask).where(
                RuntimeTask.tenant_id == tenant_id, RuntimeTask.parent_session_id == str(session_id)
            )
        )


async def _text_reaches_the_model_once(owner_sessionmaker, *, ids, run_id) -> None:
    """Mirror of the D8b assertions: it is not history of the run that took it, and is history once later."""

    from app.services.session_semantic_history import load_session_semantic_history

    tenant_id, _user_id, agent_id, session_id = ids
    async with owner_sessionmaker() as db:
        own = await load_session_semantic_history(
            db, tenant_id=tenant_id, agent_id=agent_id, session_id=session_id, current_run_id=run_id
        )
        later = await load_session_semantic_history(
            db, tenant_id=tenant_id, agent_id=agent_id, session_id=session_id, current_run_id=uuid.uuid4()
        )
    assert CONTENT not in [m.content for m in own.messages]
    assert [m.content for m in later.messages].count(CONTENT) == 1


async def _joined_running_turn(owner_sessionmaker, monkeypatch):
    """An ``auto`` input accepted while idle; a run starts before dispatch; one sweep joins it."""

    tenant_id, user_id, agent_id, session_id, _ = await _seed_session(owner_sessionmaker)
    ids = (tenant_id, user_id, agent_id, session_id)
    accepted = await _accept_live_input(owner_sessionmaker, ids, monkeypatch)
    assert accepted["intent"] == "start_turn" and accepted["status"] == "accepted", accepted
    run_id = await _add_active_run(
        owner_sessionmaker, tenant_id=tenant_id, user_id=user_id, agent_id=agent_id, session_id=session_id
    )
    outcome = await _sweep(owner_sessionmaker, tenant_id)
    return ids, uuid.UUID(accepted["input_id"]), run_id, outcome


async def test_auto_input_that_finds_a_running_turn_at_dispatch_joins_it(owner_sessionmaker, monkeypatch) -> None:
    """(a) The member's message is a steer of the run that started first; it binds at that run's next round."""

    from app.models.runtime_task import RuntimeTask
    from app.models.session_v2 import SessionCommand, SessionInputAdmission, SessionTurnInput

    ids, input_id, run_id, outcome = await _joined_running_turn(owner_sessionmaker, monkeypatch)
    tenant_id, _user_id, agent_id, session_id = ids
    assert outcome == {"claimed": 1, "dispatched": 1, "deferred": 0, "retried": 0}
    async with owner_sessionmaker() as db:
        row = await db.get(SessionTurnInput, input_id)
        command = await db.get(SessionCommand, row.command_id)
        admission = await db.scalar(select(SessionInputAdmission).where(SessionInputAdmission.input_id == input_id))
        assert row.intent == "steer_current_turn" and row.status == "queued"
        assert row.target_run_id == run_id and row.target_turn_id == f"turn-{run_id.hex}"
        assert row.terminal_fallback == "queue_next_turn" and row.rolled_over_to_turn_id is None
        assert admission.dispatch_state == "dispatched"
        assert (admission.dispatch_receipt_json or {}).get("kind") == "mailbox"
        # The command keeps what was accepted: it is the idempotency record.
        assert command.command_kind == "start_turn" and command.status == "accepted"
        assert await db.get(RuntimeTask, uuid.uuid5(input_id, "session-v2-runtime-run")) is None
    assert await _session_runs(owner_sessionmaker, tenant_id=tenant_id, session_id=session_id) == 1

    assert await _bind_at_next_round(owner_sessionmaker, ids=ids, run_id=run_id) == [input_id]
    async with owner_sessionmaker() as db:
        assert (await db.get(SessionTurnInput, input_id)).status == "bound"
    await _text_reaches_the_model_once(owner_sessionmaker, ids=ids, run_id=run_id)
    # Nothing is left to dispatch and no later sweep starts a turn for it.
    assert await _sweep(owner_sessionmaker, tenant_id) == {"claimed": 0, "dispatched": 0, "deferred": 0, "retried": 0}
    assert await _session_runs(owner_sessionmaker, tenant_id=tenant_id, session_id=session_id) == 1


async def test_joined_input_whose_run_ends_unbound_gets_exactly_one_successor_turn(
    owner_sessionmaker, monkeypatch
) -> None:
    """(b) The run ends before its next round; the existing terminal-steer lane rolls the input over once."""

    from app.models.runtime_task import RuntimeTask
    from app.models.session_v2 import SessionTurnInput

    ids, input_id, run_id, outcome = await _joined_running_turn(owner_sessionmaker, monkeypatch)
    tenant_id, _user_id, agent_id, session_id = ids
    assert outcome == {"claimed": 1, "dispatched": 1, "deferred": 0, "retried": 0}
    await _run_ended(owner_sessionmaker, run_id, agent_id=agent_id, session_id=session_id)

    assert await _recover_terminal_steers(owner_sessionmaker, tenant_id) == {
        "claimed": 1, "dispatched": 1, "deferred": 0, "retried": 0,
    }
    assert await _recover_terminal_steers(owner_sessionmaker, tenant_id) == {
        "claimed": 0, "dispatched": 0, "deferred": 0, "retried": 0,
    }
    successor_id = uuid.uuid5(input_id, "session-v2-successor-run")
    async with owner_sessionmaker() as db:
        row = await db.get(SessionTurnInput, input_id)
        successor = await db.get(RuntimeTask, successor_id)
        assert row.status == "rolled_over" and row.rolled_over_to_turn_id is not None
        assert successor is not None and successor.prompt == CONTENT
        assert await db.scalar(
            select(func.count()).select_from(RuntimeTask).where(
                RuntimeTask.tenant_id == tenant_id, RuntimeTask.prompt == CONTENT
            )
        ) == 1
    assert await _session_runs(owner_sessionmaker, tenant_id=tenant_id, session_id=session_id) == 2


async def test_auto_input_in_a_group_with_another_members_run_stays_deferred(owner_sessionmaker, monkeypatch) -> None:
    """(c) ``_resolve_live_intent`` answers ``queue_next_turn`` there, so the input keeps waiting as before.

    A real group session needs a Feishu installation and external principals, so the
    session row stays private for authority and only the resolver is shown a group:
    the real ``_resolve_live_intent`` runs its group branch with another member's run.
    """

    from app.models.runtime_task import RuntimeTask
    from app.models.session_v2 import SessionInputAdmission, SessionTurnInput
    from app.services import session_live_input, shared_group_authority

    tenant_id, user_id, agent_id, session_id, _ = await _seed_session(owner_sessionmaker)
    ids = (tenant_id, user_id, agent_id, session_id)
    accepted = await _accept_live_input(owner_sessionmaker, ids, monkeypatch)
    input_id = uuid.UUID(accepted["input_id"])
    await _add_active_run(
        owner_sessionmaker, tenant_id=tenant_id, user_id=user_id, agent_id=agent_id, session_id=session_id
    )
    real_resolve = session_live_input._resolve_live_intent
    resolved = []

    async def resolve_in_a_group(db, *, session, **kwargs):
        answer = await real_resolve(db, session=SimpleNamespace(id=session.id, audience_kind="group"), **kwargs)
        resolved.append(answer[0])
        return answer

    async def another_members_run(*_args, **_kwargs):
        return False

    monkeypatch.setattr(session_live_input, "_resolve_live_intent", resolve_in_a_group)
    monkeypatch.setattr(shared_group_authority, "shared_group_input_matches_run", another_members_run)
    assert await _sweep(owner_sessionmaker, tenant_id) == {"claimed": 1, "dispatched": 0, "deferred": 1, "retried": 0}
    assert resolved == ["queue_next_turn"]
    async with owner_sessionmaker() as db:
        row = await db.get(SessionTurnInput, input_id)
        admission = await db.scalar(select(SessionInputAdmission).where(SessionInputAdmission.input_id == input_id))
        receipt = dict(admission.dispatch_receipt_json or {})
        assert row.intent == "start_turn" and row.status == "accepted" and row.target_run_id is None
        assert receipt["kind"] == "deferred" and receipt["code"] == "active_turn_busy_after_admission"
        assert admission.dispatch_state == "pending"
        assert await db.get(RuntimeTask, uuid.uuid5(input_id, "session-v2-runtime-run")) is None


async def test_replay_after_the_fold_returns_without_conflict(owner_sessionmaker, monkeypatch) -> None:
    """(d) Same request, same idempotency key: a command accepted with the key and one accepted without it."""

    from app.models.agent import Agent
    from app.models.chat_session import ChatSession
    from app.models.runtime_task import RuntimeTask
    from app.models.session_v2 import SessionCommand, SessionTurnInput
    from app.models.user import User
    from app.services.session_input_admission import run_user_prompt_admission
    from app.services.session_live_input import submit_live_human_input
    from app.services.session_v2_persistence import accept_human_input

    ids, with_key_id, run_id, outcome = await _joined_running_turn(owner_sessionmaker, monkeypatch)
    tenant_id, user_id, agent_id, session_id = ids
    assert outcome["dispatched"] == 1
    # A command accepted before this change carries no ``requested_kind``; it is dispatched as it always was.
    legacy_id = uuid.uuid4()
    async with owner_sessionmaker() as db:
        authority = await _authority(db, user_id=user_id, agent_id=agent_id, session_id=session_id)
        await accept_human_input(
            db,
            authority=authority,
            intent={
                "kind": "start_turn",
                "input_id": str(legacy_id),
                "idempotency_key": f"fold1:{legacy_id}",
                "session_id": str(session_id),
                "content_parts": [{"type": "text", "text": CONTENT}],
                "runtime_metadata": {"source": "fold1", "channel": "web"},
            },
        )
        await db.commit()
        await run_user_prompt_admission(
            db, authority=authority, input_id=legacy_id, worker_id="fold1-legacy", hook_executor=_allow
        )
    assert await _sweep(owner_sessionmaker, tenant_id) == {"claimed": 1, "dispatched": 0, "deferred": 1, "retried": 0}

    async with owner_sessionmaker() as db:
        keyed = await db.get(SessionCommand, (await db.get(SessionTurnInput, with_key_id)).command_id)
        legacy = await db.get(SessionCommand, (await db.get(SessionTurnInput, legacy_id)).command_id)
        assert keyed.target_json["requested_kind"] == "auto"
        assert "requested_kind" not in legacy.target_json
        assert (await db.get(SessionTurnInput, legacy_id)).intent == "start_turn"

    for input_id, expected_intent in ((with_key_id, "steer_current_turn"), (legacy_id, "start_turn")):
        async with owner_sessionmaker() as db:
            replay = await submit_live_human_input(
                db=db,
                agent=await db.get(Agent, agent_id),
                user=await db.get(User, user_id),
                session=await db.get(ChatSession, session_id),
                content=CONTENT,
                source="fold1",
                input_id=input_id,
                idempotency_key=f"fold1:{input_id}",
                requested_kind="auto",
            )
        assert replay["replayed"] is True and replay["intent"] == expected_intent, replay
    async with owner_sessionmaker() as db:
        assert await db.get(RuntimeTask, uuid.uuid5(with_key_id, "session-v2-runtime-run")) is None
    assert await _session_runs(owner_sessionmaker, tenant_id=tenant_id, session_id=session_id) == 1


async def test_explicit_start_turn_still_waits_for_its_own_turn(owner_sessionmaker, monkeypatch) -> None:
    """An explicit ``start_turn`` (goal continuation, HR handoff, ...) carries no key and is not folded."""

    from app.models.runtime_task import RuntimeTask
    from app.models.session_v2 import SessionCommand, SessionTurnInput

    tenant_id, user_id, agent_id, session_id, _ = await _seed_session(owner_sessionmaker)
    ids = (tenant_id, user_id, agent_id, session_id)
    accepted = await _accept_live_input(owner_sessionmaker, ids, monkeypatch, requested_kind="start_turn")
    input_id = uuid.UUID(accepted["input_id"])
    await _add_active_run(
        owner_sessionmaker, tenant_id=tenant_id, user_id=user_id, agent_id=agent_id, session_id=session_id
    )
    assert await _sweep(owner_sessionmaker, tenant_id) == {"claimed": 1, "dispatched": 0, "deferred": 1, "retried": 0}
    async with owner_sessionmaker() as db:
        row = await db.get(SessionTurnInput, input_id)
        command = await db.get(SessionCommand, row.command_id)
        assert "requested_kind" not in (command.target_json or {})
        assert row.intent == "start_turn" and row.status == "accepted"
        assert await db.get(RuntimeTask, uuid.uuid5(input_id, "session-v2-runtime-run")) is None


async def test_start_race_lost_at_the_unique_index_still_joins_the_running_turn(owner_sessionmaker, monkeypatch) -> None:
    """The run appears between the start's own lookup and its insert: the rolled-back start joins it too.

    The first active-run lookup (the start's own) is blind, so dispatch inserts its turn and
    loses to the active-turn unique index; the fallback rolls back and reaches the same decision.
    """

    from app.models.runtime_task import RuntimeTask
    from app.models.session_v2 import SessionTurnInput
    from app.services import web_chat_runtime

    tenant_id, user_id, agent_id, session_id, _ = await _seed_session(owner_sessionmaker)
    ids = (tenant_id, user_id, agent_id, session_id)
    accepted = await _accept_live_input(owner_sessionmaker, ids, monkeypatch)
    input_id = uuid.UUID(accepted["input_id"])
    run_id = await _add_active_run(
        owner_sessionmaker, tenant_id=tenant_id, user_id=user_id, agent_id=agent_id, session_id=session_id
    )
    real_find_active_run = web_chat_runtime._find_active_run
    calls = {"count": 0}

    async def blind_once(*args, **kwargs):
        calls["count"] += 1
        return None if calls["count"] == 1 else await real_find_active_run(*args, **kwargs)

    monkeypatch.setattr(web_chat_runtime, "_find_active_run", blind_once)
    assert await _sweep(owner_sessionmaker, tenant_id) == {"claimed": 1, "dispatched": 1, "deferred": 0, "retried": 0}
    assert calls["count"] >= 2, "the fallback asked again after the blind lookup"
    async with owner_sessionmaker() as db:
        row = await db.get(SessionTurnInput, input_id)
        assert row.intent == "steer_current_turn" and row.status == "queued" and row.target_run_id == run_id
        assert await db.get(RuntimeTask, uuid.uuid5(input_id, "session-v2-runtime-run")) is None
    assert await _session_runs(owner_sessionmaker, tenant_id=tenant_id, session_id=session_id) == 1


async def test_became_active_before_staged_still_joins_the_running_turn(owner_sessionmaker, monkeypatch) -> None:
    """``start_web_chat_run``'s second 409 detail reaches the same decision as the unique-index race."""

    from fastapi import HTTPException

    from app.models.runtime_task import RuntimeTask
    from app.models.session_v2 import SessionTurnInput
    from app.services import session_input_dispatch

    tenant_id, user_id, agent_id, session_id, _ = await _seed_session(owner_sessionmaker)
    ids = (tenant_id, user_id, agent_id, session_id)
    accepted = await _accept_live_input(owner_sessionmaker, ids, monkeypatch)
    input_id = uuid.UUID(accepted["input_id"])
    run_id = await _add_active_run(
        owner_sessionmaker, tenant_id=tenant_id, user_id=user_id, agent_id=agent_id, session_id=session_id
    )

    async def lost_the_race(*_args, **_kwargs):
        raise HTTPException(status_code=409, detail="A web chat run became active before this turn was staged")

    monkeypatch.setattr(session_input_dispatch, "_start_input_runtime", lost_the_race)
    assert await _sweep(owner_sessionmaker, tenant_id) == {"claimed": 1, "dispatched": 1, "deferred": 0, "retried": 0}
    async with owner_sessionmaker() as db:
        row = await db.get(SessionTurnInput, input_id)
        assert row.intent == "steer_current_turn" and row.status == "queued" and row.target_run_id == run_id
        assert await db.get(RuntimeTask, uuid.uuid5(input_id, "session-v2-runtime-run")) is None


async def _make_run_a_ghost(owner_sessionmaker, *, ids, run_id) -> None:
    """The run stays ``running`` but its transcript already ends with a terminal event (a ghost run)."""

    from app.models.runtime_task import RuntimeTask
    from app.services import web_chat_runtime
    from app.services.chat_transcript import append_session_event

    tenant_id, _user_id, agent_id, session_id = ids
    async with owner_sessionmaker() as db:
        await append_session_event(
            db=db,
            tenant_id=tenant_id,
            agent_id=agent_id,
            session_id=session_id,
            run_id=run_id,
            event_type="assistant_message",
            actor_type="assistant",
            role="assistant",
            content="The final answer of a turn whose run row never settled",
            metadata={"status": "completed"},
            materialize_chat_message=False,
            bridge_to_t0=False,
        )
        await db.commit()
    async with owner_sessionmaker() as db:
        run = await db.get(RuntimeTask, run_id)
        assert run.status == "running"
        assert await web_chat_runtime._terminal_transcript_event_for_run(db, run) is not None


async def _steer_after_its_run_ended_while_another_runs(owner_sessionmaker, *, y_is_a_ghost=False):
    """A steer aimed at X is admitted; X ends; run Y is active when the dispatcher reaches the steer."""

    from app.services.session_input_admission import run_user_prompt_admission

    tenant_id, user_id, agent_id, session_id, x_run_id = await _seed_session(owner_sessionmaker, active_run=True)
    ids = (tenant_id, user_id, agent_id, session_id)
    async with owner_sessionmaker() as db:
        authority = await _authority(db, user_id=user_id, agent_id=agent_id, session_id=session_id)
        steer = await _accepted_input(
            db,
            authority=authority,
            session_id=session_id,
            run_id=x_run_id,
            kind="steer_current_turn",
            content=CONTENT,
        )
        await run_user_prompt_admission(
            db, authority=authority, input_id=steer.input_id, worker_id="fold1-steer", hook_executor=_allow
        )
    await _run_ended(owner_sessionmaker, x_run_id, agent_id=agent_id, session_id=session_id)
    y_run_id = await _add_active_run(
        owner_sessionmaker, tenant_id=tenant_id, user_id=user_id, agent_id=agent_id, session_id=session_id
    )
    if y_is_a_ghost:
        await _make_run_a_ghost(owner_sessionmaker, ids=ids, run_id=y_run_id)
    outcome = await _sweep(owner_sessionmaker, tenant_id)
    return ids, steer.input_id, x_run_id, y_run_id, outcome


async def test_steer_whose_turn_ended_joins_the_running_turn(owner_sessionmaker) -> None:
    """(e) Dispatch re-targets it to Y instead of rolling it over into another turn."""

    from app.models.chat_transcript_event import ChatTranscriptEvent
    from app.models.runtime_task import RuntimeTask
    from app.models.session_v2 import SessionCommand, SessionInputAdmission, SessionTurnInput

    ids, input_id, x_run_id, y_run_id, outcome = await _steer_after_its_run_ended_while_another_runs(owner_sessionmaker)
    tenant_id, _user_id, _agent_id, session_id = ids
    assert outcome == {"claimed": 1, "dispatched": 1, "deferred": 0, "retried": 0}
    async with owner_sessionmaker() as db:
        row = await db.get(SessionTurnInput, input_id)
        command = await db.get(SessionCommand, row.command_id)
        admission = await db.scalar(select(SessionInputAdmission).where(SessionInputAdmission.input_id == input_id))
        assert row.intent == "steer_current_turn" and row.status == "queued"
        assert row.target_run_id == y_run_id and row.target_turn_id == f"turn-{y_run_id.hex}"
        assert row.rolled_over_to_turn_id is None and row.settlement_ref is None
        assert command.status == "accepted"
        assert admission.dispatch_state == "dispatched"
        assert (admission.dispatch_receipt_json or {}).get("kind") == "mailbox"
        assert await db.get(RuntimeTask, uuid.uuid5(input_id, "session-v2-successor-run")) is None
        queued_events = list(await db.scalars(select(ChatTranscriptEvent).where(
            ChatTranscriptEvent.session_id == session_id,
            ChatTranscriptEvent.event_type == "human_input.queued",
            ChatTranscriptEvent.input_id == input_id,
        )))
        assert any((e.metadata_json or {})["v2_payload"].get("target_run_id") == str(y_run_id) for e in queued_events)
        assert not await db.scalar(select(func.count()).select_from(ChatTranscriptEvent).where(
            ChatTranscriptEvent.session_id == session_id, ChatTranscriptEvent.event_type == "human_input.rolled_over"
        ))
    assert await _session_runs(owner_sessionmaker, tenant_id=tenant_id, session_id=session_id) == 2

    assert await _bind_at_next_round(owner_sessionmaker, ids=ids, run_id=y_run_id) == [input_id]
    async with owner_sessionmaker() as db:
        assert (await db.get(SessionTurnInput, input_id)).status == "bound"
    await _text_reaches_the_model_once(owner_sessionmaker, ids=ids, run_id=y_run_id)


async def test_retargeted_steer_whose_new_run_also_ends_rolls_over_once(owner_sessionmaker) -> None:
    """(f) Y ends without binding it: it rolls over to exactly one successor turn."""

    from app.models.runtime_task import RuntimeTask
    from app.models.session_v2 import SessionTurnInput

    ids, input_id, _x_run_id, y_run_id, outcome = await _steer_after_its_run_ended_while_another_runs(owner_sessionmaker)
    tenant_id, _user_id, agent_id, session_id = ids
    assert outcome["dispatched"] == 1
    await _run_ended(owner_sessionmaker, y_run_id, agent_id=agent_id, session_id=session_id)

    assert await _recover_terminal_steers(owner_sessionmaker, tenant_id) == {
        "claimed": 1, "dispatched": 1, "deferred": 0, "retried": 0,
    }
    assert await _recover_terminal_steers(owner_sessionmaker, tenant_id) == {
        "claimed": 0, "dispatched": 0, "deferred": 0, "retried": 0,
    }
    async with owner_sessionmaker() as db:
        row = await db.get(SessionTurnInput, input_id)
        successor = await db.get(RuntimeTask, uuid.uuid5(input_id, "session-v2-successor-run"))
        assert row.status == "rolled_over" and row.rolled_over_to_turn_id is not None
        assert successor is not None and successor.prompt == CONTENT
        assert await db.scalar(
            select(func.count()).select_from(RuntimeTask).where(
                RuntimeTask.tenant_id == tenant_id, RuntimeTask.prompt == CONTENT
            )
        ) == 1
    assert await _session_runs(owner_sessionmaker, tenant_id=tenant_id, session_id=session_id) == 3


async def test_steer_is_never_retargeted_to_the_run_it_was_aimed_at(owner_sessionmaker) -> None:
    """"Another" run means a run other than the steer's own target.

    The steer's turn id no longer matches its still-running target, so it is not a valid
    target and rolls over exactly as before (behind that run); it must not be "re-targeted"
    to the run it was aimed at.
    """

    from app.models.runtime_task import RuntimeTask
    from app.models.session_v2 import SessionTurnInput
    from app.services.session_input_admission import run_user_prompt_admission

    tenant_id, user_id, agent_id, session_id, run_id = await _seed_session(owner_sessionmaker, active_run=True)
    async with owner_sessionmaker() as db:
        authority = await _authority(db, user_id=user_id, agent_id=agent_id, session_id=session_id)
        steer = await _accepted_input(
            db, authority=authority, session_id=session_id, run_id=run_id, kind="steer_current_turn", content=CONTENT
        )
        await run_user_prompt_admission(
            db, authority=authority, input_id=steer.input_id, worker_id="fold1-mismatch", hook_executor=_allow
        )
        (await db.get(RuntimeTask, run_id)).metadata_json = {"turn_id": "turn-the-run-moved-on"}
        await db.commit()

    assert await _sweep(owner_sessionmaker, tenant_id) == {"claimed": 1, "dispatched": 0, "deferred": 1, "retried": 0}
    async with owner_sessionmaker() as db:
        row = await db.get(SessionTurnInput, steer.input_id)
        assert row.status == "rolled_over" and row.target_run_id is None and row.rolled_over_to_turn_id
        assert await db.get(RuntimeTask, uuid.uuid5(steer.input_id, "session-v2-successor-run")) is None


async def test_unbound_steer_of_an_ended_run_is_not_history_of_a_turn_that_starts_before_the_sweep(
    owner_sessionmaker, monkeypatch
) -> None:
    """(g) M is folded into Y; Y ends unbound; Z starts before the terminal-steer sweep re-targets M into Z.

    Z loads its history once at start, while M is still a ``queued`` steer of Y. M must not be in
    it: the sweep then re-targets M into Z and Z's next round binds it, so Z would read M twice.
    """

    from app.models.session_v2 import SessionTurnInput
    from app.services.session_semantic_history import load_session_semantic_history

    ids, input_id, y_run_id, outcome = await _joined_running_turn(owner_sessionmaker, monkeypatch)
    tenant_id, user_id, agent_id, session_id = ids
    assert outcome == {"claimed": 1, "dispatched": 1, "deferred": 0, "retried": 0}
    await _run_ended(owner_sessionmaker, y_run_id, agent_id=agent_id, session_id=session_id)
    z_run_id = await _add_active_run(
        owner_sessionmaker, tenant_id=tenant_id, user_id=user_id, agent_id=agent_id, session_id=session_id
    )
    async with owner_sessionmaker() as db:
        row = await db.get(SessionTurnInput, input_id)
        assert row.intent == "steer_current_turn" and row.status == "queued" and row.target_run_id == y_run_id
        history = await load_session_semantic_history(
            db, tenant_id=tenant_id, agent_id=agent_id, session_id=session_id, current_run_id=z_run_id
        )
    assert CONTENT not in [m.content for m in history.messages]

    await _recover_terminal_steers(owner_sessionmaker, tenant_id)
    async with owner_sessionmaker() as db:
        row = await db.get(SessionTurnInput, input_id)
        assert row.status == "queued" and row.target_run_id == z_run_id and row.rolled_over_to_turn_id is None
    assert await _bind_at_next_round(owner_sessionmaker, ids=ids, run_id=z_run_id) == [input_id]
    await _text_reaches_the_model_once(owner_sessionmaker, ids=ids, run_id=z_run_id)


async def test_message_that_asked_for_plan_mode_is_not_folded_into_a_running_turn(
    owner_sessionmaker, monkeypatch
) -> None:
    """(h) Folding it into a turn that is not in plan mode would silently drop the request: it keeps waiting."""

    from app.models.runtime_task import RuntimeTask
    from app.models.session_v2 import SessionCommand, SessionTurnInput

    tenant_id, user_id, agent_id, session_id, _ = await _seed_session(owner_sessionmaker)
    ids = (tenant_id, user_id, agent_id, session_id)
    accepted = await _accept_live_input(
        owner_sessionmaker, ids, monkeypatch, runtime_metadata={"plan_mode_requested": True}
    )
    input_id = uuid.UUID(accepted["input_id"])
    assert accepted["intent"] == "start_turn" and accepted["status"] == "accepted", accepted
    async with owner_sessionmaker() as db:
        command = await db.get(SessionCommand, (await db.get(SessionTurnInput, input_id)).command_id)
        # The composer's flag reaches the command through the ordinary ``runtime_metadata`` path.
        assert command.target_json["runtime_metadata"]["plan_mode_requested"] is True
        assert command.target_json["requested_kind"] == "auto"
    await _add_active_run(
        owner_sessionmaker, tenant_id=tenant_id, user_id=user_id, agent_id=agent_id, session_id=session_id
    )
    assert await _sweep(owner_sessionmaker, tenant_id) == {"claimed": 1, "dispatched": 0, "deferred": 1, "retried": 0}
    async with owner_sessionmaker() as db:
        row = await db.get(SessionTurnInput, input_id)
        assert row.intent == "start_turn" and row.status == "accepted" and row.target_run_id is None
        assert await db.get(RuntimeTask, uuid.uuid5(input_id, "session-v2-runtime-run")) is None


async def test_colleague_result_never_retargets_into_a_ghost_run(owner_sessionmaker) -> None:
    """(i) Y is still ``running`` but its transcript already ended: the result rolls over as before.

    The terminal-steer sweep only handles runs whose status is terminal, so a result queued on a
    ghost run could stay queued indefinitely or bind into a turn that has already ended.
    """

    from app.models.session_v2 import SessionTurnInput

    ids, input_id, _x_run_id, y_run_id, _outcome = await _steer_after_its_run_ended_while_another_runs(
        owner_sessionmaker, y_is_a_ghost=True
    )
    async with owner_sessionmaker() as db:
        row = await db.get(SessionTurnInput, input_id)
        assert row.status == "rolled_over" and row.rolled_over_to_turn_id is not None
        assert row.target_run_id != y_run_id
