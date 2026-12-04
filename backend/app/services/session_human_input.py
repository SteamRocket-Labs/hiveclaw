"""Session V2 HumanInput mailbox, revision and safe-boundary settlement."""

from __future__ import annotations

import hashlib
import json
import uuid
from dataclasses import dataclass
from typing import Any, Iterable

from sqlalchemy import and_, case, exists, func, or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.chat_session import ChatSession
from app.models.runtime_task import RuntimeTask
from app.models.session_v2 import (
    SessionCommand,
    SessionInputAdmission,
    SessionTurnInput,
    SessionTurnReplacement,
)
from app.services.chat_transcript import lock_transcript_session
from app.services.runtime_terminal_settlement import TERMINAL_SETTLEMENT_STATUSES
from app.services.session_v2_persistence import (
    AuthenticatedSessionAuthority,
    SessionEventDraft,
    append_session_events,
)
from app.services.web_chat_runtime import EXECUTABLE_CHAT_TASK_TYPES, is_executable_chat_task_type


# Session-targetable (active-like) run states.  The authoritative active-like
# contract — the ``uq_runtime_tasks_active_web_chat_session`` partial unique
# index predicate (current ORM definition and the
# ``session_v2_permission_tool_contract_0716`` upgrade snapshot) and
# ``web_chat_runtime._find_active_run`` — treats a suspended (awaiting
# permission) or resumable executable-chat run as STILL the session's active
# turn: the same run later becomes running again and can still bind queued
# mailbox items.  ``ck_runtime_tasks_status`` only bounds legal status
# membership; it does not by itself define active-like semantics.  Initial
# steer/answer target validity must use this set TOGETHER WITH the same
# contract's executable-chat task-type predicate
# (``web_chat_runtime.EXECUTABLE_CHAT_TASK_TYPES`` via
# ``is_executable_chat_task_type``): a suspended/resumable NON-chat
# RuntimeTask (workflow, business_task, subagent, trigger, ...) may legally
# share the tenant/agent/session binding and match turn_id, but it has no
# web-chat provider round that could ever bind a queued input, so accepting
# it as a target would strand the mailbox item forever.  Judging target
# validity with only pending/running prematurely rolls a steer away from its
# live target; judging it without the task-type predicate strands it on a
# run that can never bind.
SESSION_TARGETABLE_RUN_STATUSES = frozenset({"pending", "running", "suspended", "resumable"})
# Provider-round bindable (executing) run states: only a run that can execute
# a provider round right now may bind queued inputs at the pre-dispatch
# boundary.  A suspended/resumable run still occupies the session (see above)
# but cannot execute until it resumes, so it must never bind.  Do NOT widen
# this set when touching target validity — the two sets are deliberately
# distinct mechanical semantics, not one shared constant.
_PROVIDER_ROUND_BINDABLE_RUN_STATUSES = frozenset({"pending", "running"})
_UNBOUND_STATUSES = frozenset({"accepted", "queued"})


class InputRevisionConflict(RuntimeError):
    def __init__(self, *, current_revision: int):
        super().__init__("input_revision_conflict")
        self.current_revision = current_revision


@dataclass(frozen=True, slots=True)
class InputMailboxReceipt:
    command_id: uuid.UUID
    input_id: uuid.UUID
    intent: str
    revision: int
    status: str
    queue_priority: str
    queue_ordinal: int
    target_turn_id: str | None = None
    target_run_id: str | None = None
    bound_round_id: str | None = None
    rolled_over_to_turn_id: str | None = None
    reason_code: str | None = None
    replayed: bool = False
    pasted_credential_notice: bool = False


def _sha256(value: Any) -> str:
    payload = json.dumps(value, ensure_ascii=False, sort_keys=True, separators=(",", ":"), default=str)
    return hashlib.sha256(payload.encode("utf-8")).hexdigest()


def _session_scope(session_id: uuid.UUID) -> dict[str, str]:
    return {"level": "session", "session_id": str(session_id), "thread_id": str(session_id)}


def _turn_scope(session_id: uuid.UUID, turn_id: str) -> dict[str, str]:
    return {
        "level": "turn",
        "session_id": str(session_id),
        "thread_id": str(session_id),
        "turn_id": turn_id,
    }


def _run_scope(session_id: uuid.UUID, turn_id: str, run_id: uuid.UUID) -> dict[str, str]:
    return {
        "level": "run",
        "session_id": str(session_id),
        "thread_id": str(session_id),
        "turn_id": turn_id,
        "run_id": str(run_id),
    }


def _receipt(row: SessionTurnInput, *, reason_code: str | None = None, replayed: bool = False) -> InputMailboxReceipt:
    return InputMailboxReceipt(
        command_id=row.command_id,
        input_id=row.id,
        intent=row.intent,
        revision=row.revision,
        status=row.status,
        queue_priority=row.queue_priority,
        queue_ordinal=row.queue_ordinal,
        target_turn_id=row.target_turn_id,
        target_run_id=str(row.target_run_id) if row.target_run_id else None,
        bound_round_id=row.bound_round_id,
        rolled_over_to_turn_id=row.rolled_over_to_turn_id,
        reason_code=reason_code,
        replayed=replayed,
        pasted_credential_notice=any(
            (part.get("metadata") or {}).get("pasted_credential_notice") is True
            for part in row.content_parts_json or []
        ),
    )


async def _locked_input(
    db: AsyncSession,
    *,
    authority: AuthenticatedSessionAuthority,
    input_id: uuid.UUID,
) -> tuple[SessionTurnInput, SessionInputAdmission, SessionCommand]:
    from app.services.business_task_waits import lock_business_question_parent

    await lock_business_question_parent(db, tenant_id=authority.tenant_id,
        agent_id=authority.agent_id, session_id=authority.session_id)
    await lock_transcript_session(db, session_id=authority.session_id)
    row = await db.scalar(
        select(SessionTurnInput)
        .where(
            SessionTurnInput.id == input_id,
            SessionTurnInput.tenant_id == authority.tenant_id,
            SessionTurnInput.session_id == authority.session_id,
        )
        .with_for_update()
    )
    if row is None:
        raise ValueError("human_input_not_found")
    admission = await db.scalar(
        select(SessionInputAdmission)
        .where(
            SessionInputAdmission.input_id == input_id,
            SessionInputAdmission.input_revision == row.revision,
        )
        .with_for_update()
    )
    command = await db.get(SessionCommand, row.command_id)
    if admission is None or command is None or admission.command_id != row.command_id:
        raise RuntimeError("human_input_authority_chain_broken")
    if (
        command.principal_id != authority.principal_id
        or command.tenant_id != authority.tenant_id
        or command.session_id != authority.session_id
    ):
        raise ValueError("human_input_principal_mismatch")
    return row, admission, command


async def revise_unbound_human_input(
    db: AsyncSession,
    *,
    authority: AuthenticatedSessionAuthority,
    input_id: uuid.UUID | str,
    expected_revision: int,
    content_parts: list[dict[str, Any]],
    user=None,
    allow_project_selection: bool = False,
) -> InputMailboxReceipt:
    input_uuid = input_id if isinstance(input_id, uuid.UUID) else uuid.UUID(str(input_id))
    row, admission, _command = await _locked_input(db, authority=authority, input_id=input_uuid)
    if row.status not in _UNBOUND_STATUSES or row.bound_round_id is not None:
        raise ValueError("human_input_already_bound")
    if admission.state in {"hook_running", "hook_result_committed"}:
        raise ValueError("human_input_admission_in_progress")
    if int(row.revision) != int(expected_revision):
        raise InputRevisionConflict(current_revision=row.revision)
    if not isinstance(content_parts, list):
        raise ValueError("content_parts must be an array")
    from app.models.chat_session import ChatSession
    from app.services.credential_boundary_loader import redact_runtime_ingress_payload

    session = await db.get(ChatSession, row.session_id)
    from app.services.session_live_input import shape_human_input_parts

    # Revision is a Web input even when the conversation originated in IM.
    protected = await redact_runtime_ingress_payload(
        db,
        tenant_id=authority.tenant_id,
        agent_id=authority.agent_id,
        requester_user_id=getattr(user, "id", None) or (
            authority.principal_id if authority.principal_type == "user" else None),
        source_channel="web",
        reply_target=session.delivery_target_json,
        payload={"parts": shape_human_input_parts(content_parts)},
    )
    content_parts = shape_human_input_parts(protected.value["parts"],
        pasted_credential_notice=(protected.value.get("extra_metadata") or {}).get("pasted_credential_notice") is True)
    from app.services.original_input_refs import bind_original_input_refs

    await bind_original_input_refs(db, authority=authority, command=_command, input_id=input_uuid, revision=int(row.revision) + 1, parts=content_parts)
    from app.services.team_task_context import validate_selection as validate_team_task_selection

    await validate_team_task_selection(db, session=session, user=user,
        parts=content_parts, allowed=allow_project_selection)
    from app.services.project_context import ORIGIN_KEY, references, selection_origin, validate_selection
    from app.services.content_input_receipts import ContentInputReceiptError

    project_origin = None
    try:
        project_refs = references(content_parts)
    except ValueError as exc:
        raise ContentInputReceiptError("project_selection_invalid", "Select valid project references.", 400) from exc
    if project_refs:
        if not allow_project_selection or user is None:
            raise ContentInputReceiptError("project_selection_origin_denied", "Project references require authenticated human selection.", 403)
        await validate_selection(db, session=session, user=user, parts=content_parts)
        project_origin = selection_origin(agent_id=authority.agent_id, session_id=row.session_id, user_id=user.id)
    if row.intent == "answer_request" and row.request_item_id is not None:
        from app.services.session_user_question import load_answer_question, validate_configuration_answer

        question = await load_answer_question(db, authority=authority, item_id=row.request_item_id)
        if question is not None:
            await validate_configuration_answer(db, question, content_parts, user=user)
    previous_hash = row.content_hash
    previous_revision = int(row.revision)
    row.content_parts_json = list(content_parts)
    row.content_hash = _sha256(content_parts)
    row.revision = previous_revision + 1
    row.status = "accepted"
    row.settlement_ref = None
    row.recovery_owner = None
    row.version = int(row.version) + 1
    # The authority trigger validates the new attempt against the current
    # input revision. Force the parent CAS update before its child INSERT;
    # both remain in this transaction.
    await db.flush([row])
    new_admission_id = uuid.uuid5(
        row.command_id,
        f"input-admission:revision:{row.revision}",
    )
    new_hook_run_id = uuid.uuid5(
        row.command_id,
        f"UserPromptSubmit:revision:{row.revision}",
    )
    new_admission = SessionInputAdmission(
        id=new_admission_id,
        tenant_id=authority.tenant_id,
        session_id=authority.session_id,
        command_id=row.command_id,
        input_id=row.id,
        input_revision=row.revision,
        state="admission_pending",
        hook_run_id=new_hook_run_id,
        hook_idempotency_key=(f"user-prompt-submit:{row.command_id}:revision:{row.revision}"),
        additional_context_refs_json=[],
        carry_forward="none",
        version=1,
    )
    db.add(new_admission)
    drafts = [
        SessionEventDraft(
            item_id=row.id,
            item_kind="human_input",
            lifecycle="revised",
            scope=_session_scope(authority.session_id),
            actor=authority.event_actor(),
            payload={
                "input_id": str(row.id),
                "revision": row.revision,
                "previous_revision": previous_revision,
                "previous_content_hash": previous_hash,
                **({ORIGIN_KEY: project_origin} if project_origin is not None else {}),
                "content_hash": row.content_hash,
                "content_parts": content_parts,
            },
            command_id=row.command_id,
            input_id=row.id,
            content_hash=row.content_hash,
        )
    ]
    if admission.state == "admission_pending":
        admission.state = "cancelled"
        admission.version = int(admission.version) + 1
        drafts.append(
            SessionEventDraft(
                item_id=admission.id,
                item_kind="input_admission",
                lifecycle="cancelled",
                scope=_session_scope(authority.session_id),
                actor={"type": "runtime"},
                payload={
                    "admission_id": str(admission.id),
                    "input_id": str(row.id),
                    "input_revision": previous_revision,
                    "reason_code": "superseded_by_input_revision",
                    "superseded_by_revision": row.revision,
                    "state_version": admission.version,
                },
                command_id=row.command_id,
                input_id=row.id,
            )
        )
    drafts.append(
        SessionEventDraft(
            item_id=new_admission.id,
            item_kind="input_admission",
            lifecycle="prepared",
            scope=_session_scope(authority.session_id),
            actor={"type": "runtime"},
            payload={
                "admission_id": str(new_admission.id),
                "input_id": str(row.id),
                "input_revision": row.revision,
                "hook_run_id": str(new_hook_run_id),
                "state_version": 1,
                "carry_forward": "none",
            },
            command_id=row.command_id,
            input_id=row.id,
        )
    )
    await db.flush()
    await append_session_events(
        db,
        tenant_id=authority.tenant_id,
        agent_id=authority.agent_id,
        session_id=authority.session_id,
        drafts=drafts,
    )
    return _receipt(row)


async def cancel_unbound_human_input(
    db: AsyncSession,
    *,
    authority: AuthenticatedSessionAuthority,
    input_id: uuid.UUID | str,
    expected_revision: int,
    reopen_answer_request: bool = True,
) -> InputMailboxReceipt:
    input_uuid = input_id if isinstance(input_id, uuid.UUID) else uuid.UUID(str(input_id))
    row, admission, command = await _locked_input(db, authority=authority, input_id=input_uuid)
    if row.status == "cancelled":
        return _receipt(row, replayed=True)
    unbound = row.status in _UNBOUND_STATUSES or (row.status == 'rolled_over'
        and admission.state == 'admitted' and admission.dispatch_state in {'pending', 'dispatching'})
    if not unbound or row.bound_round_id is not None:
        raise ValueError("human_input_already_bound")
    if int(row.revision) != int(expected_revision):
        raise InputRevisionConflict(current_revision=row.revision)
    if admission.state in {"hook_running", "hook_result_committed"}:
        raise ValueError("human_input_admission_in_progress")
    delegation = business = None
    if row.intent == "answer_request" and row.target_run_id is not None:
        delegation = await db.scalar(select(RuntimeTask).where(
            RuntimeTask.id == row.target_run_id, RuntimeTask.tenant_id == authority.tenant_id,
            RuntimeTask.task_type == "delegation", RuntimeTask.child_agent_id == authority.agent_id,
            func.replace(func.lower(RuntimeTask.child_session_id), "-", "") == authority.session_id.hex,
        ).with_for_update())
        if delegation is not None and delegation.status == "running":
            from fastapi import HTTPException

            raise HTTPException(status_code=409, detail={"code": "delegation_answer_already_resuming"})
        business = await db.scalar(select(RuntimeTask).where(
            RuntimeTask.id == row.target_run_id, RuntimeTask.tenant_id == authority.tenant_id,
            RuntimeTask.task_type == 'business_task', RuntimeTask.parent_agent_id == authority.agent_id,
            RuntimeTask.child_agent_id == authority.agent_id, RuntimeTask.child_session_id == str(authority.session_id),
        ).with_for_update())
        if business is not None and business.status == 'running':
            from fastapi import HTTPException

            raise HTTPException(409, detail={'code': 'business_answer_already_resuming'})
    row.status = "cancelled"
    row.revision = int(row.revision) + 1
    row.version = int(row.version) + 1
    row.settlement_ref = f"session-input:{row.id}:cancelled:revision:{row.revision}"
    command.status = "rejected"
    command.rejection_json = {"reason_code": "cancelled_before_bind"}
    command.receipt_ref = row.settlement_ref
    if row.intent == "answer_request":
        from app.services.session_user_question import reopen_cancelled_answer

        reopened = await reopen_cancelled_answer(db, authority=authority, row=row) if reopen_answer_request else None
        if business is not None and business.status == 'resumable' and reopened is not None and (
            ((business.metadata_json or {}).get('business_wait') or {}).get('question_item_id') == str(row.request_item_id)
        ):
            from app.services.business_task_waits import _business_projection

            projection = await _business_projection(db, business)
            business.status, business.claimed_by, business.claim_expires_at = 'suspended', None, None
            business.result_summary = 'awaiting_user_clarification'
            business.metadata_json = {**(business.metadata_json or {}), 'phase': 'awaiting_user',
                'interactive_pause': 'awaiting_user_clarification',
                'business_wait': {**(business.metadata_json or {}).get('business_wait', {}),
                    'question_item_id': str(reopened.item_id)}}
            projection.status, projection.last_execution_status = 'doing', 'awaiting_user'
            from app.services.business_task_question_delivery import enqueue_business_question_notice

            await enqueue_business_question_notice(db, run=business, question_id=reopened.item_id)
        if delegation is not None and delegation.status == "pending":
            from app.services.runtime_root_ledger import transition_runtime_root_item_by_task

            delegation.status = "suspended"
            delegation.metadata_json = {**(delegation.metadata_json or {}), "delegation_waiting_question_item_id":
                str(uuid.uuid5(row.id, f"question-after-cancel:{row.revision}"))}
            await transition_runtime_root_item_by_task(db, runtime_task_id=delegation.id,
                requested_state="suspended", reason_code="delegation_answer_cancelled")
            if reopened is not None:
                from app.services.employee_first_task import enqueue_first_task_question_notice

                await enqueue_first_task_question_notice(db, task=delegation, question=reopened)
    drafts = [
        SessionEventDraft(
            item_id=row.id,
            item_kind="human_input",
            lifecycle="cancelled",
            scope=_session_scope(authority.session_id),
            actor=authority.event_actor(),
            payload={
                "input_id": str(row.id),
                "revision": row.revision,
                "reason_code": "cancelled_before_bind",
                "settlement_ref": row.settlement_ref,
            },
            command_id=row.command_id,
            input_id=row.id,
        )
    ]
    # Admission terminal facts are immutable.  Cancelling an admitted-but-not-
    # bound mailbox item settles only the HumanInput; it must not rewrite the
    # already durable ``input_admission.admitted`` truth into cancelled.
    if admission.state == "admission_pending":
        admission.state = "cancelled"
        admission.version = int(admission.version) + 1
        drafts.insert(
            0,
            SessionEventDraft(
                item_id=admission.id,
                item_kind="input_admission",
                lifecycle="cancelled",
                scope=_session_scope(authority.session_id),
                actor={"type": "runtime"},
                payload={
                    "admission_id": str(admission.id),
                    "input_id": str(row.id),
                    "reason_code": "cancelled_before_bind",
                    "state_version": admission.version,
                },
                command_id=row.command_id,
                input_id=row.id,
            ),
        )
    await append_session_events(
        db,
        tenant_id=authority.tenant_id,
        agent_id=authority.agent_id,
        session_id=authority.session_id,
        drafts=drafts,
    )
    return _receipt(row, reason_code="cancelled_before_bind")


async def _reject_admitted_input(
    db: AsyncSession,
    *,
    authority: AuthenticatedSessionAuthority,
    row: SessionTurnInput,
    command: SessionCommand,
    reason_code: str,
) -> InputMailboxReceipt:
    row.status = "rejected"
    row.version = int(row.version) + 1
    row.settlement_ref = f"session-input:{row.id}:rejected:{reason_code}"
    command.status = "rejected"
    command.rejection_json = {"reason_code": reason_code}
    command.receipt_ref = row.settlement_ref
    await append_session_events(
        db,
        tenant_id=authority.tenant_id,
        agent_id=authority.agent_id,
        session_id=authority.session_id,
        drafts=[
            SessionEventDraft(
                item_id=row.id,
                item_kind="human_input",
                lifecycle="rejected",
                scope=_session_scope(authority.session_id),
                actor={"type": "runtime"},
                payload={"input_id": str(row.id), "intent": row.intent, "reason_code": reason_code},
                command_id=row.command_id,
                input_id=row.id,
            )
        ],
    )
    return _receipt(row, reason_code=reason_code)


async def reject_admitted_human_input(
    db: AsyncSession,
    *,
    authority: AuthenticatedSessionAuthority,
    input_id: uuid.UUID | str,
    reason_code: str,
) -> InputMailboxReceipt:
    """Terminally reject an admitted input whose exact intent became impossible."""

    input_uuid = input_id if isinstance(input_id, uuid.UUID) else uuid.UUID(str(input_id))
    row, admission, command = await _locked_input(db, authority=authority, input_id=input_uuid)
    if row.status == "rejected":
        return _receipt(row, reason_code=reason_code, replayed=True)
    if admission.state != "admitted" or row.status != "accepted":
        raise ValueError("human_input_not_rejectable_after_admission")
    return await _reject_admitted_input(
        db,
        authority=authority,
        row=row,
        command=command,
        reason_code=reason_code,
    )


async def queue_admitted_human_input(
    db: AsyncSession,
    *,
    authority: AuthenticatedSessionAuthority,
    input_id: uuid.UUID | str,
) -> InputMailboxReceipt:
    """Settle intent preconditions without silently changing the requested intent."""

    input_uuid = input_id if isinstance(input_id, uuid.UUID) else uuid.UUID(str(input_id))
    row, admission, command = await _locked_input(db, authority=authority, input_id=input_uuid)
    if row.status != "accepted":
        # A re-dispatched steer that was already mailed into its target run
        # may have outlived it: the target terminalized without ever binding
        # the mailbox item.  Re-check the mechanical run status against the
        # exact terminal set and settle it through the same terminal
        # rollover; nonterminal suspended/resumable targets stay live and
        # every other settled row stays a pure replay.
        if (
            row.status == "queued"
            and row.intent in {"steer_current_turn", "answer_request"}
            and row.terminal_fallback == "queue_next_turn"
            and row.target_run_id is not None
            and row.bound_round_id is None
        ):
            task = await db.scalar(
                select(RuntimeTask)
                .where(
                    RuntimeTask.id == row.target_run_id,
                    RuntimeTask.tenant_id == authority.tenant_id,
                    RuntimeTask.parent_agent_id == authority.agent_id,
                    RuntimeTask.parent_session_id == str(authority.session_id),
                )
                .with_for_update()
            )
            if task is not None and task.status in TERMINAL_SETTLEMENT_STATUSES:
                return await rollover_terminal_steer(db, authority=authority, row=row, command=command)
        return _receipt(row, replayed=True)
    if admission.state != "admitted":
        raise ValueError("human_input_not_admitted")

    if row.intent == "queue_next_turn":
        turn_id = row.target_turn_id or f"turn-{uuid.uuid5(row.id, 'queued-turn').hex}"
        row.target_turn_id = turn_id
        row.status = "queued"
        row.version = int(row.version) + 1
        await append_session_events(
            db,
            tenant_id=authority.tenant_id,
            agent_id=authority.agent_id,
            session_id=authority.session_id,
            drafts=[
                SessionEventDraft(
                    item_id=row.id,
                    item_kind="human_input",
                    lifecycle="queued",
                    scope=_session_scope(authority.session_id),
                    actor={"type": "runtime"},
                    payload={
                        "input_id": str(row.id),
                        "intent": row.intent,
                        "queue_priority": row.queue_priority,
                        "queue_ordinal": row.queue_ordinal,
                        "target_turn_id": turn_id,
                    },
                    command_id=row.command_id,
                    input_id=row.id,
                ),
                SessionEventDraft(
                    item_id=uuid.uuid5(row.id, "turn-item"),
                    item_kind="turn",
                    lifecycle="accepted",
                    scope=_turn_scope(authority.session_id, turn_id),
                    actor={"type": "runtime"},
                    payload={"turn_id": turn_id, "input_id": str(row.id)},
                    command_id=row.command_id,
                    input_id=row.id,
                ),
                SessionEventDraft(
                    item_id=uuid.uuid5(row.id, "turn-item"),
                    item_kind="turn",
                    lifecycle="queued",
                    scope=_turn_scope(authority.session_id, turn_id),
                    actor={"type": "runtime"},
                    payload={
                        "turn_id": turn_id,
                        "input_id": str(row.id),
                        "queue_ordinal": row.queue_ordinal,
                    },
                    command_id=row.command_id,
                    input_id=row.id,
                ),
            ],
        )
        return _receipt(row)

    if row.intent in {"steer_current_turn", "answer_request"}:
        if row.intent == "answer_request":
            from app.services.session_user_question import load_answer_question

            question = await load_answer_question(db, authority=authority, item_id=row.request_item_id)
            payload = (question.metadata_json or {}).get("v2_payload") or {} if question is not None else {}
            revising_answer = (question is not None and question.input_id == row.id
                               and int(payload.get("answer_input_revision") or 1) < row.revision)
            if question is None or (question.lifecycle not in {"created", "waiting"} and not revising_answer):
                return await _reject_admitted_input(
                    db,
                    authority=authority,
                    row=row,
                    command=command,
                    reason_code="user_question_not_waiting",
                )
            question_scope = dict(question.scope_json or {})
            try:
                question_run_id = uuid.UUID(str(question_scope.get("run_id")))
            except (TypeError, ValueError):
                return await _reject_admitted_input(
                    db,
                    authority=authority,
                    row=row,
                    command=command,
                    reason_code="user_question_missing_run_scope",
                )
            question_turn_id = str(question_scope.get("turn_id") or "")
            if not question_turn_id:
                return await _reject_admitted_input(
                    db,
                    authority=authority,
                    row=row,
                    command=command,
                    reason_code="user_question_missing_turn_scope",
                )
            row.target_run_id = question_run_id
            row.target_turn_id = question_turn_id
        task = await db.scalar(
            select(RuntimeTask)
            .where(
                RuntimeTask.id == row.target_run_id,
                RuntimeTask.tenant_id == authority.tenant_id,
                or_(and_(RuntimeTask.parent_agent_id == authority.agent_id,
                         RuntimeTask.parent_session_id == str(authority.session_id)),
                    and_(RuntimeTask.task_type == 'business_task', row.intent == 'answer_request',
                         RuntimeTask.parent_agent_id == authority.agent_id, RuntimeTask.child_agent_id == authority.agent_id,
                         RuntimeTask.child_session_id == str(authority.session_id)),
                    and_(RuntimeTask.task_type == "delegation", row.intent == "answer_request",
                         RuntimeTask.child_agent_id == authority.agent_id,
                         func.replace(func.lower(RuntimeTask.child_session_id), "-", "") == authority.session_id.hex)),
            )
            .with_for_update()
        )
        if row.intent == "answer_request":
            # Another tab can answer while this transaction waits for the run lock.
            question = await load_answer_question(db, authority=authority, item_id=row.request_item_id)
            payload = (question.metadata_json or {}).get("v2_payload") or {} if question is not None else {}
            revising_answer = (question is not None and question.input_id == row.id
                               and int(payload.get("answer_input_revision") or 1) < row.revision)
            if question is None or (question.lifecycle not in {"created", "waiting"} and not revising_answer):
                return await _reject_admitted_input(
                    db, authority=authority, row=row, command=command, reason_code="user_question_not_waiting"
                )
        active_turn_id = (
            str((task.metadata_json or {}).get("turn_id") or f"turn-{task.id.hex}") if task is not None else None
        )
        delegated_answer = (row.intent == "answer_request" and task is not None and task.task_type == "delegation"
            and task.child_agent_id == authority.agent_id
            and uuid.UUID(str(task.child_session_id)) == authority.session_id)
        business_answer = (row.intent == 'answer_request' and task is not None and task.task_type == 'business_task'
            and task.parent_agent_id == authority.agent_id and task.child_session_id == str(authority.session_id))
        if business_answer:
            from app.services.business_task_waits import _business_projection

            await _business_projection(db, task)
        if row.intent == "answer_request" and task is not None and (
            is_executable_chat_task_type(task.task_type) or delegated_answer or business_answer
        ):
            from app.services.session_user_question import question_payload, question_requester_matches, record_question_answer

            requester = question_payload(question).get("requested_by_user_id") or str(task.root_user_id)
            machine_requester = (task.machine_credential_id is not None and authority.principal_type == 'external_principal'
                and authority.principal_id == task.root_external_principal_id
                and authority.machine_credential_id == task.machine_credential_id
                and question_requester_matches(task, question_payload(question)))
            human_requester = (authority.principal_type == 'user' and requester == str(authority.principal_id)
                and task.root_user_id == authority.principal_id)
            if not (machine_requester or human_requester):
                return await _reject_admitted_input(db, authority=authority, row=row, command=command,
                                                    reason_code="user_question_requester_mismatch")
            if active_turn_id == row.target_turn_id and (
                task.status in SESSION_TARGETABLE_RUN_STATUSES
                or (task.status in TERMINAL_SETTLEMENT_STATUSES and row.terminal_fallback == "queue_next_turn")
            ):
                if not await record_question_answer(db, authority=authority, row=row, question=question):
                    return await _reject_admitted_input(
                        db, authority=authority, row=row, command=command, reason_code="user_question_not_waiting"
                    )
                if task.status in TERMINAL_SETTLEMENT_STATUSES:
                    return await rollover_terminal_steer(db, authority=authority, row=row, command=command)
        # Target validity is the authoritative session-occupancy contract:
        # executable-chat task type AND active-like status AND exact turn.
        # Both steer (explicit expected_run_id/expected_turn_id) and answer
        # (derived question run scope) pass through this single gate; an
        # invalid target settles through the existing invalid-target branch
        # (terminal-fallback rollover for steer, typed target_run_not_active
        # reject for answer).
        if (
            task is None
            or not (is_executable_chat_task_type(task.task_type) or delegated_answer or business_answer)
            or active_turn_id != row.target_turn_id
            or task.status not in SESSION_TARGETABLE_RUN_STATUSES
        ):
            if row.intent == "steer_current_turn" and row.terminal_fallback == "queue_next_turn":
                return await rollover_terminal_steer(
                    db,
                    authority=authority,
                    row=row,
                    command=command,
                )
            return await _reject_admitted_input(
                db,
                authority=authority,
                row=row,
                command=command,
                reason_code="target_run_not_active",
            )
        row.status = "queued"
        row.version = int(row.version) + 1
        if delegated_answer and task.status == "suspended" and (
            (task.metadata_json or {}).get("delegation_waiting_question_item_id") == str(question.item_id)
        ):
            from app.services.runtime_root_ledger import transition_runtime_root_item_by_task

            task.status = "pending"
            task.claimed_by, task.claim_expires_at = None, None
            await transition_runtime_root_item_by_task(db, runtime_task_id=task.id, requested_state="queued",
                reason_code="delegation_question_answered")
        if business_answer and task.status == 'suspended' and (
            ((task.metadata_json or {}).get('business_wait') or {}).get('question_item_id') == str(question.item_id)
        ):
            from app.services.business_task_waits import sync_business_permission_resume

            task.status, task.claimed_by, task.claim_expires_at = 'resumable', None, None
            task.metadata_json = {**(task.metadata_json or {}), 'interactive_pause': None}
            await sync_business_permission_resume(db, task)
        await append_session_events(
            db,
            tenant_id=authority.tenant_id,
            agent_id=authority.agent_id,
            session_id=authority.session_id,
            drafts=[_steer_queued_draft(row, authority)],
        )
        return _receipt(row)

    raise ValueError(f"intent {row.intent} is not a mailbox queue intent")


def _steer_queued_draft(row: SessionTurnInput, authority: AuthenticatedSessionAuthority) -> SessionEventDraft:
    return SessionEventDraft(
        item_id=row.id,
        item_kind="human_input",
        lifecycle="queued",
        scope=_session_scope(authority.session_id),
        actor={"type": "runtime"},
        payload={
            "input_id": str(row.id),
            "intent": row.intent,
            "queue_priority": row.queue_priority,
            "queue_ordinal": row.queue_ordinal,
            "target_turn_id": row.target_turn_id,
            "target_run_id": str(row.target_run_id),
            "request_item_id": str(row.request_item_id) if row.request_item_id else None,
        },
        command_id=row.command_id,
        input_id=row.id,
    )


async def rollover_terminal_steer(
    db: AsyncSession,
    *,
    authority: AuthenticatedSessionAuthority,
    row: SessionTurnInput,
    command: SessionCommand,
) -> InputMailboxReceipt:
    if row.intent not in {"steer_current_turn", "answer_request"} or row.terminal_fallback != "queue_next_turn":
        raise ValueError("terminal rollover is not allowed for this input")
    if row.status == "rolled_over":
        return _receipt(row, reason_code="target_run_terminal", replayed=True)
    if row.intent == "steer_current_turn":
        # Decision 2026-12-03 (E2E run 62): a result whose own turn has ended joins the
        # turn that is running instead of opening another one. Same predicate as the
        # FIFO successor's ``active`` query, for a run other than the one this input was
        # aimed at; in a group it must also be this input's run.
        running = await db.scalar(
            select(RuntimeTask)
            .where(
                RuntimeTask.id.is_distinct_from(row.target_run_id),
                RuntimeTask.tenant_id == authority.tenant_id,
                RuntimeTask.parent_agent_id == authority.agent_id,
                RuntimeTask.parent_session_id == str(authority.session_id),
                RuntimeTask.task_type.in_(EXECUTABLE_CHAT_TASK_TYPES),
                RuntimeTask.status.in_(SESSION_TARGETABLE_RUN_STATUSES),
            )
            .with_for_update()
        )
        if running is not None:
            from app.services.web_chat_runtime import _terminal_transcript_event_for_run

            # A ghost run (still active, transcript already terminal) is not a turn to join: the
            # sweep only settles terminal statuses. Read-only here; _find_active_run would commit.
            if await _terminal_transcript_event_for_run(db, running) is not None:
                running = None
        session = await db.get(ChatSession, authority.session_id) if running is not None else None
        if session is not None and session.audience_kind == "group":
            from app.services.shared_group_authority import shared_group_input_matches_run

            if not await shared_group_input_matches_run(db, session=session, authority=authority, run_id=running.id):
                running = None
        if running is not None:
            row.status = "queued"
            row.target_run_id = running.id
            row.target_turn_id = str((running.metadata_json or {}).get("turn_id") or f"turn-{running.id.hex}")
            row.version = int(row.version) + 1
            await append_session_events(
                db,
                tenant_id=authority.tenant_id,
                agent_id=authority.agent_id,
                session_id=authority.session_id,
                drafts=[_steer_queued_draft(row, authority)],
            )
            return _receipt(row)
    from_turn_id = row.target_turn_id
    from_run_id = row.target_run_id
    turn_id = row.rolled_over_to_turn_id or f"turn-{uuid.uuid5(row.id, 'terminal-rollover').hex}"
    # ``rolled_over`` is the terminal settlement of the original steer.  The
    # successor Turn is a separate durable effect and may never regress this
    # HumanInput back into the mailbox lifecycle.
    row.status = "rolled_over"
    row.rolled_over_to_turn_id = turn_id
    row.target_turn_id = turn_id
    row.target_run_id = None
    row.settlement_ref = f"session-input:{row.id}:rolled-over:{turn_id}"
    row.version = int(row.version) + 1
    command.status = "applied"
    command.receipt_ref = row.settlement_ref
    turn_item_id = uuid.uuid5(row.id, "rollover-turn-item")
    await append_session_events(
        db,
        tenant_id=authority.tenant_id,
        agent_id=authority.agent_id,
        session_id=authority.session_id,
        drafts=[
            SessionEventDraft(
                item_id=row.id,
                item_kind="human_input",
                lifecycle="rolled_over",
                scope=_session_scope(authority.session_id),
                actor={"type": "runtime"},
                payload={
                    "input_id": str(row.id),
                    "from_turn_id": from_turn_id,
                    "from_run_id": str(from_run_id) if from_run_id else None,
                    "rolled_over_to_turn_id": turn_id,
                    "queue_ordinal": row.queue_ordinal,
                    "settlement_ref": row.settlement_ref,
                },
                command_id=row.command_id,
                input_id=row.id,
            ),
            SessionEventDraft(
                item_id=turn_item_id,
                item_kind="turn",
                lifecycle="accepted",
                scope=_turn_scope(authority.session_id, turn_id),
                actor={"type": "runtime"},
                payload={"turn_id": turn_id, "input_id": str(row.id), "rollover": True},
                command_id=row.command_id,
                input_id=row.id,
            ),
            SessionEventDraft(
                item_id=turn_item_id,
                item_kind="turn",
                lifecycle="queued",
                scope=_turn_scope(authority.session_id, turn_id),
                actor={"type": "runtime"},
                payload={"turn_id": turn_id, "input_id": str(row.id), "queue_ordinal": row.queue_ordinal},
                command_id=row.command_id,
                input_id=row.id,
            ),
        ],
    )
    return _receipt(row, reason_code="target_run_terminal")


async def bind_admitted_inputs_to_round(
    db: AsyncSession,
    *,
    tenant_id: uuid.UUID,
    agent_id: uuid.UUID,
    session_id: uuid.UUID,
    run_id: uuid.UUID,
    turn_id: str,
    round_id: str,
    model_request_snapshot_ref: str,
) -> list[SessionTurnInput]:
    """Bind every eligible next-priority input FIFO at a provider pre-dispatch boundary."""

    await lock_transcript_session(db, session_id=session_id)
    task = await db.scalar(
        select(RuntimeTask)
        .where(
            RuntimeTask.id == run_id,
            RuntimeTask.tenant_id == tenant_id,
            or_(and_(RuntimeTask.parent_agent_id == agent_id, RuntimeTask.parent_session_id == str(session_id)),
                and_(RuntimeTask.task_type == 'business_task', RuntimeTask.parent_agent_id == agent_id,
                    RuntimeTask.child_agent_id == agent_id, RuntimeTask.child_session_id == str(session_id)),
                and_(RuntimeTask.task_type == "delegation", RuntimeTask.child_agent_id == agent_id,
                    func.replace(func.lower(RuntimeTask.child_session_id), "-", "") == session_id.hex)),
            RuntimeTask.status.in_(_PROVIDER_ROUND_BINDABLE_RUN_STATUSES),
        )
        .with_for_update()
    )
    if task is None:
        return []
    rows = list(
        (
            await db.execute(
                select(SessionTurnInput)
                .join(SessionInputAdmission, SessionInputAdmission.input_id == SessionTurnInput.id)
                .where(
                    SessionTurnInput.tenant_id == tenant_id,
                    SessionTurnInput.session_id == session_id,
                    SessionTurnInput.target_run_id == run_id,
                    SessionTurnInput.target_turn_id == turn_id,
                    SessionTurnInput.status == "queued",
                    SessionInputAdmission.input_revision == SessionTurnInput.revision,
                    or_(
                        SessionTurnInput.intent.in_(
                            ("start_turn", "steer_current_turn", "queue_next_turn", "answer_request")
                        ),
                        and_(
                            SessionTurnInput.intent == "interrupt_and_replace",
                            exists(
                                select(SessionTurnReplacement.id).where(
                                    SessionTurnReplacement.tenant_id == tenant_id,
                                    SessionTurnReplacement.session_id == session_id,
                                    SessionTurnReplacement.replacement_input_id == SessionTurnInput.id,
                                    SessionTurnReplacement.replacement_turn_id == turn_id,
                                    SessionTurnReplacement.state.in_(("replacement_admitted", "completed")),
                                )
                            ),
                        ),
                    ),
                    SessionInputAdmission.state == "admitted",
                )
                .order_by(
                    case((SessionTurnInput.queue_priority == "next", 0), else_=1),
                    SessionTurnInput.queue_ordinal,
                )
                .with_for_update(skip_locked=True)
            )
        ).scalars()
    )
    if not rows:
        return []
    drafts: list[SessionEventDraft] = []
    for row in rows:
        row.status = "bound"
        row.bound_round_id = str(round_id)
        row.model_request_snapshot_ref = model_request_snapshot_ref
        row.version = int(row.version) + 1
        drafts.append(
            SessionEventDraft(
                item_id=row.id,
                item_kind="human_input",
                lifecycle="bound",
                scope=_session_scope(session_id),
                actor={"type": "runtime"},
                payload={
                    "input_id": str(row.id),
                    "target_turn_id": turn_id,
                    "target_run_id": str(run_id),
                    "bound_round_id": str(round_id),
                    "model_request_snapshot_ref": model_request_snapshot_ref,
                    "queue_priority": row.queue_priority,
                    "queue_ordinal": row.queue_ordinal,
                },
                command_id=row.command_id,
                input_id=row.id,
            )
        )
    await append_session_events(
        db,
        tenant_id=tenant_id,
        agent_id=agent_id,
        session_id=session_id,
        drafts=drafts,
    )
    return rows


async def mark_bound_inputs_applied(
    db: AsyncSession,
    *,
    tenant_id: uuid.UUID,
    agent_id: uuid.UUID,
    session_id: uuid.UUID,
    run_id: uuid.UUID,
    round_id: str,
    provider_response_ref: str,
    event_drafts: list[SessionEventDraft] | None = None,
) -> list[SessionTurnInput]:
    """Settle bound inputs only after a proven provider response/stream receipt."""

    await lock_transcript_session(db, session_id=session_id)
    rows = list(
        (
            await db.execute(
                select(SessionTurnInput)
                .where(
                    SessionTurnInput.tenant_id == tenant_id,
                    SessionTurnInput.session_id == session_id,
                    SessionTurnInput.target_run_id == run_id,
                    SessionTurnInput.bound_round_id == str(round_id),
                    SessionTurnInput.status == "bound",
                )
                .order_by(SessionTurnInput.queue_ordinal)
                .with_for_update()
            )
        ).scalars()
    )
    drafts: list[SessionEventDraft] = []
    for row in rows:
        row.status = "applied"
        row.settlement_ref = f"session-input:{row.id}:applied:{_sha256(provider_response_ref)}"
        row.version = int(row.version) + 1
        command = await db.get(SessionCommand, row.command_id)
        if command is None:
            raise RuntimeError("bound input command disappeared")
        command.status = "applied"
        command.receipt_ref = row.settlement_ref
        drafts.append(
            SessionEventDraft(
                item_id=row.id,
                item_kind="human_input",
                lifecycle="applied",
                scope=_session_scope(session_id),
                actor={"type": "runtime"},
                payload={
                    "input_id": str(row.id),
                    "bound_round_id": str(round_id),
                    "provider_response_ref": provider_response_ref,
                    "settlement_ref": row.settlement_ref,
                },
                command_id=row.command_id,
                input_id=row.id,
            )
        )
    if event_drafts is not None:
        event_drafts.extend(drafts)
    elif drafts:
        await append_session_events(
            db,
            tenant_id=tenant_id,
            agent_id=agent_id,
            session_id=session_id,
            drafts=drafts,
        )
    return rows


def input_parts_to_runtime_messages(rows: Iterable[SessionTurnInput], *, answer_projections: dict[str, str] | None = None) -> list[dict[str, Any]]:
    """Losslessly expose already-bound input parts to the model boundary."""

    messages: list[dict[str, Any]] = []
    for row in rows:
        parts = list(row.content_parts_json or [])
        from app.services.project_context import project_input_projection

        has_project = any(isinstance(part, dict) and part.get("type") == "project_ref" for part in parts)
        has_saved_file = any(isinstance(part, dict) and part.get("type") == "workspace_file_ref" for part in parts)
        parts = project_input_projection(parts, row.id)
        role = "user"
        if parts and isinstance(parts[0], dict):
            candidate_role = str(parts[0].get("role") or "user").strip().lower()
            if candidate_role in {"user", "system"}:
                role = candidate_role
        if len(parts) == 1 and isinstance(parts[0], dict) and isinstance(parts[0].get("text"), str):
            content: Any = (answer_projections or {}).get(str(row.id), parts[0]["text"])
        else:
            content = parts
        if has_project or has_saved_file or any(isinstance(part, dict) and (part.get("type") == "attachment_ref"
            or "team_task_source" in part) for part in parts):
            from app.services.session_user_checkpoint import render_human_input_content

            content = render_human_input_content(parts)
        messages.append(
            {
                "role": role,
                "content": content,
                "session_input_id": str(row.id),
                "source_ref": f"session-input:{row.id}",
                "bound_round_id": row.bound_round_id,
                **({"workspace_file_refs": [part for part in row.content_parts_json or []
                    if isinstance(part, dict) and part.get("type") == "workspace_file_ref"]} if has_saved_file else {}),
            }
        )
    return messages
