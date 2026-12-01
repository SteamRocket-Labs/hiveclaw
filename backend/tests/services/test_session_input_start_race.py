"""D8b: a message sent while the assistant is busy is never settled as refused.

Production run 59 (2026-12-01): a ``start_turn`` input was admitted while no run
was active, a run became active before dispatch, and dispatch terminally
rejected the input (``active_turn_conflict_after_admission``).  The page showed
"not sent" while the assistant later acted on the text.  The two tests below pin
the two halves: the input waits and runs once, and a rejected input never
reaches a later model context.
"""

from __future__ import annotations

import uuid
from datetime import datetime, timezone

import pytest
from sqlalchemy import func, select

from tests.services.test_session_input_control_v2 import (
    _accepted_input,
    _authority,
    _mark_web_terminal_boundary_delivered,
    _seed_session,
)

pytestmark = pytest.mark.usefixtures("migrated_pg_url")

CONTENT = "Please change task T03 and delegate T06 to T10"


async def _allow(**_kwargs):
    from app.runtime.hooks import HookResult

    return HookResult()


async def _admit_start_turn(owner_sessionmaker, ids, *, content: str, hook_executor=None):
    from app.services.session_input_admission import run_user_prompt_admission

    _tenant_id, user_id, agent_id, session_id = ids
    async with owner_sessionmaker() as db:
        authority = await _authority(db, user_id=user_id, agent_id=agent_id, session_id=session_id)
        accepted = await _accepted_input(db, authority=authority, session_id=session_id, content=content)
        admitted = await run_user_prompt_admission(
            db,
            authority=authority,
            input_id=accepted.input_id,
            worker_id="start-race-admission",
            hook_executor=hook_executor or _allow,
        )
    return accepted, admitted


async def _admitted_start_turn(owner_sessionmaker, *, content: str = CONTENT):
    tenant_id, user_id, agent_id, session_id, _ = await _seed_session(owner_sessionmaker)
    accepted, admitted = await _admit_start_turn(
        owner_sessionmaker, (tenant_id, user_id, agent_id, session_id), content=content
    )
    return tenant_id, user_id, agent_id, session_id, accepted, admitted


async def test_start_turn_that_loses_the_start_race_waits_and_runs_once(owner_sessionmaker) -> None:
    """Replaces the old terminal-rejection contract for the same race.

    The previous test asserted that this race settles the input as ``rejected``.
    That is the bug the member saw (run 59), so the expectation changed: the
    admitted input is deferred, stays pending, and starts its own turn once the
    blocking run is terminal.
    """

    from app.models.runtime_task import RuntimeTask
    from app.models.session_v2 import SessionCommand, SessionInputAdmission, SessionTurnInput
    from app.services.runtime_task_worker import recover_session_input_dispatches_once
    from app.services.session_semantic_history import load_session_semantic_history

    tenant_id, user_id, agent_id, session_id, accepted, admitted = await _admitted_start_turn(owner_sessionmaker)
    competing_run_id = uuid.uuid4()
    async with owner_sessionmaker() as db:
        # A run becomes active between intent resolution and dispatch.
        db.add(
            RuntimeTask(
                id=competing_run_id,
                task_type="web_chat_turn",
                status="running",
                parent_agent_id=agent_id,
                child_agent_id=agent_id,
                tenant_id=tenant_id,
                parent_session_id=str(session_id),
                child_session_id=str(session_id),
                root_user_id=user_id,
                root_session_id=str(session_id),
                root_runtime_task_id=competing_run_id,
                prompt="won the start race",
                metadata_json={"turn_id": f"turn-{competing_run_id.hex}"},
            )
        )
        await db.commit()

    async def sweep():
        return await recover_session_input_dispatches_once(
            worker_id="start-race-dispatch", tenant_id=tenant_id, session_factory=owner_sessionmaker
        )

    first = await sweep()
    async with owner_sessionmaker() as db:
        row = await db.get(SessionTurnInput, accepted.input_id)
        command = await db.get(SessionCommand, accepted.command_id)
        admission = await db.get(SessionInputAdmission, admitted.admission_id)
        receipt = dict(admission.dispatch_receipt_json or {})
        assert row.status == "accepted", "the input must not be settled while it waits"
        assert command.status != "rejected" and not (command.rejection_json or {})
        assert receipt["kind"] == "deferred" and receipt["retryable"] is True
        assert receipt["code"] == "active_turn_busy_after_admission"
        assert admission.state == "admitted" and admission.dispatch_state == "pending"
        assert first == {"claimed": 1, "dispatched": 0, "deferred": 1, "retried": 0}
        assert await db.get(RuntimeTask, uuid.uuid5(accepted.input_id, "session-v2-runtime-run")) is None
        # The blocking run must not read the waiting input as history: it runs
        # as its own turn later, so reading it now would deliver it twice.
        blocking = await load_session_semantic_history(
            db, tenant_id=tenant_id, agent_id=agent_id, session_id=session_id, current_run_id=competing_run_id
        )
        assert CONTENT not in [m.content for m in blocking.messages]

    # Still blocked: it keeps waiting and never starts a second run beside the active one.
    assert await sweep() == {"claimed": 1, "dispatched": 0, "deferred": 1, "retried": 0}

    async with owner_sessionmaker() as db:
        competing = await db.get(RuntimeTask, competing_run_id)
        competing.status = "completed"
        competing.completed_at = datetime.now(timezone.utc)
        await _mark_web_terminal_boundary_delivered(db, task=competing, agent_id=agent_id, session_id=session_id)
        await db.commit()

    assert await sweep() == {"claimed": 1, "dispatched": 1, "deferred": 0, "retried": 0}
    assert await sweep() == {"claimed": 0, "dispatched": 0, "deferred": 0, "retried": 0}
    async with owner_sessionmaker() as db:
        started = await db.get(RuntimeTask, uuid.uuid5(accepted.input_id, "session-v2-runtime-run"))
        assert started is not None and started.prompt == CONTENT
        assert (await db.get(SessionTurnInput, accepted.input_id)).target_run_id == started.id
        assert (await db.get(SessionInputAdmission, admitted.admission_id)).dispatch_state == "dispatched"
        # Exactly one turn carries the member's text ...
        assert await db.scalar(
            select(func.count()).select_from(RuntimeTask).where(
                RuntimeTask.tenant_id == tenant_id, RuntimeTask.prompt == CONTENT
            )
        ) == 1
        # ... it reaches the model once: as that turn's own input (not also as
        # history of the same turn), and as prior context for the next turn.
        own = await load_session_semantic_history(
            db, tenant_id=tenant_id, agent_id=agent_id, session_id=session_id, current_run_id=started.id
        )
        later = await load_session_semantic_history(
            db, tenant_id=tenant_id, agent_id=agent_id, session_id=session_id, current_run_id=uuid.uuid4()
        )
        assert CONTENT not in [m.content for m in own.messages]
        assert [m.content for m in later.messages].count(CONTENT) == 1


@pytest.mark.parametrize("reason_code", ["active_turn_conflict_after_admission", "terminal_boundary_dead_letter"])
async def test_rejected_input_never_reaches_a_later_model_context(owner_sessionmaker, reason_code) -> None:
    from app.models.session_v2 import SessionTurnInput
    from app.services.runtime_task_worker import recover_session_input_dispatches_once
    from app.services.session_human_input import reject_admitted_human_input
    from app.services.session_semantic_history import load_session_semantic_history

    delivered_text = "An earlier input that was delivered"
    tenant_id, user_id, agent_id, session_id, delivered, _ = await _admitted_start_turn(
        owner_sessionmaker, content=delivered_text
    )
    # Control: a real input that started its own turn is ordinary prior context.
    assert (await recover_session_input_dispatches_once(
        worker_id="rejected-history-dispatch", tenant_id=tenant_id, session_factory=owner_sessionmaker
    ))["dispatched"] == 1
    rejected, _ = await _admit_start_turn(
        owner_sessionmaker, (tenant_id, user_id, agent_id, session_id), content=CONTENT
    )
    async with owner_sessionmaker() as db:
        authority = await _authority(db, user_id=user_id, agent_id=agent_id, session_id=session_id)
        await reject_admitted_human_input(db, authority=authority, input_id=rejected.input_id, reason_code=reason_code)
        await db.commit()

    async with owner_sessionmaker() as db:
        assert (await db.get(SessionTurnInput, rejected.input_id)).status == "rejected"
        assert (await db.get(SessionTurnInput, delivered.input_id)).target_run_id is not None
        for run_id in (uuid.uuid4(), None):
            history = await load_session_semantic_history(
                db, tenant_id=tenant_id, agent_id=agent_id, session_id=session_id, current_run_id=run_id
            )
            # The rejected text was never delivered, so no later turn may read it.
            assert [m.content for m in history.messages] == [delivered_text]


async def _sweep(owner_sessionmaker, tenant_id):
    from app.services.runtime_task_worker import recover_session_input_dispatches_once

    return await recover_session_input_dispatches_once(
        worker_id="start-race-dispatch", tenant_id=tenant_id, session_factory=owner_sessionmaker
    )


async def _add_active_run(owner_sessionmaker, *, tenant_id, user_id, agent_id, session_id) -> uuid.UUID:
    from app.models.runtime_task import RuntimeTask

    run_id = uuid.uuid4()
    async with owner_sessionmaker() as db:
        db.add(
            RuntimeTask(
                id=run_id,
                task_type="web_chat_turn",
                status="running",
                parent_agent_id=agent_id,
                child_agent_id=agent_id,
                tenant_id=tenant_id,
                parent_session_id=str(session_id),
                child_session_id=str(session_id),
                root_user_id=user_id,
                root_session_id=str(session_id),
                root_runtime_task_id=run_id,
                prompt="the run that is already active",
                metadata_json={"turn_id": f"turn-{run_id.hex}"},
            )
        )
        await db.commit()
    return run_id


async def _waiting_then_cancelled_start_turn(owner_sessionmaker):
    """A start_turn input waits behind an active run, then the member cancels it."""

    from app.services.session_human_input import cancel_unbound_human_input

    tenant_id, user_id, agent_id, session_id, accepted, admitted = await _admitted_start_turn(owner_sessionmaker)
    active_run_id = await _add_active_run(
        owner_sessionmaker, tenant_id=tenant_id, user_id=user_id, agent_id=agent_id, session_id=session_id
    )
    assert await _sweep(owner_sessionmaker, tenant_id) == {"claimed": 1, "dispatched": 0, "deferred": 1, "retried": 0}
    async with owner_sessionmaker() as db:
        authority = await _authority(db, user_id=user_id, agent_id=agent_id, session_id=session_id)
        await cancel_unbound_human_input(db, authority=authority, input_id=accepted.input_id, expected_revision=1)
        await db.commit()
    return tenant_id, user_id, agent_id, session_id, accepted, admitted, active_run_id


async def test_cancelled_waiting_input_is_never_read_by_a_later_turn(owner_sessionmaker) -> None:
    """A member-cancelled input was never bound to a model round, so it is not prior context.

    Code check: ``cancel_unbound_human_input`` refuses a bound input.  The other
    writer of ``status=cancelled`` is a hook-prevented prompt, which is different:
    it stays prior context (see the test below).
    """

    from app.models.session_v2 import SessionInputAdmission, SessionTurnInput
    from app.services.session_semantic_history import load_session_semantic_history

    tenant_id, _user, agent_id, session_id, accepted, admitted, active_run_id = (
        await _waiting_then_cancelled_start_turn(owner_sessionmaker)
    )
    async with owner_sessionmaker() as db:
        assert (await db.get(SessionTurnInput, accepted.input_id)).status == "cancelled"
        # The field that tells a member cancel from a hook-prevented prompt.
        assert (await db.get(SessionInputAdmission, admitted.admission_id)).carry_forward == "none"
        for run_id in (active_run_id, uuid.uuid4(), None):
            history = await load_session_semantic_history(
                db, tenant_id=tenant_id, agent_id=agent_id, session_id=session_id, current_run_id=run_id
            )
            assert CONTENT not in [m.content for m in history.messages]


async def test_cancelled_waiting_input_dispatch_settles_and_starts_no_turn(owner_sessionmaker) -> None:
    from app.models.runtime_task import RuntimeTask

    tenant_id, _user, agent_id, session_id, accepted, _admitted, active_run_id = (
        await _waiting_then_cancelled_start_turn(owner_sessionmaker)
    )
    async with owner_sessionmaker() as db:
        active = await db.get(RuntimeTask, active_run_id)
        active.status = "completed"
        active.completed_at = datetime.now(timezone.utc)
        await _mark_web_terminal_boundary_delivered(db, task=active, agent_id=agent_id, session_id=session_id)
        await db.commit()

    # The cancelled input is not claimed again, and nothing starts for it.
    assert await _sweep(owner_sessionmaker, tenant_id) == {"claimed": 0, "dispatched": 0, "deferred": 0, "retried": 0}
    assert await _sweep(owner_sessionmaker, tenant_id) == {"claimed": 0, "dispatched": 0, "deferred": 0, "retried": 0}
    async with owner_sessionmaker() as db:
        assert await db.get(RuntimeTask, uuid.uuid5(accepted.input_id, "session-v2-runtime-run")) is None
        assert await db.scalar(
            select(func.count()).select_from(RuntimeTask).where(RuntimeTask.tenant_id == tenant_id, RuntimeTask.prompt == CONTENT)
        ) == 0


async def test_hook_prevented_prompt_stays_prior_context_for_a_later_turn(owner_sessionmaker) -> None:
    """A prevented prompt is ``cancelled`` too, but the contract keeps it in context.

    session-v2-cc-codex-alignment-contract-2026-07-14.md (preventContinuation):
    the input is ``cancelled`` with the admission's ``carry_forward=next_admitted_turn``
    so the prompt stays in context for the next legal Round.  The carry-forward
    only carries the hook's additional contexts, so the raw text lives on the
    ``human_input.accepted`` checkpoint, which semantic history must keep reading.
    """

    from app.models.session_v2 import SessionInputAdmission, SessionTurnInput
    from app.runtime.hooks import HookResult
    from app.services.session_semantic_history import load_session_semantic_history

    async def prevent(**_kwargs):
        return HookResult(prevent_continuation=True, stop_reason="keep for later")

    tenant_id, user_id, agent_id, session_id, _ = await _seed_session(owner_sessionmaker)
    accepted, admitted = await _admit_start_turn(
        owner_sessionmaker, (tenant_id, user_id, agent_id, session_id), content=CONTENT, hook_executor=prevent
    )
    async with owner_sessionmaker() as db:
        assert (await db.get(SessionTurnInput, accepted.input_id)).status == "cancelled"
        admission = await db.get(SessionInputAdmission, admitted.admission_id)
        assert admission.state == "cancelled" and admission.carry_forward == "next_admitted_turn"
        for run_id in (uuid.uuid4(), None):
            history = await load_session_semantic_history(
                db, tenant_id=tenant_id, agent_id=agent_id, session_id=session_id, current_run_id=run_id
            )
            assert [m.content for m in history.messages] == [CONTENT]


async def _assert_deferred_not_started(owner_sessionmaker, *, tenant_id, accepted, admitted, outcome) -> None:
    from app.models.runtime_task import RuntimeTask
    from app.models.session_v2 import SessionInputAdmission, SessionTurnInput

    async with owner_sessionmaker() as db:
        row = await db.get(SessionTurnInput, accepted.input_id)
        receipt = dict((await db.get(SessionInputAdmission, admitted.admission_id)).dispatch_receipt_json or {})
        assert row.status == "accepted"
        assert receipt.get("kind") == "deferred" and receipt.get("code") == "active_turn_busy_after_admission"
        assert await db.get(RuntimeTask, uuid.uuid5(accepted.input_id, "session-v2-runtime-run")) is None
    assert outcome == {"claimed": 1, "dispatched": 0, "deferred": 1, "retried": 0}


async def test_start_race_lost_at_the_unique_index_is_deferred_too(owner_sessionmaker, monkeypatch) -> None:
    """The check-then-insert race: no active run is seen, then the insert loses to the unique index.

    The violation is raised by the autoflush of an earlier query in
    ``start_web_chat_run``, so dispatch sees the raw ``IntegrityError`` (not the
    409).  Before the fix that fell to the generic retry and the POST carried no
    deferred receipt; it must take the same deferred receipt as "already active".
    """

    from app.services import web_chat_runtime

    tenant_id, user_id, agent_id, session_id, accepted, admitted = await _admitted_start_turn(owner_sessionmaker)
    await _add_active_run(
        owner_sessionmaker, tenant_id=tenant_id, user_id=user_id, agent_id=agent_id, session_id=session_id
    )
    real_find_active_run = web_chat_runtime._find_active_run
    calls = {"count": 0}

    async def blind_once(*args, **kwargs):
        calls["count"] += 1
        return None if calls["count"] == 1 else await real_find_active_run(*args, **kwargs)

    monkeypatch.setattr(web_chat_runtime, "_find_active_run", blind_once)
    outcome = await _sweep(owner_sessionmaker, tenant_id)
    assert calls["count"] >= 1
    await _assert_deferred_not_started(
        owner_sessionmaker, tenant_id=tenant_id, accepted=accepted, admitted=admitted, outcome=outcome
    )


async def test_became_active_before_staged_is_deferred_like_already_active(owner_sessionmaker, monkeypatch) -> None:
    """``start_web_chat_run``'s second 409 detail takes the same deferred receipt.

    That detail is raised when the unique violation is caught by the guarded
    flush; with the default autoflush the violation usually surfaces earlier
    (see the test above), so this pins the mapping directly.
    """

    from fastapi import HTTPException

    from app.services import session_input_dispatch

    tenant_id, _user, _agent, _session, accepted, admitted = await _admitted_start_turn(owner_sessionmaker)

    async def lost_the_race(*_args, **_kwargs):
        raise HTTPException(status_code=409, detail="A web chat run became active before this turn was staged")

    monkeypatch.setattr(session_input_dispatch, "_start_input_runtime", lost_the_race)
    outcome = await _sweep(owner_sessionmaker, tenant_id)
    await _assert_deferred_not_started(
        owner_sessionmaker, tenant_id=tenant_id, accepted=accepted, admitted=admitted, outcome=outcome
    )
