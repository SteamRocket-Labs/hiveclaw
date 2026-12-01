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


async def _admit_start_turn(owner_sessionmaker, ids, *, content: str):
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
            hook_executor=_allow,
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
