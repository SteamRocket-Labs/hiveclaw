"""Durable post-Hook dispatcher for every admitted Session V2 HumanInput.

Admission proves the Hook decision.  This worker-owned lane is the only owner
that turns an admitted intent into a mailbox item, RuntimeTask, replacement
saga, or side-thread branch.  All effects use IDs derived from ``input_id`` so
an ACK-loss retry observes the original effect instead of creating another.
"""

from __future__ import annotations

import json
import uuid
from dataclasses import asdict, dataclass
from datetime import datetime, timedelta, timezone
from typing import TYPE_CHECKING, Any

from fastapi import HTTPException
from sqlalchemy import String, case, cast, func, or_, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.agent import Agent
from app.models.agent_session_goal import AgentSessionGoal
from app.models.chat_session import ChatSession
from app.models.runtime_task import TERMINAL_BOUNDARY_TERMINAL_STATUSES, RuntimeTask
from app.models.runtime_terminal_boundary_outbox import RuntimeTerminalBoundaryOutbox
from app.models.session_v2 import SessionCommand, SessionInputAdmission, SessionTurnInput
from app.services.chat_transcript import lock_transcript_session
from app.services.runtime_terminal_settlement import TERMINAL_SETTLEMENT_STATUSES
from app.services.session_human_input import SESSION_TARGETABLE_RUN_STATUSES
from app.services.session_v2_persistence import (
    A2A_DELEGATION_PEER_AUTHORITY_SOURCE,
    RUNTIME_RESULT_INTEGRATION_AUTHORITY_SOURCE,
    AuthenticatedSessionAuthority,
    SessionEventDraft,
    append_session_events,
    resolve_session_command_authority,
)
from app.services.web_chat_runtime import EXECUTABLE_CHAT_TASK_TYPES

if TYPE_CHECKING:
    from app.services.credential_boundary_loader import IngressSecretInventory

_DISPATCH_LEASE_DURATION = timedelta(seconds=5)

@dataclass(frozen=True, slots=True)
class InputDispatchOutcome:
    admission_id: uuid.UUID
    input_id: uuid.UUID
    state: str
    receipt: dict[str, Any]
    deferred: bool = False


def _runtime_content(row: SessionTurnInput) -> str:
    parts = list(row.content_parts_json or [])
    if len(parts) == 1 and isinstance(parts[0], dict):
        value = parts[0].get("text") or parts[0].get("content")
        if isinstance(value, str) and value.strip():
            return value
    return json.dumps(parts, ensure_ascii=False, sort_keys=True, separators=(",", ":"))


def _runtime_display_content(parts: list[dict[str, Any]]) -> str:
    """The member's own words for this input, never the runtime JSON encoding."""

    for part in parts:
        if not isinstance(part, dict) or part.get("type") not in (None, "text"):
            continue
        display = part.get("display_content")
        if isinstance(display, str) and display.strip():
            return display
    # A plain single-part message has no separate display text: the text IS
    # the member's message. A multi-part input without a display_content must
    # not leak its internal prompt into a title, so it yields nothing and the
    # caller falls back to the file name.
    if len(parts) == 1 and isinstance(parts[0], dict):
        text = parts[0].get("text") or parts[0].get("content")
        if isinstance(text, str) and text.strip():
            return text
    return ""


def _json_receipt(value: Any) -> Any:
    """Normalize typed dataclass/UUID receipts before storing them in JSONB."""

    return json.loads(json.dumps(value, ensure_ascii=False, default=str))


_TOOL_EFFECT_RECONCILIATION_CODE = "tool_effect_reconciliation_required"
_TOOL_EFFECT_DISPATCH_RECOVERY_OWNER = "platform_admin:tool_effect_reconciliation"
_TERMINAL_BOUNDARY_ACK_PENDING_CODE = "terminal_boundary_ack_pending"
_ACTIVE_TURN_BUSY_CODE = "active_turn_busy_after_admission"
# start_web_chat_run refuses with 409 when another run owns the session.
_ACTIVE_TURN_CONFLICT_DETAILS = frozenset(
    {
        "A web chat run is already active for this branch",
        "A web chat run became active before this turn was staged",
    }
)
_EXECUTION_DENIED_CODE = "agent_execute_denied"
_DISPATCH_EXECUTION_EXEMPT_SOURCES = frozenset(
    {
        "external_principal_session",
        A2A_DELEGATION_PEER_AUTHORITY_SOURCE,
        RUNTIME_RESULT_INTEGRATION_AUTHORITY_SOURCE,
    }
)


async def _terminal_boundary_dispatch_hold(
    db: AsyncSession,
    *,
    admission: SessionInputAdmission,
    row: SessionTurnInput,
    command: SessionCommand,
    authority: AuthenticatedSessionAuthority,
    agent: Agent,
    session: ChatSession,
) -> dict[str, Any] | None:
    missing = await db.scalar(
        select(RuntimeTask)
        .where(
            RuntimeTask.tenant_id == admission.tenant_id,
            RuntimeTask.parent_agent_id == agent.id,
            RuntimeTask.parent_session_id == str(session.id),
            RuntimeTask.task_type.in_(EXECUTABLE_CHAT_TASK_TYPES),
            RuntimeTask.status.in_(TERMINAL_BOUNDARY_TERMINAL_STATUSES),
            RuntimeTask.terminal_boundary_generation.is_not(None),
            RuntimeTask.terminal_boundary_enqueued_at.is_(None),
        )
        .order_by(RuntimeTask.completed_at, RuntimeTask.created_at, RuntimeTask.id)
        .limit(1)
    )
    if missing is not None:
        return {
            "kind": "deferred",
            "status": "waiting_for_terminal_boundary_reconciliation",
            "code": _TERMINAL_BOUNDARY_ACK_PENDING_CODE,
            "retryable": True,
            "input_id": str(row.id),
            "session_id": str(session.id),
            "blocking_runtime_task_id": str(missing.id),
            "terminal_boundary_status": "missing",
        }
    boundary = await db.scalar(
        select(RuntimeTerminalBoundaryOutbox)
        .where(
            RuntimeTerminalBoundaryOutbox.tenant_id == admission.tenant_id,
            RuntimeTerminalBoundaryOutbox.agent_id == agent.id,
            RuntimeTerminalBoundaryOutbox.session_id == str(session.id),
            # The status constraint defines these as every undelivered state.
            # Positive keys use the existing tenant/status index.
            RuntimeTerminalBoundaryOutbox.status.in_(("pending", "processing", "dead_letter")),
        )
        .order_by(RuntimeTerminalBoundaryOutbox.created_at, RuntimeTerminalBoundaryOutbox.id)
        .limit(1)
    )
    if boundary is None:
        return None
    if boundary.status == "dead_letter":
        from app.services.session_human_input import _reject_admitted_input

        rejected = await _reject_admitted_input(db, authority=authority, row=row, command=command,
            reason_code="terminal_boundary_dead_letter")
        return _json_receipt({"kind": "rejected", **asdict(rejected), "retryable": False,
            "message": "上一轮任务没有正常结束，这段对话暂时无法继续。请新建对话后再试。"})
    from app.models.chat_transcript_event import ChatTranscriptEvent
    from app.services.runtime_control_bus import _T0_TOO_LARGE_ERROR_PREFIX

    unavailable = await db.scalar(select(ChatTranscriptEvent.id).where(
        ChatTranscriptEvent.tenant_id == admission.tenant_id,
        ChatTranscriptEvent.session_id == session.id,
        ChatTranscriptEvent.projection_error.startswith(_T0_TOO_LARGE_ERROR_PREFIX),
    ).limit(1))
    if unavailable is not None:
        from app.services.session_human_input import _reject_admitted_input

        rejected = await _reject_admitted_input(db, authority=authority, row=row, command=command,
            reason_code="session_recall_evidence_unavailable")
        return _json_receipt({"kind": "rejected", **asdict(rejected), "retryable": False,
            "message": "这段对话的内容不完整，请新建对话后重试。"})
    return {
        "kind": "deferred",
        "status": "waiting_for_terminal_boundary_ack",
        "code": _TERMINAL_BOUNDARY_ACK_PENDING_CODE,
        "retryable": True,
        "input_id": str(row.id),
        "session_id": str(session.id),
        "terminal_boundary_id": str(boundary.id),
        "blocking_runtime_task_id": str(boundary.runtime_task_id),
        "terminal_boundary_status": boundary.status,
    }


def _tool_effect_reconciliation_detail(exc: HTTPException) -> dict[str, Any] | None:
    detail = exc.detail
    if (
        exc.status_code != 409
        or not isinstance(detail, dict)
        or str(detail.get("code") or "") not in {_TOOL_EFFECT_RECONCILIATION_CODE, "remote_a2a_reconciliation_required"}
        or detail.get("retryable") is not False
    ):
        return None
    return dict(detail)


async def _hold_input_dispatch_for_tool_effect(
    db: AsyncSession,
    *,
    admission: SessionInputAdmission,
    row: SessionTurnInput,
    command: SessionCommand,
    authority: AuthenticatedSessionAuthority,
    detail: dict[str, Any],
) -> dict[str, Any]:
    """Terminally hold an admitted input instead of retrying a prior effect.

    The input itself never reached a new RuntimeTask. Its accepted bytes stay
    durable, while the admission becomes an explicit no-replay recovery item.
    """

    reason_code = str(detail["code"])
    settlement_ref = f"session-input:{row.id}:tool-effect-reconciliation"
    receipt = {
        "kind": "needs_reconciliation",
        "code": reason_code,
        "input_id": str(row.id),
        "session_id": str(authority.session_id),
        "retryable": False,
        "replay_allowed": False,
        "settlement_ref": settlement_ref,
    }
    if detail.get("recovery_actions"):
        receipt["recovery_actions"] = list(detail["recovery_actions"])
    admission.state = "needs_reconciliation"
    admission.dispatch_state = "needs_reconciliation"
    admission.dispatch_receipt_json = receipt
    admission.dispatch_last_error = None
    admission.recovery_owner = _TOOL_EFFECT_DISPATCH_RECOVERY_OWNER
    admission.lease_owner = None
    admission.lease_expires_at = None
    admission.version = int(admission.version) + 1
    row.status = "needs_reconciliation"
    row.settlement_ref = settlement_ref
    row.recovery_owner = _TOOL_EFFECT_DISPATCH_RECOVERY_OWNER
    row.version = int(row.version) + 1
    command.status = "needs_reconciliation"
    command.receipt_ref = settlement_ref
    await append_session_events(
        db,
        tenant_id=authority.tenant_id,
        agent_id=authority.agent_id,
        session_id=authority.session_id,
        drafts=[
            SessionEventDraft(
                event_id=uuid.uuid5(admission.id, "tool-effect-dispatch-reconciliation"),
                item_id=admission.id,
                item_kind="input_admission",
                lifecycle="needs_reconciliation",
                scope={
                    "level": "session",
                    "session_id": str(authority.session_id),
                    "thread_id": str(authority.session_id),
                },
                actor={"type": "runtime"},
                payload={
                    "admission_id": str(admission.id),
                    "input_id": str(row.id),
                    "reason_code": reason_code,
                    "recovery_owner": _TOOL_EFFECT_DISPATCH_RECOVERY_OWNER,
                    "state_version": admission.version,
                    "retryable": False,
                    "replay_allowed": False,
                    "blocked_session_id": str(detail.get("session_id") or authority.session_id),
                },
                command_id=command.id,
                input_id=row.id,
            ),
            SessionEventDraft(
                event_id=uuid.uuid5(row.id, "tool-effect-dispatch-reconciliation"),
                item_id=row.id,
                item_kind="human_input",
                lifecycle="needs_reconciliation",
                scope={
                    "level": "session",
                    "session_id": str(authority.session_id),
                    "thread_id": str(authority.session_id),
                },
                actor={"type": "runtime"},
                payload={
                    "input_id": str(row.id),
                    "intent": row.intent,
                    "reason_code": reason_code,
                    "recovery_owner": _TOOL_EFFECT_DISPATCH_RECOVERY_OWNER,
                    "settlement_ref": settlement_ref,
                    "retryable": False,
                    "replay_allowed": False,
                },
                command_id=command.id,
                input_id=row.id,
            ),
        ],
    )
    return receipt


async def _dispatch_context(
    db: AsyncSession,
    *,
    admission_id: uuid.UUID,
) -> tuple[
    SessionInputAdmission,
    SessionTurnInput,
    SessionCommand,
    AuthenticatedSessionAuthority,
    Agent,
    Any,
    ChatSession,
]:
    admission = await db.get(SessionInputAdmission, admission_id)
    if admission is None:
        raise RuntimeError("input_dispatch_admission_missing")
    rows = (await db.execute(
        select(SessionTurnInput, SessionCommand, ChatSession)
        .select_from(SessionTurnInput)
        .join(SessionCommand, SessionCommand.id == admission.command_id)
        .join(ChatSession, ChatSession.id == admission.session_id)
        .where(SessionTurnInput.id == admission.input_id)
    )).one_or_none()
    if rows is None:
        raise RuntimeError("input_dispatch_authority_chain_broken")
    row, command, session = rows
    if (
        row.command_id != command.id
        or row.revision != admission.input_revision
        or admission.state != "admitted"
        or command.principal_id is None
    ):
        raise RuntimeError("input_dispatch_authority_chain_broken")
    if session.tenant_id != admission.tenant_id:
        raise RuntimeError("input_dispatch_authority_mismatch")
    context = await resolve_session_command_authority(
        db,
        command=command,
        session=session,
        action="mutate_session_input",
    )
    return admission, row, command, context.authority, context.agent, context.actor, session


def _runtime_metadata(command: SessionCommand) -> dict[str, Any]:
    return dict((command.target_json or {}).get("runtime_metadata") or {})


def input_runtime_run_id(input_id: uuid.UUID, *, successor: bool) -> uuid.UUID:
    return uuid.uuid5(input_id, "session-v2-successor-run" if successor else "session-v2-runtime-run")


async def _start_input_runtime(
    db: AsyncSession,
    *,
    row: SessionTurnInput,
    command: SessionCommand,
    agent: Agent,
    user: Any,
    session: ChatSession,
    successor: bool,
    ingress_inventory: IngressSecretInventory | None = None,
) -> dict[str, Any]:
    from app.services.web_chat_runtime import start_web_chat_run

    run_id = input_runtime_run_id(row.id, successor=successor)
    turn_id = row.target_turn_id or f"turn-{uuid.uuid5(row.id, 'session-v2-turn').hex}"
    metadata = _runtime_metadata(command)
    if session.audience_kind == "group":
        from app.services.shared_group_authority import shared_group_command_channel

        metadata["channel"] = shared_group_command_channel(command, session=session)
    runtime_task_type = str(metadata.pop("runtime_task_type", "web_chat_turn") or "web_chat_turn")
    budget_interactive = bool(metadata.pop("budget_interactive", True))
    plan_mode_requested = bool(metadata.pop("plan_mode_requested", False))
    rolled_over = (
        successor
        and row.intent in {"steer_current_turn", "answer_request"}
        and row.status == "rolled_over"
        and row.rolled_over_to_turn_id == turn_id
    )
    input_metadata = (
        {"session_v2_rolled_over_input_id": str(row.id)} if rolled_over else {"session_v2_input_id": str(row.id)}
    )
    from app.services.trigger_input_authority import load_trigger_input_origin

    metadata.pop("trigger_origin", None)
    metadata.pop("native_trigger_answer", None)
    origin = await load_trigger_input_origin(
        db,
        tenant_id=agent.tenant_id,
        agent_id=agent.id,
        session=session,
        metadata={**metadata, "session_v2_input_id": str(row.id), "session_v2_command_id": str(command.id)},
    )
    if origin is None and row.intent == "answer_request":
        from app.services.native_trigger_answers import load_native_trigger_answer

        inherited = await load_native_trigger_answer(db, agent=agent, session=session, row=row, command=command)
        if inherited is not None:
            origin, metadata["native_trigger_answer"] = inherited
    if origin is not None:
        metadata.update(
            trigger_origin=origin,
            budget_run_id=origin["budget_run_id"],
            root_runtime_task_id=origin["root_runtime_task_id"],
        )
        budget_interactive = False
    content = _runtime_content(row)
    display_content = _runtime_display_content(list(row.content_parts_json or []))
    if row.intent == "answer_request":
        from app.services.session_user_question import answer_projection

        projected = await answer_projection(db, row)
        if projected is not None and projected != content:
            input_metadata.update(
                elicitation_original_prompt=content,
                elicitation_effective_prompt=projected,
                latest_user_prompt_overrides_history=True,
            )
            content = projected
        input_metadata["session_v2_question_item_id"] = str(row.request_item_id)
    if runtime_task_type == "web_chat_turn" and not metadata.get("goal_id"):
        active_goal_id = await db.scalar(
            select(AgentSessionGoal.id).where(
                AgentSessionGoal.tenant_id == agent.tenant_id,
                AgentSessionGoal.agent_id == agent.id,
                AgentSessionGoal.chat_session_id == session.id,
                AgentSessionGoal.status == "active",
            )
        )
        if active_goal_id is not None:
            metadata["goal_id"] = str(active_goal_id)
    payload = await start_web_chat_run(
        db=db,
        agent=agent,
        user=user,
        session=session,
        content=content,
        display_content=display_content,
        plan_mode_requested=plan_mode_requested,
        append_user_message=False,
        run_id=run_id,
        runtime_task_type=runtime_task_type,
        source_channel=None,  # Already redacted at ingress; apply only the exact-secret boundary.
        ingress_inventory=ingress_inventory,
        budget_interactive=budget_interactive,
        parts=list(row.content_parts_json or []),
        extra_metadata={
            **metadata,
            "turn_id": turn_id,
            "intent_id": str(row.id),
            **input_metadata,
            "session_v2_command_id": str(command.id),
            "session_v2_successor": successor,
        },
    )
    if str(metadata.get("source") or "") == "session_goal":
        try:
            goal_id = uuid.UUID(str(metadata["goal_id"]))
        except (KeyError, TypeError, ValueError) as exc:
            raise RuntimeError("session_goal_runtime_binding_invalid") from exc
        goal = await db.scalar(
            select(AgentSessionGoal)
            .where(
                AgentSessionGoal.id == goal_id,
                AgentSessionGoal.tenant_id == agent.tenant_id,
                AgentSessionGoal.agent_id == agent.id,
                AgentSessionGoal.chat_session_id == session.id,
            )
            .with_for_update()
        )
        if goal is None:
            raise RuntimeError("session_goal_runtime_binding_missing")
        goal_metadata = dict(goal.metadata_json or {})
        bound_run_id = str(goal_metadata.get("last_goal_run_id") or "").strip()
        if bound_run_id and uuid.UUID(bound_run_id) != run_id:
            raise RuntimeError("session_goal_runtime_binding_conflict")
        goal_metadata["last_goal_run_id"] = str(run_id)
        goal_metadata["last_goal_run_status"] = str(payload.get("status") or "pending")
        goal.metadata_json = goal_metadata
    return {"kind": "runtime", "run_id": str(run_id), "turn_id": turn_id, "run": dict(payload)}


async def _start_fifo_successor_if_ready(
    db: AsyncSession,
    *,
    admission: SessionInputAdmission,
    row: SessionTurnInput,
    command: SessionCommand,
    authority: AuthenticatedSessionAuthority,
    agent: Agent,
    user: Any,
    session: ChatSession,
) -> dict[str, Any] | None:
    await lock_transcript_session(db, session_id=session.id)
    terminal_boundary_hold = await _terminal_boundary_dispatch_hold(
        db,
        admission=admission,
        row=row,
        command=command,
        authority=authority,
        agent=agent,
        session=session,
    )
    if terminal_boundary_hold is not None:
        return terminal_boundary_hold
    # Only an EXECUTABLE CHAT run in an active-like status occupies the
    # session: the ``uq_runtime_tasks_active_web_chat_session`` partial unique
    # index and ``web_chat_runtime._find_active_run`` both predicate on the
    # same executable-chat task types (``EXECUTABLE_CHAT_TASK_TYPES``) and
    # the same active-like statuses.  A suspended (awaiting permission) or
    # resumable chat run is the same active-like turn and later becomes
    # running again, so starting a FIFO successor beside it would be rejected
    # by web-chat ingress with a 409 and retry-churn this admission on every
    # sweep.  An unrelated non-chat RuntimeTask (workflow, business_task,
    # subagent, trigger, ...) may legally share the tenant/agent/session
    # binding in any status WITHOUT occupying the web-chat session — ingress
    # does not 409 on it — so the guard must not defer behind it either.
    active = await db.scalar(
        select(RuntimeTask.id).where(
            RuntimeTask.tenant_id == admission.tenant_id,
            RuntimeTask.parent_agent_id == agent.id,
            RuntimeTask.parent_session_id == str(session.id),
            RuntimeTask.task_type.in_(EXECUTABLE_CHAT_TASK_TYPES),
            RuntimeTask.status.in_(SESSION_TARGETABLE_RUN_STATUSES),
        )
    )
    if active is not None:
        return None
    first = await db.scalar(
        select(SessionTurnInput)
        .join(
            SessionInputAdmission,
            (SessionInputAdmission.input_id == SessionTurnInput.id)
            & (SessionInputAdmission.input_revision == SessionTurnInput.revision),
        )
        .where(
            SessionTurnInput.tenant_id == admission.tenant_id,
            SessionTurnInput.session_id == session.id,
            SessionTurnInput.target_run_id.is_(None),
            or_(
                (SessionTurnInput.intent == "queue_next_turn") & (SessionTurnInput.status == "queued"),
                (SessionTurnInput.intent.in_(("steer_current_turn", "answer_request")))
                & (SessionTurnInput.status == "rolled_over")
                & SessionTurnInput.rolled_over_to_turn_id.is_not(None),
            ),
            SessionInputAdmission.state == "admitted",
            SessionInputAdmission.dispatch_state.in_(("pending", "dispatching")),
        )
        .order_by(SessionTurnInput.queue_ordinal, SessionTurnInput.id)
        .with_for_update(skip_locked=True)
    )
    if first is None or first.id != row.id:
        return None
    return await _start_input_runtime(
        db,
        row=row,
        command=command,
        agent=agent,
        user=user,
        session=session,
        successor=True,
    )


async def _execution_denial_receipt(
    db: AsyncSession,
    *,
    authority: AuthenticatedSessionAuthority,
    agent: Agent,
    actor: Any,
    row: SessionTurnInput,
) -> dict[str, Any] | None:
    """Refuse a durable effect when ordinary user execution authority is gone.

    The session-owner mutation lane still accepts a read-only agent grant.
    External installations and server-derived delegation lanes keep their
    existing contracts. The admitted input, its intent, and its bytes stay.
    """

    if authority.principal_type != "user" or authority.authority_source in _DISPATCH_EXECUTION_EXEMPT_SOURCES:
        return None
    from app.core.permissions import check_agent_access, reject_non_executing_agent_access

    try:
        access_level = authority.agent_access_level
        if access_level is None:
            _loaded, access_level = await check_agent_access(db, actor, agent.id)
        reject_non_executing_agent_access(access_level)
    except HTTPException as exc:
        detail = exc.detail if isinstance(exc.detail, dict) else {}
        message = detail.get("message") if isinstance(detail, dict) else None
        if not message:
            message = exc.detail if isinstance(exc.detail, str) else "execution denied"
        return {
            "kind": "execution_denied",
            "code": _EXECUTION_DENIED_CODE,
            "status": "not_executed",
            "retryable": False,
            "replay_allowed": False,
            "input_id": str(row.id),
            "session_id": str(authority.session_id),
            "message": str(message),
        }
    return None


async def _dispatch_one(
    db: AsyncSession,
    *,
    admission_id: uuid.UUID,
    ingress_inventory: IngressSecretInventory | None = None,
) -> tuple[dict[str, Any], bool]:
    admission, row, command, authority, agent, user, session = await _dispatch_context(
        db,
        admission_id=admission_id,
    )
    denial = await _execution_denial_receipt(
        db,
        authority=authority,
        agent=agent,
        actor=user,
        row=row,
    )
    if denial is not None:
        return denial, True
    if row.intent == "start_turn":
        await lock_transcript_session(db, session_id=session.id)
        terminal_boundary_hold = await _terminal_boundary_dispatch_hold(
            db,
            admission=admission,
            row=row,
            command=command,
            authority=authority,
            agent=agent,
            session=session,
        )
        if terminal_boundary_hold is not None:
            return terminal_boundary_hold, terminal_boundary_hold.get("kind") == "deferred"
        # A run became active after intent resolution saw none (the member
        # sent while the assistant was busy; run 59).  The input is valid and
        # admitted: wait for that run and start this input's own turn on a
        # later sweep, as the FIFO successor lane does.  The run id is derived
        # from the input id, so the start stays exactly-once.  Built before the
        # start: a rollback inside it expires ``row`` and ``session``.
        active_turn_busy = {
            "kind": "deferred",
            "status": "waiting_for_active_turn",
            "code": _ACTIVE_TURN_BUSY_CODE,
            "retryable": True,
            "input_id": str(row.id),
            "session_id": str(session.id),
        }
        # A message that asked for plan mode keeps waiting for its own turn: a running turn
        # that is not in plan mode would silently drop the request.
        joinable = (command.target_json or {}).get("requested_kind") == "auto"
        joinable = joinable and not _runtime_metadata(command).get("plan_mode_requested")
        try:
            return (
                await _start_input_runtime(
                    db,
                    row=row,
                    command=command,
                    agent=agent,
                    user=user,
                    session=session,
                    successor=False,
                    ingress_inventory=ingress_inventory,
                ),
                False,
            )
        except IntegrityError as exc:
            from app.services.web_chat_runtime import _is_active_web_chat_unique_violation

            # The same race lost at the active-turn unique index: the insert is
            # flushed by an earlier query's autoflush, so it surfaces here as the
            # raw violation rather than as the 409 below.
            if not _is_active_web_chat_unique_violation(exc):
                raise
        except HTTPException as exc:
            tool_effect_detail = _tool_effect_reconciliation_detail(exc)
            if tool_effect_detail is not None:
                return (
                    await _hold_input_dispatch_for_tool_effect(
                        db,
                        admission=admission,
                        row=row,
                        command=command,
                        authority=authority,
                        detail=tool_effect_detail,
                    ),
                    False,
                )
            if exc.status_code != 409 or exc.detail not in _ACTIVE_TURN_CONFLICT_DETAILS:
                raise
        # Another run owns the session.  Decision 2026-12-03 (E2E run 62): a
        # member's ``auto`` message is treated as if it had arrived a second
        # later, so it is asked the accept-time question again and joins that
        # run at its next round (the steer path below).  Any other answer, and
        # every explicit ``start_turn``, keeps waiting for its own turn.
        await db.rollback()
        if not joinable:
            return active_turn_busy, True
        admission, row, command, authority, agent, user, session = await _dispatch_context(
            db, admission_id=admission_id
        )
        await lock_transcript_session(db, session_id=session.id)
        from app.services.session_live_input import _resolve_live_intent

        intent, turn_id, run_id = await _resolve_live_intent(
            db,
            agent=agent,
            session=session,
            authority=authority,
            requested_kind="auto",
            expected_turn_id=None,
            expected_run_id=None,
        )
        if intent != "steer_current_turn":
            return active_turn_busy, True
        row.intent, row.target_turn_id, row.target_run_id = intent, turn_id, run_id
        row.terminal_fallback, row.queue_priority = "queue_next_turn", "next"
    if row.intent in {"steer_current_turn", "queue_next_turn", "answer_request"}:
        from app.services.session_human_input import queue_admitted_human_input

        mailbox = await queue_admitted_human_input(db, authority=authority, input_id=row.id)
        from app.services.remote_a2a_chat import wake_input

        if row.intent != "queue_next_turn" and row.target_run_id is not None:
            await wake_input(db, run_id=row.target_run_id)
        await db.commit()
        row = await db.get(SessionTurnInput, row.id)
        assert row is not None
        if row.intent == "queue_next_turn" or row.rolled_over_to_turn_id is not None:
            try:
                run = await _start_fifo_successor_if_ready(
                    db,
                    admission=admission,
                    row=row,
                    command=command,
                    authority=authority,
                    agent=agent,
                    user=user,
                    session=session,
                )
            except HTTPException as exc:
                tool_effect_detail = _tool_effect_reconciliation_detail(exc)
                if tool_effect_detail is None:
                    raise
                return (
                    await _hold_input_dispatch_for_tool_effect(
                        db,
                        admission=admission,
                        row=row,
                        command=command,
                        authority=authority,
                        detail=tool_effect_detail,
                    ),
                    False,
                )
            if run is None:
                return ({"kind": "successor", "status": "waiting_for_terminal"}, True)
            if run.get("kind") == "deferred":
                return (run, True)
            return (run, False)
        return (_json_receipt({"kind": "mailbox", **asdict(mailbox)}), False)
    if row.intent == "interrupt_and_replace":
        from app.services.runtime_task_worker import notify_runtime_task_worker
        from app.services.session_turn_replacement import request_turn_replacement

        saga = await request_turn_replacement(db, authority=authority, input_id=row.id)
        await db.commit()
        await notify_runtime_task_worker(reason="turn_replacement_requested", runtime_task_id=saga.old_run_id)
        return (_json_receipt({"kind": "replacement", **asdict(saga)}), False)
    if row.intent == "fork_side_thread":
        from app.services.session_fork_input import dispatch_fork_side_thread

        try:
            fork = await dispatch_fork_side_thread(
                db=db,
                authority=authority,
                agent=agent,
                user=user,
                source_session=session,
                input_id=row.id,
                runtime_metadata=_runtime_metadata(command),
            )
        except HTTPException as exc:
            tool_effect_detail = _tool_effect_reconciliation_detail(exc)
            if tool_effect_detail is None:
                raise
            return (
                await _hold_input_dispatch_for_tool_effect(
                    db,
                    admission=admission,
                    row=row,
                    command=command,
                    authority=authority,
                    detail=tool_effect_detail,
                ),
                False,
            )
        await db.commit()
        return (_json_receipt({"kind": "fork", **asdict(fork)}), False)
    raise ValueError(f"unsupported admitted input intent: {row.intent}")


def _begin_dispatch_claim(
    admission: SessionInputAdmission,
    *,
    worker_id: str,
    now: datetime,
    lease_seconds: float,
) -> None:
    admission.dispatch_state = "dispatching"
    admission.dispatch_attempts = int(admission.dispatch_attempts) + 1
    admission.dispatch_last_error = None
    admission.lease_owner = str(worker_id)
    admission.lease_expires_at = now + timedelta(seconds=lease_seconds)
    admission.version = int(admission.version) + 1


async def _dispatch_claimed_admissions(
    db: AsyncSession,
    claimed_ids: list[uuid.UUID],
    *,
    ingress_inventory: IngressSecretInventory | None = None,
) -> dict[str, int]:
    counts = {"claimed": len(claimed_ids), "dispatched": 0, "deferred": 0, "retried": 0}
    for admission_id in claimed_ids:
        try:
            receipt, deferred = await _dispatch_one(
                db, admission_id=admission_id, ingress_inventory=ingress_inventory
            )
            admission = await db.scalar(
                select(SessionInputAdmission).where(SessionInputAdmission.id == admission_id).with_for_update()
            )
            if admission is None:
                continue
            if admission.state == "needs_reconciliation":
                # The dispatch lane terminally consumed this admission into a
                # typed no-replay hold. It is no longer claimable; count it as
                # a handled dispatch without claiming that a RuntimeTask ran.
                counts["dispatched"] += 1
            elif deferred:
                admission.dispatch_state = "pending"
                admission.dispatch_receipt_json = receipt
                counts["deferred"] += 1
                admission.lease_owner = None
                admission.lease_expires_at = None
                admission.version = int(admission.version) + 1
            else:
                admission.dispatch_state = "dispatched"
                admission.dispatch_receipt_json = receipt
                counts["dispatched"] += 1
                admission.lease_owner = None
                admission.lease_expires_at = None
                admission.version = int(admission.version) + 1
            await db.commit()
        except Exception as exc:  # the deterministic effect may have committed before ACK
            await db.rollback()
            admission = await db.scalar(
                select(SessionInputAdmission).where(SessionInputAdmission.id == admission_id).with_for_update()
            )
            if admission is not None and admission.state == "admitted":
                admission.dispatch_state = "pending"
                admission.dispatch_last_error = f"{type(exc).__name__}: {exc}"[:2000]
                admission.lease_owner = None
                admission.lease_expires_at = None
                admission.version = int(admission.version) + 1
                await db.commit()
            counts["retried"] += 1
    return counts


def _claimed_admission_ids(
    admissions: list[SessionInputAdmission],
    *,
    worker_id: str,
    now: datetime,
    lease_seconds: float,
) -> list[uuid.UUID]:
    claimed_ids: list[uuid.UUID] = []
    for admission in admissions:
        _begin_dispatch_claim(admission, worker_id=worker_id, now=now, lease_seconds=lease_seconds)
        claimed_ids.append(admission.id)
    return claimed_ids


def _admitted_input_candidate_statement(
    *entities: Any,
    now: datetime,
    tenant_id: uuid.UUID | None,
    limit: int,
):
    receipt_boundary_id = func.replace(
        SessionInputAdmission.dispatch_receipt_json["terminal_boundary_id"].as_string(), "-", ""
    )
    # Preserve the old comparison for compact, missing and malformed receipts,
    # while leaving the outbox primary key available for an exact lookup.
    receipt_boundary_uuid = cast(
        case((receipt_boundary_id.op("~")("^[0-9a-f]{32}$"), receipt_boundary_id)),
        RuntimeTerminalBoundaryOutbox.id.type,
    )
    receipt_boundary_status = SessionInputAdmission.dispatch_receipt_json["terminal_boundary_status"].as_string()
    execution_denied_hold = (
        func.coalesce(SessionInputAdmission.dispatch_receipt_json["code"].as_string(), "") == _EXECUTION_DENIED_CODE
    )
    unchanged_terminal_boundary_hold = (
        select(RuntimeTerminalBoundaryOutbox.id)
        .where(
            SessionInputAdmission.dispatch_state == "pending",
            SessionInputAdmission.dispatch_receipt_json["code"].as_string() == _TERMINAL_BOUNDARY_ACK_PENDING_CODE,
            RuntimeTerminalBoundaryOutbox.tenant_id == SessionInputAdmission.tenant_id,
            func.replace(RuntimeTerminalBoundaryOutbox.session_id, "-", "")
            == func.replace(cast(SessionInputAdmission.session_id, String), "-", ""),
            RuntimeTerminalBoundaryOutbox.status.in_(("pending", "processing")),
            RuntimeTerminalBoundaryOutbox.status == receipt_boundary_status,
            RuntimeTerminalBoundaryOutbox.id == receipt_boundary_uuid,
        )
        .correlate(SessionInputAdmission)
        .offset(0)
        .exists()
    )
    statement = (
        select(*entities)
        .join(SessionTurnInput, SessionTurnInput.id == SessionInputAdmission.input_id)
        .where(
            SessionInputAdmission.input_revision == SessionTurnInput.revision,
            SessionInputAdmission.state == "admitted",
            or_(
                SessionInputAdmission.dispatch_state == "pending",
                (SessionInputAdmission.dispatch_state == "dispatching")
                & (SessionInputAdmission.lease_expires_at <= now),
            ),
            ~execution_denied_hold,
            ~unchanged_terminal_boundary_hold,
        )
        .order_by(SessionTurnInput.queue_ordinal, SessionInputAdmission.id)
        .limit(max(1, int(limit)))
    )
    if tenant_id is not None:
        statement = statement.where(SessionInputAdmission.tenant_id == tenant_id)
    return statement


async def discover_admitted_session_input_locators(
    db: AsyncSession,
    *,
    tenant_id: uuid.UUID | None = None,
    limit: int = 100,
) -> list[tuple[uuid.UUID, uuid.UUID]]:
    """Return only bounded tenant/admission locators for the global worker."""

    statement = _admitted_input_candidate_statement(
        SessionInputAdmission.tenant_id,
        SessionInputAdmission.id,
        now=datetime.now(timezone.utc),
        tenant_id=tenant_id,
        limit=limit,
    )
    return list((await db.execute(statement)).tuples())


async def recover_admitted_session_inputs_once(
    db: AsyncSession,
    *,
    worker_id: str,
    stale_after: timedelta = _DISPATCH_LEASE_DURATION,
    tenant_id: uuid.UUID | None = None,
    admission_ids: tuple[uuid.UUID, ...] | None = None,
    limit: int = 100,
) -> dict[str, int]:
    """Claim tenant-scoped admitted inputs with SKIP LOCKED and replay effects."""

    now = datetime.now(timezone.utc)
    statement = _admitted_input_candidate_statement(
        SessionInputAdmission,
        now=now,
        tenant_id=tenant_id,
        limit=limit,
    )
    if admission_ids is not None:
        statement = statement.where(SessionInputAdmission.id.in_(admission_ids))
    statement = statement.with_for_update(skip_locked=True)
    claimed = list((await db.execute(statement)).scalars())
    lease_seconds = max(1.0, float(stale_after.total_seconds()) or 5.0)
    claimed_ids = _claimed_admission_ids(
        claimed,
        worker_id=worker_id,
        now=now,
        lease_seconds=lease_seconds,
    )
    await db.commit()
    return await _dispatch_claimed_admissions(db, claimed_ids)


async def recover_dispatched_terminal_steers_once(
    db: AsyncSession,
    *,
    worker_id: str,
    stale_after: timedelta = timedelta(seconds=5),
    tenant_id: uuid.UUID | None = None,
    admission_ids: tuple[uuid.UUID, ...] | None = None,
    limit: int = 100,
) -> dict[str, int]:
    """Re-claim dispatched steers whose target run terminalized after mailing.

    A steer successfully dispatched into an active run is a settled mailbox
    admission, so the pending/stale-dispatching sweep never re-examines it.
    When the target run later terminalizes without binding the mailbox item,
    this lane re-claims the admission through the same canonical dispatch
    path, which rolls the steer over (``terminal_fallback=queue_next_turn``)
    and starts its deterministic FIFO successor run.  The claim predicate is
    purely mechanical: intent/status/fallback columns plus an exact
    tenant/session-scoped RuntimeTask join on exact terminal-status
    membership.  ``suspended`` (awaiting permission) and ``resumable`` are
    nonterminal: the same run becomes running again and can still bind the
    mailbox item, so a negated active-set predicate would prematurely roll
    the steer away from its live target.
    """

    now = datetime.now(timezone.utc)
    statement = _terminal_steer_candidate_statement(
        SessionInputAdmission,
        tenant_id=tenant_id,
        limit=limit,
    )
    if admission_ids is not None:
        statement = statement.where(SessionInputAdmission.id.in_(admission_ids))
    statement = statement.with_for_update(of=(SessionInputAdmission, SessionTurnInput), skip_locked=True)
    claimed = list((await db.execute(statement)).scalars())
    lease_seconds = max(1.0, float(stale_after.total_seconds()) or 5.0)
    claimed_ids = _claimed_admission_ids(
        claimed,
        worker_id=worker_id,
        now=now,
        lease_seconds=lease_seconds,
    )
    await db.commit()
    return await _dispatch_claimed_admissions(db, claimed_ids)


def _terminal_steer_candidate_statement(
    *entities: Any,
    tenant_id: uuid.UUID | None,
    limit: int,
):
    statement = (
        select(*entities)
        .join(SessionTurnInput, SessionTurnInput.id == SessionInputAdmission.input_id)
        .join(
            RuntimeTask,
            (RuntimeTask.id == SessionTurnInput.target_run_id)
            & (RuntimeTask.tenant_id == SessionTurnInput.tenant_id)
            & (RuntimeTask.parent_session_id == cast(SessionTurnInput.session_id, String)),
        )
        .where(
            SessionInputAdmission.input_revision == SessionTurnInput.revision,
            SessionInputAdmission.state == "admitted",
            SessionInputAdmission.dispatch_state == "dispatched",
            SessionTurnInput.intent.in_(("steer_current_turn", "answer_request")),
            SessionTurnInput.status == "queued",
            SessionTurnInput.terminal_fallback == "queue_next_turn",
            SessionTurnInput.target_run_id.is_not(None),
            RuntimeTask.status.in_(TERMINAL_SETTLEMENT_STATUSES),
        )
        .order_by(SessionTurnInput.queue_ordinal, SessionInputAdmission.id)
        .limit(max(1, int(limit)))
    )
    if tenant_id is not None:
        statement = statement.where(SessionInputAdmission.tenant_id == tenant_id)
    return statement


async def discover_terminal_steer_locators(
    db: AsyncSession,
    *,
    tenant_id: uuid.UUID | None = None,
    limit: int = 100,
) -> list[tuple[uuid.UUID, uuid.UUID]]:
    """Return bounded terminal-steer locators without retaining bypass."""

    statement = _terminal_steer_candidate_statement(
        SessionInputAdmission.tenant_id,
        SessionInputAdmission.id,
        tenant_id=tenant_id,
        limit=limit,
    )
    return list((await db.execute(statement)).tuples())


async def dispatch_admitted_input_fast_path(
    db: AsyncSession,
    *,
    admission_id: uuid.UUID,
    worker_id: str,
    ingress_inventory: IngressSecretInventory | None = None,
) -> InputDispatchOutcome:
    """Try this input only, using the same claim rules as the recovery worker."""

    now = datetime.now(timezone.utc)
    admission = await db.scalar(
        _admitted_input_candidate_statement(SessionInputAdmission, now=now, tenant_id=None, limit=1)
        .where(SessionInputAdmission.id == admission_id)
        .with_for_update(skip_locked=True)
        .execution_options(populate_existing=True)
    )
    if admission is not None:
        _begin_dispatch_claim(
            admission, worker_id=worker_id, now=now, lease_seconds=_DISPATCH_LEASE_DURATION.total_seconds()
        )
        await db.commit()
        await _dispatch_claimed_admissions(db, [admission_id], ingress_inventory=ingress_inventory)

    # The claim and acknowledgement in this session update the same identity.
    # A caller that did not claim must read the other dispatcher's durable state.
    current = await db.get(SessionInputAdmission, admission_id, populate_existing=admission is None)
    if current is None:
        raise ValueError("input_admission_not_found")
    return InputDispatchOutcome(
        current.id,
        current.input_id,
        current.dispatch_state,
        dict(current.dispatch_receipt_json or {})
        if admission is not None or current.state == "admitted" or current.dispatch_state == "dispatched"
        else {},
        deferred=current.state == "admitted" and current.dispatch_state in {"pending", "dispatching"},
        )


__all__ = [
    "InputDispatchOutcome",
    "dispatch_admitted_input_fast_path",
    "recover_admitted_session_inputs_once",
    "recover_dispatched_terminal_steers_once",
]
