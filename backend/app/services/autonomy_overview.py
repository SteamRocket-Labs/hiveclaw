"""Agent-scoped autonomy view models for the frontend.

This module is a display/BFF layer. It intentionally maps raw trigger/runtime
metadata into user-facing fields so the UI does not depend on private JSON
contracts such as trigger.config or RuntimeTask.metadata_json.
"""

from __future__ import annotations

import json
import uuid
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any

from sqlalchemy import or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.config import get_settings
from app.models.runtime_task import RuntimeTask
from app.models.trigger import AgentTrigger
from app.core.execution_context import ExecutionPrincipal
from app.services.runtime_task_authority import authorize_runtime_task_record
from app.services.trigger_resource_authority import (
    append_trigger_authority_recovery,
    filter_authorized_triggers,
)

EVENT_WAIT_TRIGGER_TYPES = {"poll", "on_message", "webhook"}
SCHEDULED_TRIGGER_TYPES = {"cron", "once", "interval"}


def _dt(value: Any) -> str | None:
    return value.isoformat() if isinstance(value, datetime) else None


def _parse_datetime(value: Any) -> datetime | None:
    if value is None:
        return None
    if isinstance(value, datetime):
        return value if value.tzinfo else value.replace(tzinfo=timezone.utc)
    raw = str(value).strip()
    if not raw:
        return None
    try:
        parsed = datetime.fromisoformat(raw.replace("Z", "+00:00"))
    except ValueError:
        return None
    return parsed if parsed.tzinfo else parsed.replace(tzinfo=timezone.utc)


def _config(trigger: Any) -> dict[str, Any]:
    return dict(getattr(trigger, "config", None) or {})


def _trigger_class(trigger: Any) -> str:
    cfg = _config(trigger)
    raw = str(cfg.get("trigger_class") or "").strip()
    if raw:
        return raw
    if getattr(trigger, "type", None) in EVENT_WAIT_TRIGGER_TYPES:
        return "event_wait"
    if getattr(trigger, "type", None) in SCHEDULED_TRIGGER_TYPES:
        return "scheduled_job"
    return "system_maintenance"


def _schedule_structure(trigger: Any) -> dict[str, Any]:
    """Structured schedule facts so clients can render localized schedule text.

    ``display_schedule`` stays as the operator-facing English rendering; this
    structure carries the machine values (kind + params) normal-user surfaces
    translate instead of parsing composed prose.
    """
    cfg = _config(trigger)
    trigger_type = str(getattr(trigger, "type", "") or "")
    schedule: dict[str, Any] = {"kind": trigger_type or "system"}
    if trigger_type == "cron":
        expr = str(cfg.get("expr") or "").strip()
        if expr:
            schedule["expr"] = expr
    elif trigger_type == "once":
        at = str(cfg.get("at") or "").strip()
        if at:
            schedule["at"] = at
    elif trigger_type == "interval":
        minutes = cfg.get("minutes")
        if minutes is not None:
            schedule["minutes"] = minutes
    elif trigger_type == "poll":
        url = str(cfg.get("url") or "").strip()
        if url:
            schedule["url"] = url
    return schedule


def _schedule_text(trigger: Any) -> str:
    cfg = _config(trigger)
    trigger_type = str(getattr(trigger, "type", "") or "")
    if trigger_type == "cron":
        return str(cfg.get("expr") or "cron")
    if trigger_type == "once":
        return str(cfg.get("at") or "once")
    if trigger_type == "interval":
        minutes = cfg.get("minutes")
        return f"Every {minutes} minutes" if minutes else "interval"
    if trigger_type == "poll":
        return f"Poll {str(cfg.get('url') or '').strip() or 'endpoint'}"
    if trigger_type == "on_message":
        return "Wait for message"
    if trigger_type == "webhook":
        return "Wait for webhook"
    return trigger_type or "system"


def _skip_reason_to_text(reason: str | None) -> str | None:
    mapping = {
        "no_model": "No model is configured for this autonomous run.",
        "model_not_found": "The configured model is unavailable.",
        "primary_model_unavailable": "The configured primary model is unavailable.",
        "model_pin_not_found": "The trigger pinned a model that is unavailable.",
        "invalid_model_pin": "The trigger has an invalid model override.",
        "conflicting_model_pin": "Multiple triggers in this run requested different models.",
        "agent_not_runnable": "The agent is not in a runnable state.",
        "trigger_backoff_active": "The trigger is waiting after a recent failure.",
        "event_wait_missing_lifecycle": "The event wait is missing a max fires limit or expiry.",
        "duplicate_in_flight": "Another run is already in progress.",
    }
    return mapping.get(str(reason or "").strip() or "", reason)


def _reconciliation_reason_to_text(reason: str | None) -> str | None:
    mapping = {
        "session_bound_mutating_trigger": "Session-bound mutating trigger needs manual reconciliation after restart.",
        "session_bound_heartbeat": "Session-bound heartbeat needs manual reconciliation after restart.",
        "missing_trigger_parent_agent": "Restarted trigger run cannot find its parent agent.",
        "missing_resume_triggers": "Restarted trigger run cannot find its original trigger definitions.",
        "missing_heartbeat_parent_agent": "Restarted heartbeat run cannot find its parent agent.",
        "non_idempotent_restart_orphan": "Interrupted mutating run needs manual reconciliation before retry.",
    }
    return mapping.get(str(reason or "").strip() or "", reason)


def _attempt_metadata(task: Any) -> dict[str, Any]:
    return dict(getattr(task, "metadata_json", None) or {})


def _attempt_matches_trigger(task: Any, trigger: Any) -> bool:
    metadata = _attempt_metadata(task)
    trigger_id = str(getattr(trigger, "id", ""))
    if trigger_id and trigger_id in {str(item) for item in metadata.get("trigger_ids", [])}:
        return True
    return False


def _latest_attempt_for_trigger(trigger: Any, attempts: list[Any]) -> Any | None:
    matching = [task for task in attempts if _attempt_matches_trigger(task, trigger)]
    if not matching:
        return None
    return sorted(
        matching,
        key=lambda task: getattr(task, "created_at", None) or datetime.min.replace(tzinfo=timezone.utc),
        reverse=True,
    )[0]


# The bar above the composer names each delegated task by the first line of the instruction its assistant wrote.
DELEGATION_LABEL_MAX_CHARS = 60


def _delegation_label(prompt: Any) -> str | None:
    """First non-empty line of the delegated instruction, whitespace collapsed and cut to a short label."""
    for line in str(prompt or "").splitlines():
        text = " ".join(line.split())
        if text:
            return text if len(text) <= DELEGATION_LABEL_MAX_CHARS else text[: DELEGATION_LABEL_MAX_CHARS - 1].rstrip() + "…"
    return None


def build_runtime_task_view(
    task: Any,
    *,
    include_diagnostics: bool = False,
    include_delegation: bool = False,
    include_label: bool = False,
) -> dict[str, Any]:
    metadata = _attempt_metadata(task)
    skip_reason = metadata.get("skip_reason")
    reconciliation_reason = metadata.get("reconciliation_reason") or metadata.get("restart_resume_blocker")
    attention_reason = _skip_reason_to_text(skip_reason)
    if getattr(task, "status", None) == "needs_reconciliation" or metadata.get("needs_reconciliation"):
        attention_reason = _reconciliation_reason_to_text(reconciliation_reason) or getattr(
            task, "result_summary", None
        )
    artifact = metadata.get("output_artifact") or metadata.get("artifact")
    view = {
        "task_id": str(getattr(task, "id", "")),
        "task_type": getattr(task, "task_type", None),
        "status": getattr(task, "status", None),
        "display_summary": getattr(task, "result_summary", None) or attention_reason or "",
        "attention_reason": attention_reason,
        "created_at": _dt(getattr(task, "created_at", None)),
        "started_at": _dt(getattr(task, "started_at", None)),
        "completed_at": _dt(getattr(task, "completed_at", None)),
        "artifact": artifact if isinstance(artifact, dict) else None,
    }
    if include_delegation:
        child_agent_id = getattr(task, "child_agent_id", None)
        view["child_agent_id"] = str(child_agent_id) if child_agent_id else None
        view["child_agent_name"] = getattr(task, "child_agent_name", None)
        # The instruction is shown only to the member whose conversation wrote it; the caller decides (include_label).
        view["label"] = _delegation_label(getattr(task, "prompt", None)) if include_label else None
        # The colleague's session for this task is the requester's own (the sidebar lists it as that colleague's
        # conversation); its canonical id lets the 在办 list show the task once, not again as a sidebar row.
        child_session = getattr(task, "child_session_id", None) if include_label else None
        try:
            view["child_session_id"] = str(uuid.UUID(str(child_session))) if child_session else None
        except ValueError:
            view["child_session_id"] = None
    if include_diagnostics:
        view["diagnostics"] = {
            "runtime_task_id": str(getattr(task, "id", "")),
            "skip_reason": skip_reason,
            "reconciliation_reason": reconciliation_reason,
            "trigger_ids": metadata.get("trigger_ids", []),
            "session_id": getattr(task, "child_session_id", None),
        }
    return view


def _attention_from_last_attempt(task: Any | None) -> tuple[str | None, str | None, str | None]:
    if task is None:
        return "no_recent_attempt", None, None
    status = str(getattr(task, "status", "") or "").strip()
    metadata = _attempt_metadata(task)
    skip_reason = str(metadata.get("skip_reason") or "").strip()
    reconciliation_reason = str(
        metadata.get("reconciliation_reason") or metadata.get("restart_resume_blocker") or ""
    ).strip()
    if status == "needs_reconciliation" or metadata.get("needs_reconciliation"):
        return (
            "needs_reconciliation",
            _reconciliation_reason_to_text(reconciliation_reason) or getattr(task, "result_summary", None),
            "inspect_reconciliation",
        )
    if status == "skipped" and skip_reason in {
        "no_model",
        "model_not_found",
        "primary_model_unavailable",
        "model_pin_not_found",
    }:
        return "missing_model", _skip_reason_to_text(skip_reason), "configure_model"
    if status == "skipped" and skip_reason == "plan_required":
        return "waiting_approval", "Review the current routine authorization before running it.", "review_wake_plan"
    if status == "skipped":
        return "failed_recently", _skip_reason_to_text(skip_reason), "inspect_or_fix_blocker"
    if status == "failed":
        return "failed_recently", getattr(task, "result_summary", None), "request_retry"
    return None, None, None


def _one_shot_completed(trigger: Any, latest_attempt: Any, work_execution: dict | None = None) -> bool:
    """A consumed one-shot with a successful settled attempt is terminal.

    The daemon disables a ``once`` trigger at successful settlement, so
    ``is_enabled=False`` alone cannot distinguish a user pause from a finished
    one-shot. Completion is decided by the authorized attempt evidence (a
    matching RuntimeTask settled ``completed``), never by ``fire_count``.
    """

    if str(getattr(trigger, "type", "") or "").strip().lower() != "once":
        return False
    if bool(getattr(trigger, "is_enabled", True)):
        return False
    if latest_attempt is None:
        return False
    if work_execution is not None and work_execution.get("status") != "completed":
        return False
    return str(getattr(latest_attempt, "status", "") or "").strip() == "completed"


def build_trigger_view(
    trigger: Any,
    *,
    attempts: list[Any] | None = None,
    include_diagnostics: bool = False,
    now: datetime | None = None,
    work_executions: dict | None = None,
) -> dict[str, Any]:
    now = now or datetime.now(timezone.utc)
    attempts = attempts or []
    cfg = _config(trigger)
    display_kind = _trigger_class(trigger)
    latest_attempt = _latest_attempt_for_trigger(trigger, attempts)
    work_execution = (work_executions or {}).get(str(latest_attempt.id)) if latest_attempt is not None else None

    # User-facing title: name/reason only. Falling back to the machine kind
    # code here leaked raw codes into client DOM; clients render their own
    # localized kind label when the title is empty.
    display_title = str(getattr(trigger, "reason", "") or "").strip() or str(getattr(trigger, "name", "") or "").strip()
    attention_state = "active"
    attention_reason = None
    next_action = None

    expires_at = _parse_datetime(getattr(trigger, "expires_at", None) or cfg.get("expires_at"))
    backoff_until = _parse_datetime(cfg.get("backoff_until"))
    max_fires = getattr(trigger, "max_fires", None) or cfg.get("max_fires")
    fire_count = int(getattr(trigger, "fire_count", 0) or 0)

    if str(cfg.get("authority_state") or "").strip().lower() == "quarantined":
        attention_state = "authority_revoked"
        attention_reason = "Trigger authority was revoked and must be reclaimed by the current responsible person."
        next_action = "reclaim_trigger_authority"
    elif _one_shot_completed(trigger, latest_attempt, work_execution):
        attention_state = "completed"
        attention_reason = "This one-shot wake ran and completed successfully."
    elif not bool(getattr(trigger, "is_enabled", True)):
        attention_state = "paused"
        attention_reason = "Autonomous wake is paused."
        next_action = "resume_wake_policy"
    elif expires_at and now >= expires_at:
        attention_state = "expired"
        attention_reason = "This wake policy has expired."
    elif max_fires is not None and fire_count >= int(max_fires):
        attention_state = "max_fires_reached"
        attention_reason = "This wake policy reached its run limit."
    elif backoff_until and now < backoff_until:
        attention_state = "backoff_active"
        attention_reason = f"Waiting to retry after a recent failure until {backoff_until.isoformat()}."
        next_action = "request_retry"
    else:
        attempt_state, attempt_reason, attempt_action = _attention_from_last_attempt(latest_attempt)
        if attempt_state in {"missing_model", "failed_recently", "needs_reconciliation", "waiting_approval"}:
            attention_state = attempt_state
            attention_reason = attempt_reason
            next_action = attempt_action

    view = {
        "id": str(getattr(trigger, "id", "")),
        "display_kind": display_kind,
        "display_title": display_title,
        "display_schedule": _schedule_text(trigger),
        "schedule": _schedule_structure(trigger),
        "attention_state": attention_state,
        "attention_reason": attention_reason,
        "next_action": next_action,
        "last_attempt": build_runtime_task_view(latest_attempt, include_diagnostics=include_diagnostics)
        if latest_attempt is not None
        else None,
        "last_artifact": None,
    }
    if view["last_attempt"] and view["last_attempt"].get("artifact"):
        view["last_artifact"] = view["last_attempt"]["artifact"]
    if view["last_attempt"] and work_execution is not None:
        view["last_attempt"]["work_execution"] = work_execution
    if include_diagnostics:
        view["diagnostics"] = {
            "trigger_class": display_kind,
            "lifecycle_state": attention_state,
            "blocked_reason": attention_reason,
            "backoff_until": backoff_until.isoformat() if backoff_until else None,
            "failure_count": cfg.get("failure_count"),
            "runtime_options_summary": {
                "has_context_from": bool(cfg.get("context_from")),
                "has_model_pin": bool(cfg.get("model_id")),
                "has_toolset": bool(cfg.get("toolset") or cfg.get("allowed_tool_names")),
                "has_workdir": bool(cfg.get("workdir")),
            },
            "config": cfg,
        }
    return view


def _finding(severity: str, category: str, message: str, recommendation: str, **evidence: Any) -> dict[str, Any]:
    return {
        "severity": severity,
        "category": category,
        "message": message,
        "recommendation": recommendation,
        "evidence": evidence,
    }


def build_agent_findings(triggers: list[Any], attempts: list[Any], *, work_executions: dict | None = None) -> list[dict[str, Any]]:
    findings: list[dict[str, Any]] = []
    for trigger in triggers:
        view = build_trigger_view(trigger, attempts=attempts, work_executions=work_executions)
        if view["attention_state"] in {"missing_model", "failed_recently", "backoff_active", "needs_reconciliation"}:
            findings.append(
                _finding(
                    "warning",
                    f"trigger_{view['attention_state']}",
                    f"Trigger '{getattr(trigger, 'name', '')}' needs attention: {view.get('attention_reason') or view['attention_state']}.",
                    "Open trigger diagnostics and resolve the blocker before relying on this wake policy.",
                    trigger_id=str(getattr(trigger, "id", "")),
                )
            )
    return findings


async def _query_agent_runtime_tasks(
    db: AsyncSession,
    *,
    agent_id: uuid.UUID,
    lookback_hours: int = 24,
    task_type: str | None = None,
    status: str | None = None,
    limit: int = 100,
    root_user_id: uuid.UUID | None = None,
    root_session_id: str | None = None,
) -> list[RuntimeTask]:
    cutoff = datetime.now(timezone.utc) - timedelta(hours=lookback_hours)
    stmt = (
        select(RuntimeTask)
        .where(RuntimeTask.parent_agent_id == agent_id, RuntimeTask.created_at >= cutoff)
        .order_by(RuntimeTask.created_at.desc())
        .limit(limit)
    )
    if task_type:
        stmt = stmt.where(RuntimeTask.task_type == task_type)
    else:
        stmt = stmt.where(RuntimeTask.task_type.in_(("trigger", "heartbeat", "delegation")))
    if status:
        # One status, or a comma list ("pending,running") for the work still in hand.
        stmt = stmt.where(RuntimeTask.status.in_([item.strip() for item in status.split(",") if item.strip()]))
    if root_user_id is not None:
        stmt = stmt.where(RuntimeTask.root_user_id == root_user_id)
    if root_session_id is not None:
        # Narrow in SQL so the limit counts this conversation's tasks, not newer ones of other conversations that the
        # authority check below would drop. An empty column stays for that check: it falls back to task metadata.
        stmt = stmt.where(or_(RuntimeTask.root_session_id == root_session_id, RuntimeTask.root_session_id.is_(None),
            RuntimeTask.root_session_id == ""))
    result = await db.execute(stmt)
    return list(result.scalars().all())


async def build_agent_autonomy_overview(
    *,
    db: AsyncSession,
    agent: Any,
    lookback_hours: int = 24,
    include_diagnostics: bool = False,
    principal: ExecutionPrincipal | None = None,
    resource_user: Any | None = None,
    agent_access: tuple[Any, str] | None = None,
) -> dict[str, Any]:
    agent_id = getattr(agent, "id")
    trigger_result = await db.execute(
        select(AgentTrigger).where(AgentTrigger.agent_id == agent_id).order_by(AgentTrigger.created_at.desc())
    )
    triggers = list(trigger_result.scalars().all())
    if resource_user is not None and agent_access is not None:
        authorized_triggers = await filter_authorized_triggers(
            db,
            resource_user,
            agent_id=agent_id,
            triggers=triggers,
            agent_access=agent_access,
        )
        authorized_triggers = await append_trigger_authority_recovery(
            db,
            resource_user,
            agent_id=agent_id,
            triggers=triggers,
            visible=authorized_triggers,
            agent_access=agent_access,
        )
        triggers = [trigger for trigger, _decision in authorized_triggers]
    attempts = await _query_agent_runtime_tasks(
        db,
        agent_id=agent_id,
        lookback_hours=lookback_hours,
        limit=100,
        root_user_id=principal.requester_user_id if principal is not None else None,
    )
    if principal is not None:
        attempts = [
            task
            for task in attempts
            if authorize_runtime_task_record(
                {
                    "task_id": task.id.hex,
                    "task_type": task.task_type,
                    "tenant_id": str(task.tenant_id) if task.tenant_id else None,
                    "parent_agent_id": str(task.parent_agent_id) if task.parent_agent_id else None,
                    "root_user_id": str(task.root_user_id) if task.root_user_id else None,
                    "root_session_id": task.root_session_id,
                    "delegation_chain": list(task.delegation_chain_json or []),
                    "metadata": task.metadata_json or {},
                },
                principal=principal,
                action="api_overview",
                require_root_session=False,
            ).allowed
        ]
    from app.services.trigger_work_view import read_trigger_work

    work_executions = {}
    for task in attempts:
        work = await read_trigger_work(db, wrapper=task, user=resource_user)
        if work is not None:
            work_executions[str(task.id)] = work
    findings = build_agent_findings(triggers, attempts, work_executions=work_executions)
    return {
        "agent_id": str(agent_id),
        "lookback_hours": lookback_hours,
        "totals": {
            "triggers": len(triggers),
            "recent_attempts": len(attempts),
            "findings": len(findings),
        },
        "triggers": [
            build_trigger_view(
                trigger,
                attempts=attempts,
                include_diagnostics=include_diagnostics,
                work_executions=work_executions,
            )
            for trigger in triggers
        ],
        "recent_attempts": [
            {**build_runtime_task_view(task, include_diagnostics=include_diagnostics),
                **({"work_execution": work_executions[str(task.id)]} if str(task.id) in work_executions else {})}
            for task in attempts[:50]
        ],
        "findings": findings,
    }


async def list_agent_runtime_task_views(
    *,
    db: AsyncSession,
    agent_id: uuid.UUID,
    task_type: str | None = None,
    trigger_id: str | None = None,
    status: str | None = None,
    limit: int = 50,
    include_diagnostics: bool = False,
    principal: ExecutionPrincipal,
    allow_operator_override: bool = False,
    operator_user_id: uuid.UUID | None = None,
    operator_reason: str | None = None,
) -> list[dict[str, Any]]:
    tasks = await _query_agent_runtime_tasks(
        db,
        agent_id=agent_id,
        task_type=task_type,
        status=status,
        limit=max(limit, 1),
        lookback_hours=720,
        root_user_id=None if allow_operator_override else principal.requester_user_id,
        root_session_id=None if allow_operator_override else principal.root_session_id,
    )
    filtered: list[Any] = []
    for task in tasks:
        record = {
            "task_id": task.id.hex,
            "task_type": task.task_type,
            "tenant_id": str(task.tenant_id) if task.tenant_id else None,
            "parent_agent_id": str(task.parent_agent_id) if task.parent_agent_id else None,
            "root_user_id": str(task.root_user_id) if task.root_user_id else None,
            "root_session_id": task.root_session_id,
            "delegation_chain": list(task.delegation_chain_json or []),
            "metadata": task.metadata_json or {},
        }
        authority = authorize_runtime_task_record(
            record,
            principal=principal,
            action="api_list",
            allow_operator_override=allow_operator_override,
            operator_user_id=operator_user_id,
            operator_reason=operator_reason,
            require_root_session=principal.root_session_id is not None,
        )
        if not authority.allowed:
            continue
        metadata = _attempt_metadata(task)
        if trigger_id and trigger_id not in {str(item) for item in metadata.get("trigger_ids", [])}:
            continue
        filtered.append(task)
        if len(filtered) >= limit:
            break
    requester = principal.requester_user_id
    return [
        build_runtime_task_view(
            task,
            include_diagnostics=include_diagnostics,
            include_delegation=task.task_type == "delegation",
            include_label=task.task_type == "delegation" and requester is not None and task.root_user_id == requester,
        )
        for task in filtered
    ]


def build_artifact_view(payload: dict[str, Any], *, include_diagnostics: bool = False) -> dict[str, Any]:
    triggers = payload.get("triggers") if isinstance(payload.get("triggers"), list) else []
    trigger_names = [str(item.get("name") or "").strip() for item in triggers if isinstance(item, dict)]
    final_reply = str(payload.get("final_reply") or "")
    first_line = next((line.strip() for line in final_reply.splitlines() if line.strip()), "")
    view = {
        "title": trigger_names[0] if trigger_names else "Trigger output",
        "created_at": payload.get("created_at"),
        "summary": first_line[:240],
        "final_reply": final_reply,
    }
    if include_diagnostics:
        view["diagnostics"] = {
            "schema": payload.get("schema"),
            "runtime_task_id": payload.get("runtime_task_id"),
            "trigger_ids": [item.get("id") for item in triggers if isinstance(item, dict)],
            "trigger_classes": [item.get("trigger_class") for item in triggers if isinstance(item, dict)],
        }
    return view


async def read_agent_trigger_artifact_view(
    *,
    agent_id: uuid.UUID,
    runtime_task_id: str,
    include_diagnostics: bool = False,
) -> dict[str, Any] | None:
    from app.services.trigger_artifacts import trigger_output_artifact_ref

    artifact = trigger_output_artifact_ref(runtime_task_id)
    if artifact is None:
        return None
    agent_root = (Path(get_settings().AGENT_DATA_DIR) / str(agent_id)).resolve()
    artifact_path = (agent_root / artifact["path"]).resolve()
    try:
        artifact_path.relative_to(agent_root)
    except ValueError:
        return None
    if not artifact_path.exists() or not artifact_path.is_file():
        return None
    try:
        payload = json.loads(artifact_path.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError):
        return None
    try:
        canonical_task_id = uuid.UUID(str(runtime_task_id)).hex
    except (TypeError, ValueError, AttributeError):
        return None
    if (
        not isinstance(payload, dict)
        or payload.get("schema") != "trigger_output_artifact.v1"
        or str(payload.get("runtime_task_id") or "") != canonical_task_id
        or str(payload.get("agent_id") or "") != str(agent_id)
    ):
        return None
    view = build_artifact_view(payload, include_diagnostics=include_diagnostics)
    if include_diagnostics:
        view.setdefault("diagnostics", {})["path"] = artifact_path.relative_to(agent_root).as_posix()
    return view
