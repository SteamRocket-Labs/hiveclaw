"""Local Agent Channel service.

This layer turns a bound local bridge connection into an IM-like channel:
browser/A2A messages are durably queued, the local runner consumes them over
WebSocket or fallback poll, and runner events are replayable through Hive
ChatSession plus local channel event rows.
"""

from __future__ import annotations

import hashlib
import json
import secrets
import uuid
from datetime import timedelta
from typing import Any, Literal

from fastapi import HTTPException, status
from jose import JWTError, jwt
from sqlalchemy import and_, case, func, or_, select, update
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.exc import SQLAlchemyError

from app.config import get_settings
from app.core.execution_context import ExecutionPrincipal
from app.core.resource_authority import normalize_workspace_resource_path
from app.database import enter_rls_bypass, pin_rls_tenant_context
from app.models.agent import Agent
from app.models.audit import ApprovalRequest, AuditLog, ChatMessage
from app.models.capability_policy import CapabilityPolicy
from app.models.chat_session import ChatSession
from app.models.invocation_span import InvocationSpan
from app.models.local_agent_channel import (
    LocalAgentCapabilitySnapshot,
    LocalAgentChannel,
    LocalAgentChannelEvent,
    LocalAgentChannelMessage,
    LocalAgentChannelSession,
    LocalAgentChannelWsTicket,
)
from app.models.local_bridge import LocalAgentBridgeConnection
from app.models.runtime_notification_outbox import RuntimeNotificationOutbox
from app.models.tenant import Tenant
from app.models.user import User
from app.services.chat_artifact_delivery import create_or_bind_chat_session
from app.services.local_agent_protocol import (
    build_execution_receipt,
    build_signed_capability_snapshot,
    effective_local_capabilities,
    verify_capability_snapshot,
)
from app.services.local_bridge_service import (
    BridgeAuthContext,
    EffectiveLocalAgentPolicy,
    hash_secret,
    require_local_agent_capability_policy,
    select_effective_capability_policy,
    utcnow,
)
from app.services.runtime_notification_outbox import (
    CompletionNotification,
    enqueue_completion_notification,
)

WS_TICKET_PREFIX = "hbt_"
BROWSER_WS_TICKET_PREFIX = "hbwt_"
DEFAULT_WS_TICKET_SECONDS = 60
DEFAULT_BROWSER_WS_TICKET_SECONDS = 60
DEFAULT_CAPABILITY_SNAPSHOT_SECONDS = 24 * 60 * 60
DEFAULT_DELIVERY_LEASE_SECONDS = 60
DEFAULT_DELIVERY_ACTIVITY_LEASE_SECONDS = 5 * 60
DEFAULT_MAX_DELIVERY_ATTEMPTS = 5
DELIVERY_RECONCILIATION_ERROR = "Local Agent delivery exhausted automatic retries and requires manual reconciliation."

LOCAL_CAPABILITY_SCOPE_REQUIREMENTS: dict[str, frozenset[str]] = {
    "execute": frozenset({"local_agent:receive", "local_agent:report"}),
    "event_stream": frozenset({"local_agent:send"}),
    "result_report": frozenset({"local_agent:report"}),
    "file_download": frozenset({"local_agent:receive"}),
    "file_upload": frozenset({"local_agent:report"}),
}

CANONICAL_HIVE_CONNECT_CAPABILITY_ALIASES: dict[str, frozenset[str]] = {
    "im": frozenset({"result_report"}),
    "streaming": frozenset({"event_stream"}),
    "attachments": frozenset({"file_upload"}),
}

settings = get_settings()
MAX_DELIVERY_ATTEMPTS = max(
    1,
    int(getattr(settings, "LOCAL_AGENT_DELIVERY_MAX_ATTEMPTS", DEFAULT_MAX_DELIVERY_ATTEMPTS)),
)


def local_capability_signing_secret() -> str:
    """Derive a purpose-separated signing secret from the server secret."""

    raw = f"{settings.JWT_SECRET_KEY}:hive.local-capability-snapshot.v1"
    return hashlib.sha256(raw.encode("utf-8")).hexdigest()


def capability_snapshot_payload(snapshot: LocalAgentCapabilitySnapshot) -> dict[str, Any]:
    return {
        "schema": "hive.local_capability_snapshot.v1",
        "issuer": snapshot.issuer,
        "subject_agent_id": str(snapshot.subject_agent_id),
        "tenant_id": str(snapshot.tenant_id),
        "scopes": list(snapshot.effective_capabilities_json or []),
        "issued_at": snapshot.issued_at.isoformat(),
        "expires_at": snapshot.expires_at.isoformat(),
        "version": snapshot.version,
        "snapshot_hash": snapshot.snapshot_hash,
        "signature": snapshot.signature,
    }


def _canonical_hash(value: Any) -> str:
    encoded = json.dumps(
        value,
        ensure_ascii=False,
        sort_keys=True,
        separators=(",", ":"),
        default=str,
    ).encode("utf-8")
    return hashlib.sha256(encoded).hexdigest()


def _reported_capability_names(capabilities: dict[str, Any] | None) -> tuple[str, ...]:
    payload = dict(capabilities or {})
    reported = {
        str(name).strip()
        for name, enabled in payload.items()
        if name in LOCAL_CAPABILITY_SCOPE_REQUIREMENTS and enabled is True
    }
    for alias, mapped_capabilities in CANONICAL_HIVE_CONNECT_CAPABILITY_ALIASES.items():
        if payload.get(alias) is True:
            reported.update(mapped_capabilities)
    runner = payload.get("runner")
    if runner is True or (isinstance(runner, str) and runner.strip()):
        reported.add("execute")
    nested = payload.get("capabilities")
    if isinstance(nested, list):
        reported.update(
            str(name).strip() for name in nested if str(name).strip() in LOCAL_CAPABILITY_SCOPE_REQUIREMENTS
        )
    return tuple(sorted(reported))


def _server_capability_names(context: BridgeAuthContext) -> tuple[str, ...]:
    scopes = set(context.scopes or ())
    return tuple(
        sorted(
            capability
            for capability, requirements in LOCAL_CAPABILITY_SCOPE_REQUIREMENTS.items()
            if requirements.issubset(scopes)
        )
    )


def _receipt_for_message(
    message: LocalAgentChannelMessage,
    *,
    result_refs: list[str] | None = None,
    receipt_status: str | None = None,
) -> dict[str, Any] | None:
    request_hash = str(getattr(message, "request_hash", None) or "")
    snapshot_hash = str(getattr(message, "capability_snapshot_hash", None) or "")
    replay_key = str(getattr(message, "replay_key", None) or "")
    trace_id = str(getattr(message, "receipt_trace_id", None) or "")
    span_id = str(getattr(message, "receipt_span_id", None) or "")
    if not all((request_hash, snapshot_hash, replay_key, trace_id, span_id)):
        return None
    metadata = dict(getattr(message, "metadata_json", None) or {})
    stored = metadata.get("execution_receipt")
    stored_result_refs = (list(stored.get("result_refs") or [])
        if isinstance(stored, dict) and getattr(message, "status", None) in {"completed", "failed"} else [])
    return build_execution_receipt(
        request_hash=request_hash,
        capability_snapshot_hash=snapshot_hash,
        result_refs=result_refs if result_refs is not None else stored_result_refs,
        status=str(receipt_status or getattr(message, "status", "pending")),
        replay_key=replay_key,
        trace_id=trace_id,
        span_id=span_id,
    )


def _generate_ws_ticket() -> str:
    return f"{WS_TICKET_PREFIX}{secrets.token_urlsafe(32)}"


def _parse_ws_ticket(ticket: str) -> str:
    normalized = (ticket or "").strip()
    if not normalized.startswith(WS_TICKET_PREFIX):
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Invalid local agent channel ticket")
    return normalized


def _parse_browser_ws_ticket(ticket: str) -> str:
    normalized = (ticket or "").strip()
    if not normalized.startswith(BROWSER_WS_TICKET_PREFIX):
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Invalid local agent browser ticket")
    return normalized[len(BROWSER_WS_TICKET_PREFIX) :]


def _require_scope(context: BridgeAuthContext, *accepted_scopes: str) -> None:
    scopes = set(context.scopes or ())
    if not scopes.intersection(accepted_scopes):
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN, detail="Bridge token lacks local agent channel scope"
        )


def _uuid(value: str | uuid.UUID) -> uuid.UUID:
    return value if isinstance(value, uuid.UUID) else uuid.UUID(str(value))


def _a2a_local_delegation(metadata: dict[str, Any] | None) -> bool:
    value = dict(metadata or {})
    return value.get("source") == "a2a" and value.get("execution_target") == "local_agent"


def _a2a_authority_conflict() -> HTTPException:
    return HTTPException(
        status_code=status.HTTP_409_CONFLICT,
        detail="A2A Local Agent source authority is missing or no longer matches the parent session",
    )


async def _validated_a2a_source_route(
    db: AsyncSession,
    *,
    tenant_id: uuid.UUID,
    sender_agent_id: uuid.UUID | None,
    sender_user_id: uuid.UUID | None,
    target_agent_id: uuid.UUID | None,
    target_owner_user_id: uuid.UUID,
    metadata: dict[str, Any],
) -> tuple[ChatSession, ExecutionPrincipal]:
    """Resolve the exact source mailbox from server-issued delegation evidence."""

    if sender_agent_id is None or sender_user_id is None or target_agent_id is None:
        raise _a2a_authority_conflict()
    try:
        principal = ExecutionPrincipal.from_evidence(metadata.get("execution_principal"))
        if principal is None or principal.requester_user_id is None or principal.root_session_id is None:
            raise ValueError("incomplete execution principal")
        principal.assert_scope(tenant_id=tenant_id, source_agent_id=sender_agent_id)
        parent_session_id = uuid.UUID(str(principal.root_session_id))
        if str(metadata.get("parent_session_id") or "") != str(parent_session_id):
            raise ValueError("parent session drift")
        if str(metadata.get("sender_agent_id") or "") != str(sender_agent_id):
            raise ValueError("sender Agent drift")
        if str(metadata.get("target_agent_id") or "") != str(target_agent_id):
            raise ValueError("target Agent drift")
        if str(metadata.get("target_owner_user_id") or "") != str(target_owner_user_id):
            raise ValueError("target owner drift")
        if principal.requester_user_id != sender_user_id:
            raise ValueError("requester drift")
    except (KeyError, TypeError, ValueError, AttributeError) as exc:
        raise _a2a_authority_conflict() from exc

    parent_session = (
        await db.execute(
            select(ChatSession).where(
                ChatSession.id == parent_session_id,
                ChatSession.tenant_id == tenant_id,
                ChatSession.agent_id == sender_agent_id,
                ChatSession.user_id == principal.requester_user_id,
            )
        )
    ).scalar_one_or_none()
    if parent_session is None:
        raise _a2a_authority_conflict()
    return parent_session, principal


def _event_payload(event: LocalAgentChannelEvent) -> dict[str, Any]:
    return {
        "id": str(event.id),
        "sequence": int(getattr(event, "sequence", 0) or 0),
        "session_id": str(event.session_id),
        "message_id": str(event.message_id) if event.message_id else None,
        "direction": event.direction,
        "type": event.event_type,
        "payload": dict(event.payload_json or {}),
        "created_at": event.created_at.isoformat() if event.created_at else None,
    }


def _message_payload(message: LocalAgentChannelMessage) -> dict[str, Any]:
    payload = {
        "id": str(message.id),
        "session_id": str(message.session_id),
        "owner_user_id": str(message.owner_user_id),
        "source_agent_id": str(message.source_agent_id) if message.source_agent_id else None,
        "tenant_id": str(message.tenant_id) if message.tenant_id else None,
        "direction": message.direction,
        "content": message.content,
        "attachments": list(message.attachments_json or []),
        "metadata": dict(message.metadata_json or {}),
        "idempotency_key": str(getattr(message, "idempotency_key", "") or ""),
        "request_hash": getattr(message, "request_hash", None),
        "capability_snapshot_hash": getattr(message, "capability_snapshot_hash", None),
        "replay_key": str(getattr(message, "replay_key", "") or ""),
        "approval_id": str(message.approval_id) if getattr(message, "approval_id", None) else None,
        "status": message.status,
        "delivery_attempt_count": int(getattr(message, "delivery_attempt_count", 0) or 0),
        "delivery_lease_expires_at": (
            message.delivery_lease_expires_at.isoformat()
            if getattr(message, "delivery_lease_expires_at", None)
            else None
        ),
        "result": message.result,
        "created_at": message.created_at.isoformat() if message.created_at else None,
        "delivered_at": message.delivered_at.isoformat() if message.delivered_at else None,
        "completed_at": message.completed_at.isoformat() if message.completed_at else None,
    }
    receipt = _receipt_for_message(message)
    if receipt is not None:
        payload["receipt"] = receipt
    return payload


def _session_payload(session: LocalAgentChannelSession, chat_session: ChatSession | None = None) -> dict[str, Any]:
    title = getattr(chat_session, "title", None) or "Local Agent"
    last_message_at = getattr(chat_session, "last_message_at", None)
    updated_at = last_message_at or getattr(session, "updated_at", None) or getattr(session, "created_at", None)
    return {
        "id": session.id,
        "tenant_id": getattr(session, 'tenant_id', None),
        "chat_session_id": session.chat_session_id,
        "agent_id": session.source_agent_id,
        "title": title,
        "source": session.source,
        "source_channel": getattr(chat_session, "source_channel", None) or "local_agent",
        "session_kind": getattr(chat_session, "session_kind", None) or "local_agent_channel",
        "status": session.status,
        "created_at": session.created_at,
        "updated_at": updated_at,
        "last_message_at": last_message_at,
    }


def _local_agent_external_conversation_id(
    *,
    owner_user_id: uuid.UUID,
    actor_user_id: uuid.UUID,
    source_agent_id: uuid.UUID,
    source: str,
) -> str:
    if actor_user_id == owner_user_id:
        return f"local_agent:{owner_user_id}:{source_agent_id}:{source}"
    return f"local_agent:{owner_user_id}:{source_agent_id}:{actor_user_id}:{source}"


async def create_ws_ticket(
    db: AsyncSession,
    *,
    context: BridgeAuthContext,
    ttl_seconds: int = DEFAULT_WS_TICKET_SECONDS,
) -> dict[str, Any]:
    """Create a short-lived single-use ticket for the local runner WebSocket."""

    _require_scope(context, "local_agent:connect")
    raw_ticket = _generate_ws_ticket()
    row = LocalAgentChannelWsTicket(
        tenant_id=context.tenant_id,
        user_id=context.user_id,
        connection_id=context.connection_id,
        ticket_hash=hash_secret(raw_ticket),
        scopes=list(context.scopes),
        metadata_json={"client_kind": context.client_kind, "device_name": context.device_name},
        expires_at=utcnow() + timedelta(seconds=ttl_seconds),
    )
    db.add(row)
    await db.flush()
    await db.commit()
    return {"ticket": raw_ticket, "expires_in": ttl_seconds, "single_use": True}


async def resolve_ws_ticket(
    db: AsyncSession,
    *,
    ticket: str,
    user_agent: str | None = None,
    last_seen_ip: str | None = None,
) -> BridgeAuthContext:
    """Resolve and consume a WebSocket ticket."""

    raw_ticket = _parse_ws_ticket(ticket)
    async with enter_rls_bypass(db, reason="local agent channel ws ticket lookup"):
        result = await db.execute(
            select(LocalAgentChannelWsTicket, LocalAgentBridgeConnection, User, Tenant)
            .outerjoin(
                LocalAgentBridgeConnection,
                LocalAgentBridgeConnection.id == LocalAgentChannelWsTicket.connection_id,
            )
            .outerjoin(
                User,
                and_(
                    User.id == LocalAgentChannelWsTicket.user_id,
                    User.tenant_id == LocalAgentChannelWsTicket.tenant_id,
                    User.is_active.is_(True),
                ),
            )
            .outerjoin(
                Tenant,
                and_(
                    Tenant.id == LocalAgentChannelWsTicket.tenant_id,
                    Tenant.is_active.is_(True),
                ),
            )
            .where(
                LocalAgentChannelWsTicket.ticket_hash == hash_secret(raw_ticket),
                LocalAgentChannelWsTicket.consumed_at.is_(None),
            )
            .execution_options(populate_existing=True)
        )
        resolved = result.one_or_none()
    if resolved is None:
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Invalid local agent channel ticket")
    row, connection, user, tenant = resolved
    if (
        connection is None
        or connection.status != "active"
        or connection.tenant_id != row.tenant_id
        or connection.user_id != row.user_id
    ):
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED, detail="Local agent bridge connection is inactive"
        )
    if user is None or not user.is_active or user.tenant_id != row.tenant_id or tenant is None or not tenant.is_active:
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Local agent identity is inactive")
    if connection.expires_at is None or connection.expires_at <= utcnow():
        if connection.expires_at is not None:
            connection.status = "expired"
            await db.commit()
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Local agent bridge connection has expired",
        )
    if row.expires_at <= utcnow():
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Local agent channel ticket expired")
    row.consumed_at = utcnow()
    row.metadata_json = {
        **(row.metadata_json or {}),
        "last_seen_ip": last_seen_ip,
        "user_agent": user_agent,
    }
    await pin_rls_tenant_context(db, row.tenant_id)
    await db.commit()
    return BridgeAuthContext(
        connection_id=row.connection_id,
        tenant_id=row.tenant_id,
        agent_id=connection.agent_id,
        user_id=row.user_id,
        scopes=tuple(row.scopes or []),
        client_kind=str((row.metadata_json or {}).get("client_kind") or "local_agent"),
        device_name=str((row.metadata_json or {}).get("device_name") or "Local Agent"),
    )


async def get_channel_session(
    db: AsyncSession,
    *,
    session_id: uuid.UUID,
    owner_user_id: uuid.UUID,
) -> dict[str, Any]:
    result = await db.execute(
        select(LocalAgentChannelSession).where(
            LocalAgentChannelSession.id == session_id,
            LocalAgentChannelSession.owner_user_id == owner_user_id,
        )
    )
    session = result.scalar_one_or_none()
    if session is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Local agent channel session not found")
    return _session_payload(session)


def _channel_session_business_user_id(
    session: LocalAgentChannelSession, chat_session: ChatSession | None
) -> uuid.UUID | None:
    """The private human session target of a channel row.

    ``LocalAgentChannelSession.owner_user_id`` is the host/Agent owner whose
    runner consumes work; the mirrored ``ChatSession.user_id`` is the human
    whose private business session this is. Cross-owner detection and audit
    targets use the business user; the host owner stays a separate recorded
    fact (PDEC-013).
    """

    business_user_id = getattr(chat_session, "user_id", None)
    if business_user_id is not None:
        return business_user_id
    return getattr(session, "owner_user_id", None)


async def audit_scoped_business_admin_channel_access(
    db: AsyncSession,
    *,
    access_user: Any,
    session: LocalAgentChannelSession,
    action: str,
    business_user_id: uuid.UUID | None = None,
    target_user_ids: list[uuid.UUID] | None = None,
    target_count: int | None = None,
) -> None:
    """Record one administrator business access to a managed local-agent session.

    The cross-owner target is the business session user (the mirrored
    ``ChatSession.user_id``), never the host owner alone: an administrator may
    be the host of an Agent that mirrors an employee's private session. The row
    carries both facts. Written through the request transaction exactly like
    the ChatSession lane (``session.scoped_business_admin_access``): an audit
    failure denies the access instead of silently releasing protected business
    data. Collections pass the whole cross-owner target set once instead of
    one row per session.
    """

    from app.core.permissions import SCOPED_BUSINESS_ADMIN_AUTHORITY_SOURCE
    from app.core.policy import write_audit_event

    resolved_business_user_id = business_user_id or getattr(session, "owner_user_id", None)
    details: dict[str, Any] = {
        "agent_id": str(getattr(session, "source_agent_id", "") or "") or None,
        "session_owner_user_id": str(getattr(session, "owner_user_id", "")),
        "actor_role": str(getattr(access_user, "role", "") or ""),
        "authority_source": SCOPED_BUSINESS_ADMIN_AUTHORITY_SOURCE,
        "outcome": "allowed",
    }
    if target_user_ids is not None:
        details["session_user_id"] = str(resolved_business_user_id) if len(target_user_ids) == 1 else None
        details["target_user_ids"] = [str(user_id) for user_id in target_user_ids[:50]]
        details["target_count"] = int(target_count if target_count is not None else len(target_user_ids))
    else:
        details["session_user_id"] = str(resolved_business_user_id) if resolved_business_user_id else None
    await write_audit_event(
        db,
        event_type="local_agent_channel.scoped_business_admin_access",
        severity="info",
        actor_type="user",
        actor_id=access_user.id,
        tenant_id=getattr(session, "tenant_id", None),
        action=action,
        resource_type="local_agent_channel_session",
        resource_id=session.id,
        details=details,
    )


async def get_channel_session_for_actor(
    db: AsyncSession,
    *,
    session_id: uuid.UUID,
    actor_user_id: uuid.UUID,
    access_user: Any | None = None,
    action: str = "read",
) -> tuple[dict[str, Any], uuid.UUID]:
    """Resolve a channel session visible to a browser actor.

    The channel row remains owned by the host user whose runner consumes work.
    A shared caller sees the session through its mirrored ChatSession.user_id.
    A scoped business administrator (PDEC-013) recovers the same session from
    the row's own tenant/scope without owning or mirroring it; the returned
    host owner and the real initiating actor both stay unchanged. Cross-owner
    detection uses the business session user, so an administrator who hosts an
    Agent mirroring an employee's private session is still audited against
    that employee; the audit is written through the request transaction and a
    failure denies the access.
    """

    result = await db.execute(
        select(LocalAgentChannelSession, ChatSession)
        .outerjoin(ChatSession, ChatSession.id == LocalAgentChannelSession.chat_session_id)
        .where(
            LocalAgentChannelSession.id == session_id,
            LocalAgentChannelSession.status == "active",
            or_(
                LocalAgentChannelSession.owner_user_id == actor_user_id,
                ChatSession.user_id == actor_user_id,
            ),
        )
        .limit(1)
    )
    rows = result.all()
    if not rows and access_user is not None:
        from app.core.permissions import is_scoped_business_admin

        admin_rows = (
            await db.execute(
                select(LocalAgentChannelSession, ChatSession)
                .outerjoin(ChatSession, ChatSession.id == LocalAgentChannelSession.chat_session_id)
                .where(
                    LocalAgentChannelSession.id == session_id,
                    LocalAgentChannelSession.status == "active",
                )
                .limit(1)
            )
        ).all()
        if admin_rows and is_scoped_business_admin(access_user, resource_tenant_id=admin_rows[0][0].tenant_id):
            rows = admin_rows
    if not rows:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Local agent channel session not found")
    session, chat_session = rows[0]
    if access_user is not None:
        from app.core.permissions import is_scoped_business_admin

        business_user_id = _channel_session_business_user_id(session, chat_session)
        if (
            business_user_id is not None
            and str(business_user_id) != str(access_user.id)
            and is_scoped_business_admin(access_user, resource_tenant_id=session.tenant_id)
        ):
            await audit_scoped_business_admin_channel_access(
                db,
                access_user=access_user,
                session=session,
                action=action,
                business_user_id=business_user_id,
            )
    return _session_payload(session, chat_session), session.owner_user_id


def _tenant_filter(column, tenant_id: uuid.UUID | None):
    if tenant_id is None:
        return column.is_(None)
    return column == tenant_id


def _canonical_reported_workspace_file_path(value: Any) -> str | None:
    """Accept only canonical POSIX file refs below ``workspace/``."""

    raw = str(value or "")
    if raw != raw.strip() or not raw or raw.startswith("/") or "\\" in raw:
        return None
    try:
        normalized = normalize_workspace_resource_path(raw)
    except ValueError:
        return None
    if normalized != raw or not normalized.startswith("workspace/"):
        return None
    return normalized


def _message_workspace_delivery_paths(message: LocalAgentChannelMessage) -> set[str]:
    paths: set[str] = set()
    attachments = message.attachments_json if isinstance(message.attachments_json, list) else []
    metadata = message.metadata_json if isinstance(message.metadata_json, dict) else {}
    report = metadata.get("report") if isinstance(metadata.get("report"), dict) else {}
    artifacts = report.get("artifacts") if isinstance(report.get("artifacts"), list) else []
    for item in [*attachments, *artifacts]:
        if not isinstance(item, dict):
            continue
        for key in ("path", "workspace_path"):
            path = _canonical_reported_workspace_file_path(item.get(key))
            if path is not None:
                paths.add(path)
    return paths


async def authorize_agent_channel_workspace_download(
    db: AsyncSession,
    *,
    tenant_id: uuid.UUID | None,
    owner_user_id: uuid.UUID,
    source_agent_id: uuid.UUID,
    session_id: uuid.UUID,
    path: str,
) -> str:
    """Allow only exact files attached to or reported by one channel session."""

    normalized = _canonical_reported_workspace_file_path(path)
    if normalized is None:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="File is not available for this local agent session",
        )
    messages = (
        (
            await db.execute(
                select(LocalAgentChannelMessage).where(
                    _tenant_filter(LocalAgentChannelMessage.tenant_id, tenant_id),
                    LocalAgentChannelMessage.owner_user_id == owner_user_id,
                    LocalAgentChannelMessage.source_agent_id == source_agent_id,
                    LocalAgentChannelMessage.session_id == session_id,
                )
            )
        )
        .scalars()
        .all()
    )
    if not any(normalized in _message_workspace_delivery_paths(message) for message in messages):
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="File is not available for this local agent session",
        )
    return normalized


async def list_agent_channel_sessions(
    db: AsyncSession,
    *,
    tenant_id: uuid.UUID | None,
    owner_user_id: uuid.UUID,
    actor_user_id: uuid.UUID | None = None,
    source_agent_id: uuid.UUID,
    limit: int = 50,
    access_user: Any | None = None,
) -> list[dict[str, Any]]:
    """List active local-channel sessions for one local Agent row.

    When ``actor_user_id`` is None because a scoped business administrator
    (PDEC-013) requested the managed inventory, one collection-level audit
    event records the cross-owner administrator access.
    """

    stmt = (
        select(LocalAgentChannelSession, ChatSession)
        .outerjoin(ChatSession, ChatSession.id == LocalAgentChannelSession.chat_session_id)
        .where(
            _tenant_filter(LocalAgentChannelSession.tenant_id, tenant_id),
            LocalAgentChannelSession.owner_user_id == owner_user_id,
            LocalAgentChannelSession.source_agent_id == source_agent_id,
            LocalAgentChannelSession.status == "active",
        )
        .order_by(
            ChatSession.last_message_at.desc().nulls_last(),
            LocalAgentChannelSession.created_at.desc(),
            LocalAgentChannelSession.id.desc(),
        )
        .limit(limit)
    )
    if actor_user_id is not None:
        stmt = stmt.where(ChatSession.user_id == actor_user_id)
    result = await db.execute(stmt)
    rows = result.all()
    if access_user is not None and actor_user_id is None and rows:
        from app.core.permissions import is_scoped_business_admin

        # Cross-owner detection uses each row's business session user, not the
        # shared host owner: a mixed collection is decided by the whole target
        # set, and one collection-level audit names it without per-row noise.
        cross_owner_rows = [
            row
            for row in rows
            if (business := _channel_session_business_user_id(row[0], row[1])) is not None
            and str(business) != str(access_user.id)
        ]
        if cross_owner_rows and is_scoped_business_admin(
            access_user, resource_tenant_id=cross_owner_rows[0][0].tenant_id
        ):
            target_user_ids = sorted(
                {
                    business
                    for row in cross_owner_rows
                    if (business := _channel_session_business_user_id(row[0], row[1])) is not None
                },
                key=str,
            )
            await audit_scoped_business_admin_channel_access(
                db,
                access_user=access_user,
                session=cross_owner_rows[0][0],
                action="list",
                business_user_id=target_user_ids[0] if len(target_user_ids) == 1 else None,
                target_user_ids=target_user_ids,
                target_count=len(cross_owner_rows),
            )
    return [_session_payload(session, chat_session) for session, chat_session in rows]


async def resolve_agent_channel_session(
    db: AsyncSession,
    *,
    tenant_id: uuid.UUID | None,
    owner_user_id: uuid.UUID,
    actor_user_id: uuid.UUID | None = None,
    source_agent_id: uuid.UUID,
    session_id: uuid.UUID,
    access_user: Any | None = None,
    audit_action: str = "read",
) -> dict[str, Any]:
    """Resolve either a LocalAgentChannelSession id or its mirrored ChatSession id."""

    session, chat_session = await _resolve_agent_channel_session_row(
        db,
        tenant_id=tenant_id,
        owner_user_id=owner_user_id,
        actor_user_id=actor_user_id,
        source_agent_id=source_agent_id,
        session_id=session_id,
    )
    await _audit_cross_owner_channel_access_if_admin(
        db, access_user=access_user, session=session, chat_session=chat_session, action=audit_action
    )
    return _session_payload(session, chat_session)


async def _resolve_agent_channel_session_row(
    db: AsyncSession,
    *,
    tenant_id: uuid.UUID | None,
    owner_user_id: uuid.UUID,
    actor_user_id: uuid.UUID | None = None,
    source_agent_id: uuid.UUID,
    session_id: uuid.UUID,
) -> tuple[LocalAgentChannelSession, ChatSession | None]:
    stmt = (
        select(LocalAgentChannelSession, ChatSession)
        .outerjoin(ChatSession, ChatSession.id == LocalAgentChannelSession.chat_session_id)
        .where(
            _tenant_filter(LocalAgentChannelSession.tenant_id, tenant_id),
            LocalAgentChannelSession.owner_user_id == owner_user_id,
            LocalAgentChannelSession.source_agent_id == source_agent_id,
            LocalAgentChannelSession.status == "active",
            or_(
                LocalAgentChannelSession.id == session_id,
                LocalAgentChannelSession.chat_session_id == session_id,
            ),
        )
        .limit(1)
    )
    if actor_user_id is not None:
        stmt = stmt.where(ChatSession.user_id == actor_user_id)
    result = await db.execute(stmt)
    rows = result.all()
    if not rows:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Local agent channel session not found")
    return rows[0]


async def _audit_cross_owner_channel_access_if_admin(
    db: AsyncSession,
    *,
    access_user: Any | None,
    session: LocalAgentChannelSession,
    chat_session: ChatSession | None,
    action: str,
) -> None:
    """Audit one scoped-administrator access to another user's business session.

    The cross-owner test compares the business session user (the mirrored
    ``ChatSession.user_id``) with the accessing administrator — the host owner
    alone never decides this, so an administrator hosting an Agent that mirrors
    an employee's private session is audited against that employee. The
    administrator's own sessions stay quiet and the audit goes through the
    request transaction, so a write failure denies the access.
    """

    if access_user is None:
        return
    from app.core.permissions import is_scoped_business_admin

    business_user_id = _channel_session_business_user_id(session, chat_session)
    if business_user_id is None or str(business_user_id) == str(access_user.id):
        return
    if not is_scoped_business_admin(access_user, resource_tenant_id=session.tenant_id):
        return
    await audit_scoped_business_admin_channel_access(
        db,
        access_user=access_user,
        session=session,
        action=action,
        business_user_id=business_user_id,
    )


async def archive_agent_channel_session(
    db: AsyncSession,
    *,
    tenant_id: uuid.UUID | None,
    owner_user_id: uuid.UUID,
    actor_user_id: uuid.UUID | None = None,
    source_agent_id: uuid.UUID,
    session_id: uuid.UUID,
    access_user: Any | None = None,
) -> dict[str, Any]:
    """Archive one local-channel session without deleting its replayable event history."""

    session, chat_session = await _resolve_agent_channel_session_row(
        db,
        tenant_id=tenant_id,
        owner_user_id=owner_user_id,
        actor_user_id=actor_user_id,
        source_agent_id=source_agent_id,
        session_id=session_id,
    )
    await _audit_cross_owner_channel_access_if_admin(
        db, access_user=access_user, session=session, chat_session=chat_session, action="delete"
    )
    session.status = "archived"
    if chat_session is not None:
        chat_session.listed_surface = "archived"
        if getattr(chat_session, "external_conv_id", None):
            chat_session.external_conv_id = f"{chat_session.external_conv_id}#archived:{session.id.hex[:12]}"
    await db.commit()
    return {"status": "archived"}


async def get_or_create_default_channel_session(
    db: AsyncSession,
    *,
    tenant_id: uuid.UUID | None,
    owner_user_id: uuid.UUID,
    actor_user_id: uuid.UUID | None = None,
    source_agent_id: uuid.UUID | None = None,
    title: str | None = None,
) -> dict[str, Any]:
    """Return the durable default Local Agent Channel session."""

    if source_agent_id is not None and actor_user_id is not None:
        stmt = (
            select(LocalAgentChannelSession, ChatSession)
            .outerjoin(ChatSession, ChatSession.id == LocalAgentChannelSession.chat_session_id)
            .where(
                LocalAgentChannelSession.tenant_id == tenant_id,
                LocalAgentChannelSession.owner_user_id == owner_user_id,
                LocalAgentChannelSession.source == "web",
                LocalAgentChannelSession.status == "active",
                LocalAgentChannelSession.source_agent_id == source_agent_id,
                ChatSession.user_id == actor_user_id,
            )
            .order_by(LocalAgentChannelSession.created_at.desc(), LocalAgentChannelSession.id.desc())
            .limit(1)
        )
        result = await db.execute(stmt)
        rows = result.all()
        if rows:
            existing, chat_session = rows[0]
            return _session_payload(existing, chat_session)
    else:
        stmt = select(LocalAgentChannelSession).where(
            LocalAgentChannelSession.tenant_id == tenant_id,
            LocalAgentChannelSession.owner_user_id == owner_user_id,
            LocalAgentChannelSession.source == "web",
            LocalAgentChannelSession.status == "active",
        )
        if source_agent_id is None and actor_user_id is None:
            # The user-global default gets its source_agent_id bound by the
            # first enqueue_channel_message call, so a NULL-only filter both
            # misses the dispatched original and can be shadowed by a newer
            # empty replacement this same bug created. Every session created
            # with an explicit source_agent_id also binds a chat_session_id;
            # an agent-bound session without one is exactly this user-global
            # default after its first dispatch. Prefer that bound original —
            # it holds the (possibly approved) request — then fall back to an
            # empty NULL default, newest first. The preference key must be
            # the FIRST order term: SQLAlchemy appends later order_by calls,
            # so a shared created_at timestamp would otherwise let an
            # arbitrary id decide before the preference is consulted.
            stmt = stmt.where(
                or_(
                    LocalAgentChannelSession.source_agent_id.is_(None),
                    and_(
                        LocalAgentChannelSession.source_agent_id.is_not(None),
                        LocalAgentChannelSession.chat_session_id.is_(None),
                    ),
                )
            ).order_by(
                case(
                    (
                        and_(
                            LocalAgentChannelSession.source_agent_id.is_not(None),
                            LocalAgentChannelSession.chat_session_id.is_(None),
                        ),
                        0,
                    ),
                    else_=1,
                ),
                LocalAgentChannelSession.created_at.desc(),
                LocalAgentChannelSession.id.desc(),
            )
        else:
            if source_agent_id is None:
                stmt = stmt.where(LocalAgentChannelSession.source_agent_id.is_(None))
            else:
                stmt = stmt.where(LocalAgentChannelSession.source_agent_id == source_agent_id)
            stmt = stmt.order_by(LocalAgentChannelSession.created_at.desc(), LocalAgentChannelSession.id.desc())
        stmt = stmt.limit(1)
        result = await db.execute(stmt)
        existing = result.scalar_one_or_none()
        if existing is not None:
            return _session_payload(existing)

    chat_session: ChatSession | None = None
    if source_agent_id is not None:
        actor_id = actor_user_id or owner_user_id
        external_conversation_id = _local_agent_external_conversation_id(
            owner_user_id=owner_user_id,
            actor_user_id=actor_id,
            source_agent_id=source_agent_id,
            source="web",
        )
        chat_session = await create_or_bind_chat_session(
            db=db,
            tenant_id=tenant_id,
            agent_id=source_agent_id,
            user_id=actor_id,
            runtime_source="local_agent_channel",
            actor_type="local_agent",
            external_conversation_id=external_conversation_id,
            source_channel="local_agent",
            title_seed=title or "Local Agent",
            session_kind="local_agent_channel",
            visibility_scope="direct_user",
            listed_surface="chat",
        )

    channel_session = LocalAgentChannelSession(
        tenant_id=tenant_id,
        owner_user_id=owner_user_id,
        source_agent_id=source_agent_id,
        chat_session_id=chat_session.id if chat_session else None,
        source="web",
        status="active",
    )
    db.add(channel_session)
    await db.flush()
    await db.commit()
    return _session_payload(channel_session)


async def create_browser_session_ws_ticket(
    db: AsyncSession,
    *,
    tenant_id: uuid.UUID | None,
    actor_user_id: uuid.UUID,
    session_id: uuid.UUID,
    ttl_seconds: int = DEFAULT_BROWSER_WS_TICKET_SECONDS,
    access_user: Any | None = None,
) -> dict[str, Any]:
    """Create a short-lived browser ticket for subscribing to one local-agent session."""

    _session, owner_user_id = await get_channel_session_for_actor(
        db, session_id=session_id, actor_user_id=actor_user_id, access_user=access_user, action="ws_ticket"
    )
    expires_at = utcnow() + timedelta(seconds=ttl_seconds)
    token = jwt.encode(
        {
            "sub": str(owner_user_id),
            "actor": str(actor_user_id),
            "tid": str(tenant_id) if tenant_id else None,
            "sid": str(session_id),
            "scope": "local_agent:browser_ws",
            "exp": expires_at,
        },
        settings.JWT_SECRET_KEY,
        algorithm=settings.JWT_ALGORITHM,
    )
    return {"ticket": f"{BROWSER_WS_TICKET_PREFIX}{token}", "expires_in": ttl_seconds, "single_use": False}


async def resolve_browser_session_ws_ticket(
    db: AsyncSession,
    *,
    ticket: str,
    session_id: uuid.UUID,
) -> dict[str, uuid.UUID | None]:
    """Validate a browser session ticket and return the user/session binding.

    The ticket carries both the host owner (``sub``) and the real caller
    (``actor``). Subscription consumes this resolver, so the caller's live
    authority is re-verified here: the actor must still be active and still
    hold the session (host owner, mirrored session user, or scoped business
    administrator for the ticket tenant). A demoted or offboarded actor is
    rejected even inside the ticket's short lifetime; host routing is never
    widened to borrow the host owner's own human authority.
    """

    from app.core.permissions import is_scoped_business_admin
    from app.database import enter_rls_bypass
    from app.models.user import User

    raw_token = _parse_browser_ws_ticket(ticket)
    try:
        payload = jwt.decode(raw_token, settings.JWT_SECRET_KEY, algorithms=[settings.JWT_ALGORITHM])
    except JWTError:
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Invalid local agent browser ticket")
    if payload.get("scope") != "local_agent:browser_ws" or payload.get("sid") != str(session_id):
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Local agent browser ticket scope mismatch")
    owner_user_id = uuid.UUID(str(payload["sub"]))
    tenant_id = uuid.UUID(str(payload["tid"])) if payload.get("tid") else None
    if tenant_id is not None:
        await pin_rls_tenant_context(db, tenant_id)
    channel_rows = (
        await db.execute(
            select(LocalAgentChannelSession, ChatSession)
            .outerjoin(ChatSession, ChatSession.id == LocalAgentChannelSession.chat_session_id)
            .where(
                LocalAgentChannelSession.id == session_id,
                LocalAgentChannelSession.owner_user_id == owner_user_id,
            )
            .limit(1)
        )
    ).all()
    if not channel_rows:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Local agent channel session not found")
    _channel_session, chat_session = channel_rows[0]

    actor_claim = payload.get("actor")
    if not actor_claim:
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Local agent browser ticket actor missing")
    try:
        actor_user_id = uuid.UUID(str(actor_claim))
    except ValueError as exc:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN, detail="Local agent browser ticket actor invalid"
        ) from exc

    actor: User | None = await db.get(User, actor_user_id)
    if actor is None:
        # A platform administrator's canonical row lives in their home tenant
        # and is invisible under the ticket tenant scope; re-read the live
        # identity under an audited bypass before deciding.
        async with enter_rls_bypass(
            db,
            reason="local agent browser ws ticket actor lookup",
            actor_id=str(actor_user_id),
        ) as bypass_db:
            actor = await bypass_db.get(User, actor_user_id)
    if actor is None or not bool(getattr(actor, "is_active", False)):
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Local agent browser ticket actor inactive")

    actor_is_host = actor_user_id == owner_user_id
    actor_is_mirrored_user = chat_session is not None and str(getattr(chat_session, "user_id", "")) == str(
        actor_user_id
    )
    actor_is_scoped_admin = is_scoped_business_admin(actor, resource_tenant_id=tenant_id)
    if not (actor_is_host or actor_is_mirrored_user or actor_is_scoped_admin):
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Local agent browser ticket actor no longer has access to this session",
        )
    # The scoped-administrator branch authorized this subscription whenever the
    # business session user is someone other than the actor — including an
    # actor who merely hosts the Agent. Record that cross-owner access with
    # the real actor and the real business target.
    await _audit_cross_owner_channel_access_if_admin(
        db, access_user=actor, session=_channel_session, chat_session=chat_session, action="ws_subscribe"
    )
    return {"tenant_id": tenant_id, "owner_user_id": owner_user_id, "session_id": session_id}


async def _get_active_channel(db: AsyncSession, *, context: BridgeAuthContext) -> LocalAgentChannel | None:
    result = await db.execute(
        select(LocalAgentChannel).where(
            LocalAgentChannel.connection_id == context.connection_id,
            LocalAgentChannel.tenant_id == context.tenant_id,
            LocalAgentChannel.owner_user_id == context.user_id,
        )
    )
    return result.scalar_one_or_none()


async def _agent_capability_names(
    db: AsyncSession,
    *,
    context: BridgeAuthContext,
    server_capabilities: tuple[str, ...],
) -> tuple[str, ...]:
    if context.agent_id is None:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="Local agent bridge connection is not bound to an Agent",
        )
    agent = (
        await db.execute(
            select(Agent).where(
                Agent.id == context.agent_id,
                Agent.tenant_id == context.tenant_id,
                Agent.deleted_at.is_(None),
            )
        )
    ).scalar_one_or_none()
    owner_id = (
        getattr(agent, "owner_user_id", None) or getattr(agent, "creator_id", None) if agent is not None else None
    )
    if agent is None or owner_id != context.user_id:
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Local Agent ownership mismatch")

    policies = (
        (
            await db.execute(
                select(CapabilityPolicy).execution_options(populate_existing=True).where(
                    CapabilityPolicy.tenant_id == context.tenant_id,
                    or_(CapabilityPolicy.agent_id.is_(None), CapabilityPolicy.agent_id == context.agent_id),
                    CapabilityPolicy.capability.in_(
                        tuple(f"local_agent.{capability}" for capability in server_capabilities)
                    ),
                )
            )
        )
        .scalars()
        .all()
    )
    tenant_policies = {row.capability: row for row in policies if row.agent_id is None}
    agent_policies = {row.capability: row for row in policies if row.agent_id == context.agent_id}
    allowed: list[str] = []
    for capability in server_capabilities:
        policy_name = f"local_agent.{capability}"
        policy = select_effective_capability_policy(agent_policies.get(policy_name), tenant_policies.get(policy_name))
        # The snapshot advertises supported governed capabilities. A live
        # per-action check below decides whether an invocation is immediate or
        # waits for an owner decision. Missing policy is always deny.
        if policy is None or not policy.allowed:
            continue
        allowed.append(capability)
    return tuple(sorted(allowed))


async def _effective_capability_policy(
    db: AsyncSession,
    *,
    tenant_id: uuid.UUID,
    agent_id: uuid.UUID,
    capability: str,
) -> CapabilityPolicy | EffectiveLocalAgentPolicy:
    return await require_local_agent_capability_policy(
        db,
        tenant_id=tenant_id,
        agent_id=agent_id,
        capability=capability,
    )


def _enforce_action_conditions(
    policy: CapabilityPolicy | EffectiveLocalAgentPolicy,
    *,
    source: str,
    content: str,
    attachments: list[dict[str, Any]],
) -> None:
    conditions = dict(policy.conditions or {})
    allowed_sources = conditions.get("allowed_sources")
    if isinstance(allowed_sources, list) and source not in {str(value) for value in allowed_sources}:
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Local Agent source denied by policy")
    max_content_chars = conditions.get("max_content_chars")
    if isinstance(max_content_chars, int) and max_content_chars >= 0 and len(content) > max_content_chars:
        raise HTTPException(
            status_code=status.HTTP_413_REQUEST_ENTITY_TOO_LARGE, detail="Local Agent content exceeds policy"
        )
    max_attachments = conditions.get("max_attachments")
    if isinstance(max_attachments, int) and max_attachments >= 0 and len(attachments) > max_attachments:
        raise HTTPException(
            status_code=status.HTTP_413_REQUEST_ENTITY_TOO_LARGE,
            detail="Local Agent attachments exceed policy",
        )


class _LiveCapabilityDenied(HTTPException):
    def __init__(self, capability):
        super().__init__(status_code=status.HTTP_403_FORBIDDEN,
            detail=f'Local Agent capability denied by live policy: {capability}')


async def _active_snapshot_for_context(
    db: AsyncSession,
    *,
    context: BridgeAuthContext,
    capability: str,
) -> tuple[LocalAgentChannel, LocalAgentCapabilitySnapshot]:
    from app.services.local_bridge_service import require_live_bridge_context

    context = await require_live_bridge_context(db, context, lock_connection=True)
    channel = await _get_active_channel(db, context=context)
    if channel is None:
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail="Local Agent channel is not ready")
    stmt = select(LocalAgentCapabilitySnapshot).where(
        LocalAgentCapabilitySnapshot.channel_id == channel.id,
        LocalAgentCapabilitySnapshot.tenant_id == context.tenant_id,
        LocalAgentCapabilitySnapshot.revoked_at.is_(None),
        LocalAgentCapabilitySnapshot.expires_at > utcnow(),
    )
    if context.agent_id is not None:
        stmt = stmt.where(LocalAgentCapabilitySnapshot.subject_agent_id == context.agent_id)
    snapshot = (
        await db.execute(
            stmt.order_by(
                LocalAgentCapabilitySnapshot.version.desc(),
                LocalAgentCapabilitySnapshot.issued_at.desc(),
            ).limit(1)
        )
    ).scalar_one_or_none()
    if snapshot is None or not verify_capability_snapshot(
        capability_snapshot_payload(snapshot),
        signing_secret=local_capability_signing_secret(),
    ):
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN, detail="Local Agent capability snapshot is invalid or expired"
        )
    if capability not in set(snapshot.effective_capabilities_json or []):
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail=f"Local Agent capability denied: {capability}",
        )
    live_capabilities = await _agent_capability_names(db, context=context,
        server_capabilities=_server_capability_names(context))
    if capability not in live_capabilities:
        raise _LiveCapabilityDenied(capability)
    return channel, snapshot


async def _active_snapshot_for_session(
    db: AsyncSession,
    *,
    session: LocalAgentChannelSession,
    capability: str,
) -> tuple[LocalAgentChannel, LocalAgentCapabilitySnapshot]:
    return await active_snapshot_for_agent(db, tenant_id=session.tenant_id, owner_user_id=session.owner_user_id,
        agent_id=session.source_agent_id, connection_id=getattr(session, "connection_id", None), channel_id=getattr(session, "channel_id", None),
        capability=capability)


async def active_snapshot_for_agent(db: AsyncSession, *, tenant_id, owner_user_id, agent_id,
    capability: str, connection_id=None, channel_id=None):
    """Resolve the actual host-bound executor before creating or queuing work."""
    stmt = (
        select(LocalAgentChannel, LocalAgentCapabilitySnapshot)
        .join(LocalAgentCapabilitySnapshot, LocalAgentCapabilitySnapshot.channel_id == LocalAgentChannel.id)
        .join(LocalAgentBridgeConnection, LocalAgentBridgeConnection.id == LocalAgentChannel.connection_id)
        .where(
            LocalAgentBridgeConnection.tenant_id == tenant_id,
            LocalAgentBridgeConnection.user_id == owner_user_id,
            LocalAgentBridgeConnection.status == "active",
            LocalAgentBridgeConnection.expires_at > utcnow(),
            LocalAgentChannel.tenant_id == tenant_id,
            LocalAgentChannel.owner_user_id == owner_user_id,
            LocalAgentCapabilitySnapshot.revoked_at.is_(None),
            LocalAgentCapabilitySnapshot.expires_at > utcnow(),
        )
    )
    if agent_id is not None:
        stmt = stmt.where(LocalAgentCapabilitySnapshot.subject_agent_id == agent_id)
    if connection_id is not None:
        stmt = stmt.where(LocalAgentChannel.connection_id == connection_id)
    if channel_id is not None:
        stmt = stmt.where(LocalAgentChannel.id == channel_id)
    rows = (
        await db.execute(
            stmt.order_by(
                LocalAgentCapabilitySnapshot.issued_at.desc(),
                LocalAgentCapabilitySnapshot.version.desc(),
            ).limit(1).with_for_update(of=LocalAgentBridgeConnection)
        )
    ).all()
    if not rows:
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail="No valid Local Agent capability snapshot")
    channel, snapshot = rows[0]
    if not verify_capability_snapshot(
        capability_snapshot_payload(snapshot),
        signing_secret=local_capability_signing_secret(),
    ):
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Local Agent capability snapshot is invalid")
    if capability not in set(snapshot.effective_capabilities_json or []):
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail=f"Local Agent capability denied: {capability}",
        )
    return channel, snapshot


async def _allocate_event_sequence(db: AsyncSession, *, session_id: uuid.UUID) -> int:
    if not isinstance(db, AsyncSession):
        return uuid.uuid4().int & ((1 << 63) - 1)
    bind = db.get_bind()
    if getattr(getattr(bind, "dialect", None), "name", "") == "postgresql":
        lock_key = int.from_bytes(session_id.bytes[:8], byteorder="big", signed=True)
        await db.execute(select(func.pg_advisory_xact_lock(lock_key)))
    result = await db.execute(
        select(func.coalesce(func.max(LocalAgentChannelEvent.sequence), 0) + 1).where(
            LocalAgentChannelEvent.session_id == session_id
        )
    )
    return int(result.scalar_one())


def _result_refs(artifacts: list[dict[str, Any]] | None) -> list[str]:
    refs: list[str] = []
    for artifact in artifacts or []:
        if not isinstance(artifact, dict):
            continue
        for key in ("source_ref", "uri", "path", "id"):
            value = str(artifact.get(key) or "").strip()
            if value:
                refs.append(value)
                break
    return list(dict.fromkeys(refs))


async def _enqueue_a2a_source_delivery(
    db: AsyncSession,
    *,
    message: LocalAgentChannelMessage,
    source_route: tuple[ChatSession, ExecutionPrincipal] | None,
    terminal_status: str,
    output: str,
    artifacts: list[dict[str, Any]],
) -> dict[str, Any] | None:
    """Durably queue a local delegation result for its exact source session."""

    if source_route is None:
        return None
    parent_session, principal = source_route
    disposition = await _find_work_disposition(db, message)
    metadata = dict(message.metadata_json or {})
    receipt = _receipt_for_message(message)
    summary = str(output or "").strip()
    if not summary:
        summary = (
            "The Local Agent delegation failed without a result payload."
            if terminal_status == "failed"
            else "The Local Agent delegation completed without a result payload."
            if terminal_status == "completed"
            else f"The Local Agent reported {terminal_status} without a result payload."
        )
    notification = CompletionNotification(
        tenant_id=message.tenant_id,
        source_kind="a2a_delegation",
        source_run_id=str(message.id),
        parent_session_id=parent_session.id,
        parent_agent_id=message.sender_agent_id,
        parent_user_id=parent_session.user_id,
        terminal_status=terminal_status,
        task_type="a2a_local_delegation",
        summary=summary,
        root_runtime_task_id=principal.root_runtime_task_id,
        child_agent_name=str(metadata.get("target_agent_name") or "").strip() or None,
        delivery_mode="session_projection" if disposition else "parent_continuation",
        artifacts=list(artifacts),
        metadata={
            **({"local_work_disposition": disposition} if disposition else {}),
            "approval": await _approval_decision(db, message),
            "execution_target": "local_agent",
            "local_agent_message_id": str(message.id),
            "local_agent_channel_session_id": str(message.session_id),
            "parent_session_id": str(parent_session.id),
            "parent_agent_id": str(message.sender_agent_id),
            "from_agent_id": str(message.sender_agent_id),
            "from_agent": metadata.get("sender_agent_name"),
            "to_agent": str(message.source_agent_id),
            "to_agent_name": metadata.get("target_agent_name"),
            "expected_output": metadata.get("expected_output"),
            "ledger_todo_id": metadata.get("ledger_todo_id"),
            "budget_run_id": metadata.get("budget_run_id"),
            "root_runtime_task_id": principal.root_runtime_task_id,
            "trace_id": (receipt or {}).get("trace_id"),
        },
        payload_rank=100,
    )
    notification_id = await enqueue_completion_notification(db, notification)
    source_delivery = {
        "status": "queued",
        "notification_id": str(notification_id),
    }
    message.metadata_json = {
        **metadata,
        "source_delivery": source_delivery,
    }
    return source_delivery


async def _settle_a2a_source_delivery(
    db: AsyncSession,
    *,
    message: LocalAgentChannelMessage,
    terminal_status: str,
    output: str,
    artifacts: list[dict[str, Any]],
) -> dict | None:
    if not _a2a_local_delegation(message.metadata_json):
        return None
    try:
        async with db.begin_nested():
            route = await _validated_a2a_source_route(
                db,
                tenant_id=message.tenant_id,
                sender_agent_id=message.sender_agent_id,
                sender_user_id=message.sender_user_id,
                target_agent_id=message.source_agent_id,
                target_owner_user_id=message.owner_user_id,
                metadata=dict(message.metadata_json or {}),
            )
            delivery = await _enqueue_a2a_source_delivery(
                db,
                message=message,
                source_route=route,
                terminal_status=terminal_status,
                output=output,
                artifacts=artifacts,
            )
    except HTTPException:
        delivery = {
            "status": "needs_reconciliation",
            "reason": "original_source_authority_unavailable",
            "retryable": False,
            "recovery_action": "reconcile_original_source",
        }
    except SQLAlchemyError as exc:
        if getattr(exc, "connection_invalidated", False):
            raise
        await db.refresh(message)
        delivery = {
            "status": "needs_reconciliation",
            "reason": "source_storage_unavailable",
            "retryable": True,
            "recovery_action": "retry_original_source_return",
        }
    message.metadata_json = {**dict(message.metadata_json or {}), "source_delivery": delivery}
    origin = await _dispatch_origin(db, message)
    if _origin_matches(message, origin):
        origin.metadata_json = {
            **dict(origin.metadata_json or {}),
            "source_delivery_receipt": {
                "schema": "hive.local_source_delivery.v1",
                "message_id": str(message.id),
                "request_hash": message.request_hash,
                **delivery,
            },
        }
    return delivery


async def retry_channel_source_return(
    db: AsyncSession,
    *,
    tenant_id: uuid.UUID,
    session_id: uuid.UUID,
    message_id: uuid.UUID,
    owner_user_id: uuid.UUID,
    actor_user_id: uuid.UUID,
    request_hash: str | None,
) -> dict:
    message = await _locked_control_message(
        db,
        tenant_id=tenant_id,
        session_id=session_id,
        message_id=message_id,
        owner_user_id=owner_user_id,
        actor_user_id=actor_user_id,
        request_hash=request_hash,
    )
    disposition = await _find_work_disposition(db, message)
    unresolved_report = _unresolved_report_fact(message, await _dispatch_origin(db, message))
    if not _a2a_local_delegation(message.metadata_json) or (
        not disposition and not unresolved_report and message.status not in {"completed", "failed", "cancelled", "rejected"}
    ):
        raise HTTPException(409, detail={"code": "local_agent_source_return_not_ready"})
    terminal_status = (
        message.status if unresolved_report or message.status in {"completed", "failed", "cancelled", "rejected"} else "abandoned"
    )
    report = dict((message.metadata_json or {}).get("report") or {})
    output = (
        str(message.result or "")
        if terminal_status != "abandoned"
        else "Tracking ended by an authorized requester. External execution remains unknown."
    )
    delivery = await _settle_a2a_source_delivery(
        db,
        message=message,
        terminal_status=terminal_status,
        output=output,
        artifacts=list(report.get("artifacts") or []) if unresolved_report or message.status in {"completed", "failed"} else [],
    )
    db.add(
        AuditLog(
            tenant_id=tenant_id,
            agent_id=message.source_agent_id,
            user_id=actor_user_id,
            action="local_agent_source_return_retry",
            details={
                "message_id": str(message_id),
                "session_id": str(session_id),
                "request_hash": request_hash,
                "source_delivery": delivery,
            },
        )
    )
    await db.commit()
    return {
        "schema": "hive.local_source_return.v1",
        "message_id": str(message_id),
        "session_id": str(session_id),
        "actor_user_id": str(actor_user_id),
        "status": message.status,
        "source_delivery": delivery,
        "reexecuted": False,
    }


async def get_a2a_channel_message_status(
    db: AsyncSession,
    *,
    message_id: uuid.UUID,
    principal: ExecutionPrincipal,
    source_agent_id: uuid.UUID,
) -> dict[str, Any] | None:
    """Read one local delegation result without leaking another source session."""

    principal.assert_scope(tenant_id=principal.tenant_id, source_agent_id=source_agent_id)
    message = (
        await db.execute(
            select(LocalAgentChannelMessage).where(
                LocalAgentChannelMessage.id == message_id,
                LocalAgentChannelMessage.tenant_id == principal.tenant_id,
                LocalAgentChannelMessage.sender_agent_id == source_agent_id,
            )
        )
    ).scalar_one_or_none()
    if message is None or not _a2a_local_delegation(message.metadata_json):
        return None
    parent_session, stored_principal = await _validated_a2a_source_route(
        db,
        tenant_id=message.tenant_id,
        sender_agent_id=message.sender_agent_id,
        sender_user_id=message.sender_user_id,
        target_agent_id=message.source_agent_id,
        target_owner_user_id=message.owner_user_id,
        metadata=dict(message.metadata_json or {}),
    )
    if (
        principal.root_session_id != str(parent_session.id)
        or principal.requester_user_id != parent_session.user_id
        or str(principal.tenant_id) != str(stored_principal.tenant_id)
        or principal.source_agent_id != stored_principal.source_agent_id
        or principal.requester_user_id != stored_principal.requester_user_id
    ):
        return None

    metadata = dict(message.metadata_json or {})
    origin = await _dispatch_origin(db, message)
    unresolved_report = _unresolved_report_fact(message, origin)
    report = dict(metadata.get("report") or {})
    artifacts = report.get("artifacts")
    if not isinstance(artifacts, list) or (not unresolved_report and message.status not in {"completed", "failed"}):
        artifacts = []
    stored_delivery = dict(metadata.get("source_delivery") or {})
    notification_id: uuid.UUID | None = None
    try:
        notification_id = uuid.UUID(str(stored_delivery.get("notification_id") or ""))
    except (TypeError, ValueError, AttributeError):
        notification_id = None
    outbox = None
    if notification_id is not None:
        outbox = (
            await db.execute(
                select(RuntimeNotificationOutbox).where(
                    RuntimeNotificationOutbox.id == notification_id,
                    RuntimeNotificationOutbox.tenant_id == message.tenant_id,
                    RuntimeNotificationOutbox.source_kind == "a2a_delegation",
                    RuntimeNotificationOutbox.source_run_id == str(message.id),
                    RuntimeNotificationOutbox.parent_session_id == parent_session.id,
                    RuntimeNotificationOutbox.parent_agent_id == source_agent_id,
                    RuntimeNotificationOutbox.parent_user_id == parent_session.user_id,
                )
            )
        ).scalar_one_or_none()

    disposition = await _find_work_disposition(db, message)
    terminal = bool(disposition) or message.status in {"completed", "failed", "cancelled", "rejected"}
    if outbox is not None:
        source_delivery = {
            "status": outbox.status,
            "notification_id": str(outbox.id),
            "attempt_count": int(outbox.attempt_count or 0),
            "last_error": outbox.last_error,
            "delivered_at": outbox.delivered_at.isoformat() if outbox.delivered_at else None,
            "delivery_receipt": dict(outbox.delivery_receipt_json or {}),
        }
    elif terminal:
        source_delivery = {
            "status": "needs_reconciliation",
            "notification_id": str(notification_id) if notification_id else None,
            "last_error": "The terminal local result has no durable source-session delivery row.",
        }
    else:
        source_delivery = {"status": "not_ready", "notification_id": None}

    payload = {
        "kind": "local_agent_delegation",
        "message_id": str(message.id),
        "status": "abandoned" if disposition else message.status,
        **(
            {
                "tracking_state": "abandoned",
                "execution_state": f"reported_{message.status}"
                if message.status in {"completed", "failed"}
                else "unknown",
            }
            if disposition
            else {}
        ),
        "execution_state": _execution_state(message, origin),
        "approval": await _approval_decision(db, message),
        "terminal": terminal,
        "target_agent_id": str(message.source_agent_id),
        "target_agent": metadata.get("target_agent_name"),
        "parent_session_id": str(parent_session.id),
        "artifacts": artifacts,
        "receipt": dict(origin.metadata_json["execution_receipt"]) if unresolved_report else _receipt_for_message(message),
        "source_delivery": source_delivery,
        "retryable": not disposition
        and message.status not in {"completed", "failed", "cancelled", "rejected", "needs_reconciliation"},
        "next_action": "review_late_result"
        if disposition and message.status in {"completed", "failed"}
        else "continue_original_work"
        if disposition or message.status == "cancelled"
        else "revise_original_work"
        if message.status == "rejected"
        else "inspect_original_runner"
        if message.status == "needs_reconciliation"
        else "review_result"
        if terminal
        else "wait",
    }
    if terminal:
        payload["result"] = str(message.result or "")
    return payload


def _add_remote_action_span(
    db: AsyncSession,
    *,
    message: LocalAgentChannelMessage,
    session: LocalAgentChannelSession,
) -> None:
    if not isinstance(db, AsyncSession):
        return
    receipt = _receipt_for_message(message)
    db.add(
        InvocationSpan(
            tenant_id=session.tenant_id,
            agent_id=session.source_agent_id,
            user_id=message.sender_user_id,
            execution_identity_type="agent" if session.source_agent_id else "user",
            execution_identity_id=session.source_agent_id or message.sender_user_id,
            session_id=str(session.id),
            request_id=message.id,
            decision_id=f"local-capability:{message.capability_snapshot_hash}",
            input_hash=message.request_hash,
            idempotency_key=message.idempotency_key,
            side_effect_refs=[],
            trace_id=str(message.receipt_trace_id),
            span_id=str(message.receipt_span_id),
            span_type="remote_action",
            name="local_agent.execute",
            status="waiting" if message.status == "waiting_approval" else "running",
            started_at=utcnow(),
            duration_ms=0.0,
            evidence_refs=[f"local-agent-message://{message.id}"],
            truth_evidence_json=[f"local-agent-message://{message.id}"],
            metadata_json={"execution_receipt": receipt or {},
                "dispatch_protocol": "hive.local_message_leased_dispatch.v1"},
        )
    )


async def _complete_remote_action_span(
    db: AsyncSession,
    *,
    message: LocalAgentChannelMessage,
    receipt: dict[str, Any] | None,
    failed: bool,
    error: str | None = None,
    terminal_metadata: dict[str, Any] | None = None,
) -> None:
    if not isinstance(db, AsyncSession) or receipt is None:
        return
    span = (
        await db.execute(
            select(InvocationSpan).where(
                InvocationSpan.tenant_id == message.tenant_id,
                InvocationSpan.trace_id == message.receipt_trace_id,
                InvocationSpan.span_id == message.receipt_span_id,
            )
        )
    ).scalar_one_or_none()
    if span is None:
        return
    ended_at = utcnow()
    span.status = "error" if failed else "ok"
    span.ended_at = ended_at
    span.duration_ms = max(0.0, (ended_at - span.started_at).total_seconds() * 1000.0)
    span.side_effect_refs = list(receipt.get("result_refs") or [])
    span.metadata_json = {
        **dict(span.metadata_json or {}),
        "execution_receipt": receipt,
        **dict(terminal_metadata or {}),
    }
    span.error = (error or message.result) if failed else None


async def mark_channel_ready(
    db: AsyncSession,
    *,
    context: BridgeAuthContext,
    runtime_kind: str,
    capabilities: dict[str, Any] | None = None,
) -> dict[str, Any]:
    """Issue an immutable signed capability snapshot and mark the channel online."""

    from app.services.local_bridge_service import require_live_bridge_context

    context = await require_live_bridge_context(db, context)
    _require_scope(context, "local_agent:connect")
    server_capabilities = _server_capability_names(context)
    agent_capabilities = await _agent_capability_names(
        db,
        context=context,
        server_capabilities=server_capabilities,
    )
    reported_capabilities = _reported_capability_names(capabilities)
    effective_capabilities = effective_local_capabilities(
        server_capabilities=server_capabilities,
        agent_capabilities=agent_capabilities,
        reported_capabilities=reported_capabilities,
    )
    channel = await _get_active_channel(db, context=context)
    if channel is None:
        channel = LocalAgentChannel(
            tenant_id=context.tenant_id,
            owner_user_id=context.user_id,
            connection_id=context.connection_id,
        )
        db.add(channel)
    channel.runtime_kind = (runtime_kind or context.client_kind or "local_agent")[:64]
    channel.status = "online"
    channel.last_seen_at = utcnow()
    await db.flush()
    previous_version = await db.scalar(
        select(func.coalesce(func.max(LocalAgentCapabilitySnapshot.version), 0)).where(
            LocalAgentCapabilitySnapshot.channel_id == channel.id
        )
    )
    issued_at = utcnow()
    ttl_seconds = max(
        60,
        int(getattr(settings, "LOCAL_AGENT_CAPABILITY_SNAPSHOT_TTL_SECONDS", DEFAULT_CAPABILITY_SNAPSHOT_SECONDS)),
    )
    expires_at = issued_at + timedelta(seconds=ttl_seconds)
    signed = build_signed_capability_snapshot(
        signing_secret=local_capability_signing_secret(),
        issuer="hive.local-agent-channel",
        subject_agent_id=_uuid(context.agent_id),
        tenant_id=context.tenant_id,
        scopes=effective_capabilities,
        issued_at=issued_at,
        expires_at=expires_at,
        version=int(previous_version or 0) + 1,
    )
    await db.execute(
        update(LocalAgentCapabilitySnapshot)
        .where(
            LocalAgentCapabilitySnapshot.channel_id == channel.id,
            LocalAgentCapabilitySnapshot.revoked_at.is_(None),
        )
        .values(revoked_at=issued_at)
    )
    snapshot = LocalAgentCapabilitySnapshot(
        tenant_id=context.tenant_id,
        channel_id=channel.id,
        connection_id=context.connection_id,
        subject_agent_id=_uuid(context.agent_id),
        issuer=str(signed["issuer"]),
        version=int(signed["version"]),
        reported_capabilities_json=list(reported_capabilities),
        server_capabilities_json=list(server_capabilities),
        agent_capabilities_json=list(agent_capabilities),
        effective_capabilities_json=list(effective_capabilities),
        snapshot_hash=str(signed["snapshot_hash"]),
        signature=str(signed["signature"]),
        issued_at=issued_at,
        expires_at=expires_at,
    )
    db.add(snapshot)
    channel.capabilities_json = {
        "schema": "hive.local_channel_capabilities.v1",
        "reported": list(reported_capabilities),
        "effective": list(effective_capabilities),
        "snapshot_hash": snapshot.snapshot_hash,
        "snapshot_required": True,
    }
    await db.flush()
    await db.commit()
    return {
        "status": "online",
        "channel_id": str(channel.id),
        "runtime_kind": channel.runtime_kind,
        "last_seen_at": channel.last_seen_at.isoformat() if channel.last_seen_at else None,
        "snapshot_hash": snapshot.snapshot_hash,
        "signature": snapshot.signature,
        "snapshot_version": snapshot.version,
        "effective_capabilities": list(effective_capabilities),
        "expires_at": snapshot.expires_at.isoformat(),
    }


async def mark_channel_seen(db: AsyncSession, *, context: BridgeAuthContext) -> None:
    """Refresh runner presence while the channel WebSocket remains alive."""
    from app.services.local_bridge_service import require_live_bridge_context

    context = await require_live_bridge_context(db, context)
    _require_scope(context, "local_agent:connect")
    channel = await _get_active_channel(db, context=context)
    if channel is None:
        return
    channel.status = "online"
    channel.last_seen_at = utcnow()
    await db.commit()


async def mark_channel_offline(db: AsyncSession, *, context: BridgeAuthContext) -> None:
    channel = await _get_active_channel(db, context=context)
    if channel is None:
        return
    channel.status = "stale"
    channel.last_seen_at = utcnow()
    await db.commit()


async def create_channel_session(
    db: AsyncSession,
    *,
    tenant_id: uuid.UUID | None,
    owner_user_id: uuid.UUID,
    actor_user_id: uuid.UUID | None = None,
    source_agent_id: uuid.UUID | None = None,
    source: str = "web",
    title: str | None = None,
    commit: bool = True,
    reuse_existing: bool = False,
) -> dict[str, Any]:
    """Create a user-owned Local Agent Channel session.

    Direct web chat is user-scoped and may not have a cloud agent chat session.
    A2A calls can pass `source_agent_id`, which mirrors the local-side transcript
    into the target Local Agent's ChatSession while delivery stays bound to its
    host owner. Source-session completion uses the separate durable outbox path.
    Aggregate writers may set ``commit=False`` so session and first message
    become visible atomically.
    """

    chat_session: ChatSession | None = None
    if source_agent_id is not None:
        actor_id = actor_user_id or owner_user_id
        external_conversation_id = _local_agent_external_conversation_id(
            owner_user_id=owner_user_id,
            actor_user_id=actor_id,
            source_agent_id=source_agent_id,
            source=source,
        )
        if not reuse_existing:
            external_conversation_id = f"{external_conversation_id}:{uuid.uuid4()}"
        if reuse_existing and isinstance(db, AsyncSession):
            bind = db.get_bind()
            if getattr(getattr(bind, "dialect", None), "name", "") == "postgresql":
                lock_material = (
                    f"{tenant_id}:{owner_user_id}:{actor_id}:{source_agent_id}:{source}:{external_conversation_id}"
                ).encode("utf-8")
                lock_key = int.from_bytes(hashlib.sha256(lock_material).digest()[:8], byteorder="big", signed=True)
                await db.execute(select(func.pg_advisory_xact_lock(lock_key)))
        chat_session = await create_or_bind_chat_session(
            db=db,
            tenant_id=tenant_id,
            agent_id=source_agent_id,
            user_id=actor_id,
            runtime_source="local_agent_channel",
            actor_type="local_agent",
            external_conversation_id=external_conversation_id,
            source_channel="local_agent",
            title_seed=title or "Local Agent",
            session_kind="local_agent_channel",
            visibility_scope="direct_user",
            listed_surface="chat",
        )
        if reuse_existing:
            existing = (
                await db.execute(
                    select(LocalAgentChannelSession)
                    .where(
                        LocalAgentChannelSession.tenant_id == tenant_id,
                        LocalAgentChannelSession.owner_user_id == owner_user_id,
                        LocalAgentChannelSession.source_agent_id == source_agent_id,
                        LocalAgentChannelSession.chat_session_id == chat_session.id,
                        LocalAgentChannelSession.source == (source or "web")[:32],
                        LocalAgentChannelSession.status == "active",
                    )
                    .order_by(
                        LocalAgentChannelSession.created_at.desc(),
                        LocalAgentChannelSession.id.desc(),
                    )
                    .limit(1)
                )
            ).scalar_one_or_none()
            if existing is not None:
                return _session_payload(existing, chat_session)
    channel_session = LocalAgentChannelSession(
        tenant_id=tenant_id,
        owner_user_id=owner_user_id,
        source_agent_id=source_agent_id,
        chat_session_id=chat_session.id if chat_session else None,
        source=(source or "web")[:32],
        status="active",
    )
    db.add(channel_session)
    await db.flush()
    if commit:
        await db.commit()
    return {
        "id": channel_session.id,
        "chat_session_id": chat_session.id if chat_session else None,
        "source": channel_session.source,
        "status": channel_session.status,
        "created_at": channel_session.created_at,
    }


async def _request_message_approval(db: AsyncSession, *, message: LocalAgentChannelMessage,
    source: str, policy, snapshot_hash: str) -> None:
    from app.services.approval_service import approval_service

    agent = await db.get(Agent, message.source_agent_id)
    if agent is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Local Agent no longer exists")
    approval_result = await approval_service.request_approval(db, agent, action_type="local_agent.execute",
        details={
            "requested_by": str(message.sender_user_id or message.owner_user_id),
            "reason": "Owner approval is required before dispatch to the trusted local runtime.",
            # The admin page reads this code and shows its own plain-Chinese sentence; `reason` stays the audit text.
            "reason_code": "local_agent_owner_approval",
            "origin": {"type": "local_agent_channel", "session_id": str(message.session_id), "source": source},
            "local_agent_message_id": str(message.id), "request_hash": message.request_hash,
            "replay_key": message.replay_key, "attachment_count": len(message.attachments_json or []),
            "content_length": len(message.content),
            "policy_snapshot": {
                "capability": policy.capability, "tenant_id": str(message.tenant_id),
                "agent_id": str(message.source_agent_id), "requires_approval": True,
                "conditions": dict(policy.conditions or {}), "capability_snapshot_hash": snapshot_hash,
                "policy_layers": [{"id": str(p.id), "agent_id": str(p.agent_id) if p.agent_id else None,
                    "allowed": p.allowed, "requires_approval": p.requires_approval,
                    "conditions": dict(p.conditions or {})} for p in getattr(policy, "source_policies", (policy,))],
            },
        })
    message.approval_id = uuid.UUID(str(approval_result["approval_id"]))
    message.status = "waiting_approval"


async def _message_action_source(db: AsyncSession, message: LocalAgentChannelMessage) -> str:
    session = await db.get(LocalAgentChannelSession, message.session_id, populate_existing=True)
    if session is None or session.tenant_id != message.tenant_id or session.owner_user_id != message.owner_user_id:
        raise HTTPException(403, detail="Local Agent session binding is unavailable")
    return session.source


async def enqueue_channel_message(
    db: AsyncSession,
    *,
    session_id: uuid.UUID,
    owner_user_id: uuid.UUID,
    sender_user_id: uuid.UUID | None,
    sender_agent_id: uuid.UUID | None = None,
    content: str,
    attachments: list[dict[str, Any]] | None = None,
    metadata: dict[str, Any] | None = None,
    idempotency_key: str | None = None,
    commit: bool = True,
    action_source: str | None = None,
) -> dict[str, Any]:
    """Queue one governed remote action with stable idempotency and receipt identity."""

    result = await db.execute(
        select(LocalAgentChannelSession).where(
            LocalAgentChannelSession.id == session_id,
            LocalAgentChannelSession.owner_user_id == owner_user_id,
        )
    )
    session = result.scalar_one_or_none()
    if session is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Local agent channel session not found")
    clean_attachments = list(attachments or [])
    clean_metadata = {"source": session.source, **dict(metadata or {})}
    if _a2a_local_delegation(clean_metadata):
        parent_session, principal = await _validated_a2a_source_route(
            db,
            tenant_id=session.tenant_id,
            sender_agent_id=sender_agent_id,
            sender_user_id=sender_user_id,
            target_agent_id=session.source_agent_id,
            target_owner_user_id=session.owner_user_id,
            metadata=clean_metadata,
        )
        clean_metadata = {
            **clean_metadata,
            "sender_agent_id": str(sender_agent_id),
            "target_agent_id": str(session.source_agent_id),
            "target_owner_user_id": str(session.owner_user_id),
            "parent_session_id": str(parent_session.id),
            "execution_principal": principal.to_evidence(),
        }
    clean_idempotency_key = str(idempotency_key or f"local:{uuid.uuid4()}").strip()[:200]
    request_hash = _canonical_hash(
        {
            "session_id": str(session.id),
            "owner_user_id": str(session.owner_user_id),
            "sender_user_id": str(sender_user_id) if sender_user_id else None,
            "sender_agent_id": str(sender_agent_id) if sender_agent_id else None,
            "content": str(content),
            "attachments": clean_attachments,
            "metadata": clean_metadata,
        }
    )
    existing = (
        await db.execute(
            select(LocalAgentChannelMessage).where(
                LocalAgentChannelMessage.tenant_id == session.tenant_id,
                LocalAgentChannelMessage.idempotency_key == clean_idempotency_key,
            )
        )
    ).scalar_one_or_none()
    if existing is not None:
        if existing.owner_user_id != owner_user_id or existing.request_hash != request_hash:
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail="Local Agent idempotency key was reused with a different request",
            )
        return _message_payload(existing)

    snapshot_hash = "compatibility-test"
    channel = None
    snapshot = None
    execute_policy: CapabilityPolicy | EffectiveLocalAgentPolicy | None = None
    if isinstance(db, AsyncSession):
        channel, snapshot = await _active_snapshot_for_session(db, session=session, capability="execute")
        snapshot_hash = snapshot.snapshot_hash
        session.channel_id = channel.id
        session.connection_id = channel.connection_id
        if session.source_agent_id is None:
            session.source_agent_id = snapshot.subject_agent_id
        execute_policy = await _effective_capability_policy(
            db,
            tenant_id=session.tenant_id,
            agent_id=snapshot.subject_agent_id,
            capability="local_agent.execute",
        )
        _enforce_action_conditions(
            execute_policy,
            source=action_source or session.source,
            content=str(content),
            attachments=clean_attachments,
        )
    message_id = uuid.uuid4()
    replay_key = f"local:{hashlib.sha256(clean_idempotency_key.encode('utf-8')).hexdigest()}"
    trace_id = f"local-agent:{message_id}"
    span_id = f"remote-action:{message_id}"
    message = LocalAgentChannelMessage(
        id=message_id,
        tenant_id=session.tenant_id,
        owner_user_id=session.owner_user_id,
        source_agent_id=session.source_agent_id,
        session_id=session.id,
        sender_user_id=sender_user_id,
        sender_agent_id=sender_agent_id,
        direction="hive_to_local",
        content=content,
        attachments_json=clean_attachments,
        metadata_json=clean_metadata,
        idempotency_key=clean_idempotency_key,
        request_hash=request_hash,
        capability_snapshot_hash=snapshot_hash,
        replay_key=replay_key,
        receipt_trace_id=trace_id,
        receipt_span_id=span_id,
        status="waiting_approval" if execute_policy is not None and execute_policy.requires_approval else "pending",
    )
    db.add(message)
    await db.flush()
    if execute_policy is not None and execute_policy.requires_approval:
        await _request_message_approval(db, message=message, source=action_source or session.source,
            policy=execute_policy, snapshot_hash=snapshot_hash)
    _add_remote_action_span(db, message=message, session=session)
    if session.chat_session_id and session.source_agent_id:
        db.add(
            ChatMessage(
                agent_id=session.source_agent_id,
                tenant_id=session.tenant_id,
                user_id=sender_user_id,
                role="user",
                content=content,
                conversation_id=str(session.chat_session_id),
            )
        )
    event = LocalAgentChannelEvent(
        sequence=await _allocate_event_sequence(db, session_id=session.id),
        tenant_id=session.tenant_id,
        owner_user_id=session.owner_user_id,
        source_agent_id=session.source_agent_id,
        session_id=session.id,
        message_id=message.id,
        direction="hive_to_local",
        event_type="approval_required" if message.status == "waiting_approval" else "message",
        payload_json=_message_payload(message),
    )
    db.add(event)
    await db.flush()
    if commit:
        await db.commit()
    return {**_message_payload(message), "event": _event_payload(event)}


def _origin_matches(message, origin) -> bool:
    return (
        origin is not None
        and origin.tenant_id == message.tenant_id
        and origin.request_id == message.id
        and origin.session_id == str(message.session_id)
        and origin.agent_id == message.source_agent_id
        and origin.user_id == message.sender_user_id
        and origin.input_hash == message.request_hash
        and origin.trace_id == message.receipt_trace_id
        and origin.span_id == message.receipt_span_id
        and origin.span_type == "remote_action"
        and origin.name == "local_agent.execute"
    )


def _leased_dispatch_attested(message, origin) -> bool:
    metadata = origin.metadata_json if origin is not None and isinstance(origin.metadata_json, dict) else {}
    original, expected = metadata.get("execution_receipt"), _receipt_for_message(message)
    return (
        _origin_matches(message, origin)
        and metadata.get("dispatch_protocol") == "hive.local_message_leased_dispatch.v1"
        and isinstance(original, dict)
        and bool(expected)
        and all(
            original.get(key) == expected.get(key)
            for key in ("schema", "request_hash", "capability_snapshot_hash", "replay_key", "trace_id", "span_id")
        )
    )


async def _dispatch_origin(db: AsyncSession, message: LocalAgentChannelMessage) -> InvocationSpan | None:
    if not getattr(message, "receipt_trace_id", None) or not getattr(message, "receipt_span_id", None):
        return None
    return await db.scalar(
        select(InvocationSpan).where(
            InvocationSpan.tenant_id == message.tenant_id,
            InvocationSpan.request_id == message.id,
            InvocationSpan.session_id == str(message.session_id),
            InvocationSpan.trace_id == message.receipt_trace_id,
            InvocationSpan.span_id == message.receipt_span_id,
            InvocationSpan.span_type == "remote_action",
            InvocationSpan.name == "local_agent.execute",
        )
    )


def _execution_state(message, origin) -> str:
    if message.status in {"completed", "failed"}:
        return f"reported_{message.status}"
    if (
        message.status in {"pending", "waiting_approval", "cancelled", "rejected", "needs_reconciliation"}
        and int(getattr(message, "delivery_attempt_count", 0) or 0) == 0
        and getattr(message, "delivered_at", None) is None
        and _leased_dispatch_attested(message, origin)
    ):
        return "not_dispatched"
    return "unknown"


async def _require_dispatched_callback(db: AsyncSession, message: LocalAgentChannelMessage) -> None:
    if message.status in {"completed", "failed"} or int(getattr(message, "delivery_attempt_count", 0) or 0) > 0:
        return
    if _execution_state(message, await _dispatch_origin(db, message)) == "not_dispatched":
        raise HTTPException(409, detail={"code": "local_agent_request_not_dispatched"})


async def _approval_decision(db: AsyncSession, message: LocalAgentChannelMessage) -> dict | None:
    approval_id = getattr(message, "approval_id", None)
    if approval_id is None:
        return None
    approval = await db.get(ApprovalRequest, approval_id)
    if (
        approval is None
        or approval.tenant_id != message.tenant_id
        or approval.agent_id != message.source_agent_id
        or approval.action_type != "local_agent.execute"
        or str((approval.details or {}).get("local_agent_message_id")) != str(message.id)
    ):
        return {"id": str(approval_id), "status": "unavailable", "recovery_action": "reconcile_original_approval"}
    return {
        "id": str(approval.id),
        "status": approval.status,
        "execution_status": approval.execution_status,
        "resolved_by": str(approval.resolved_by) if approval.resolved_by is not None else None,
    }


def _unresolved_report_fact(message, origin) -> dict | None:
    """Only a canonical platform receipt can attest an unresolved worker report."""
    if message.status != "needs_reconciliation" or not _origin_matches(message, origin):
        return None
    metadata = dict(origin.metadata_json or {})
    fact, receipt = metadata.get("unresolved_result_report"), metadata.get("execution_receipt")
    report = (message.metadata_json or {}).get("report")
    if (not isinstance(fact, dict) or not isinstance(receipt, dict) or not isinstance(report, dict)
        or fact.get("schema") != "hive.local_unresolved_report.v1"
        or fact.get("request_hash") != message.request_hash or receipt.get("status") != "needs_reconciliation"
        or not isinstance(report.get("reported_status"), str)):
        return None
    expected = _canonical_hash({"status": report["reported_status"], "output": str(message.result or ""), "report": report})
    return fact if fact.get("report_hash") == expected else None


def _source_delivery_fact(message, origin) -> dict | None:
    metadata = origin.metadata_json if origin is not None and isinstance(origin.metadata_json, dict) else {}
    fact = metadata.get("source_delivery_receipt")
    if (
        _origin_matches(message, origin)
        and isinstance(fact, dict)
        and fact.get("schema") == "hive.local_source_delivery.v1"
        and fact.get("message_id") == str(message.id)
        and fact.get("request_hash") == message.request_hash
        and fact.get("status") in {"queued", "needs_reconciliation"}
    ):
        return {key: value for key, value in fact.items() if key not in {"schema", "message_id", "request_hash"}}
    return None


def _work_disposition(span: InvocationSpan | None, message: LocalAgentChannelMessage) -> dict | None:
    metadata = span.metadata_json if span is not None and isinstance(span.metadata_json, dict) else {}
    receipt = metadata.get("disposition")
    if (
        span is not None
        and span.id == uuid.uuid5(message.id, "work_disposition:abandon")
        and span.tenant_id == message.tenant_id
        and span.request_id == message.id
        and span.session_id == str(message.session_id)
        and span.agent_id == message.source_agent_id
        and span.user_id == (message.sender_user_id or message.owner_user_id)
        and span.span_type == "remote_control"
        and span.name == "local_agent.abandon"
        and isinstance(receipt, dict)
        and receipt.get("schema") == "hive.local_work_disposition.v1"
        and receipt.get("control_id") == str(span.id)
        and receipt.get("message_id") == str(message.id)
        and receipt.get("session_id") == str(message.session_id)
        and receipt.get("actor_user_id") == str(span.user_id)
        and receipt.get("request_hash") == message.request_hash
        and receipt.get("status") == "abandoned"
        and receipt.get("execution_state") == "unknown"
    ):
        return receipt
    return None


async def _find_work_disposition(db: AsyncSession, message: LocalAgentChannelMessage) -> dict | None:
    span = await db.get(InvocationSpan, uuid.uuid5(message.id, "work_disposition:abandon"))
    return _work_disposition(span, message)


async def abandon_channel_message(
    db: AsyncSession,
    *,
    tenant_id: uuid.UUID,
    session_id: uuid.UUID,
    message_id: uuid.UUID,
    owner_user_id: uuid.UUID,
    actor_user_id: uuid.UUID,
    request_hash: str | None,
    idempotency_key: str,
) -> dict:
    """Close tracking of held unknown execution; never attest that the external host stopped."""
    message = await _locked_control_message(
        db,
        tenant_id=tenant_id,
        session_id=session_id,
        message_id=message_id,
        owner_user_id=owner_user_id,
        actor_user_id=actor_user_id,
        request_hash=request_hash,
    )
    if actor_user_id != (message.sender_user_id or message.owner_user_id):
        raise HTTPException(403, detail="Only the original requester can end business tracking")
    existing = await _find_work_disposition(db, message)
    if existing is not None:
        return {"receipt": existing, "event": None}
    if message.status != "needs_reconciliation":
        raise HTTPException(409, detail={"code": "local_agent_disposition_requires_held_unknown_execution"})
    control_id, now = uuid.uuid5(message_id, "work_disposition:abandon"), utcnow()
    receipt = {
        "schema": "hive.local_work_disposition.v1",
        "control_id": str(control_id),
        "action": "abandon",
        "message_id": str(message_id),
        "session_id": str(session_id),
        "actor_user_id": str(actor_user_id),
        "request_hash": request_hash,
        "status": "abandoned",
        "execution_state": "unknown",
        "next_action": "continue_original_work",
        "recorded_at": now.isoformat(),
    }
    db.add(
        InvocationSpan(
            id=control_id,
            tenant_id=tenant_id,
            agent_id=message.source_agent_id,
            user_id=actor_user_id,
            execution_identity_type="user",
            execution_identity_id=actor_user_id,
            session_id=str(session_id),
            request_id=message_id,
            trace_id=f"local-agent:{message_id}",
            span_id=f"work-disposition:{control_id}",
            span_type="remote_control",
            name="local_agent.abandon",
            status="ok",
            started_at=now,
            ended_at=now,
            duration_ms=0,
            input_hash=_canonical_hash({**receipt, "idempotency_key": idempotency_key}),
            evidence_refs=[f"local-agent-message://{message_id}"],
            metadata_json={"disposition": receipt, "idempotency_key": idempotency_key},
        )
    )
    event = LocalAgentChannelEvent(
        sequence=await _allocate_event_sequence(db, session_id=session_id),
        tenant_id=tenant_id,
        owner_user_id=owner_user_id,
        source_agent_id=message.source_agent_id,
        session_id=session_id,
        message_id=message_id,
        direction="hive_to_local",
        event_type="work_disposition",
        payload_json=receipt,
    )
    db.add(event)
    await db.flush()
    await _settle_a2a_source_delivery(db, message=message,
        terminal_status="abandoned", output="Tracking ended by an authorized requester. External execution remains unknown.", artifacts=[])
    await db.commit()
    return {"receipt": receipt, "event": _event_payload(event)}


async def list_channel_requests(
    db: AsyncSession,
    *,
    tenant_id: uuid.UUID,
    session_id: uuid.UUID,
    owner_user_id: uuid.UUID,
    actor_user_id: uuid.UUID,
    limit: int = 50,
    before: uuid.UUID | None = None,
) -> dict:
    query = select(LocalAgentChannelMessage).where(
        LocalAgentChannelMessage.tenant_id == tenant_id,
        LocalAgentChannelMessage.session_id == session_id,
        LocalAgentChannelMessage.owner_user_id == owner_user_id,
        LocalAgentChannelMessage.direction == "hive_to_local",
    )
    if before is not None:
        anchor = await db.scalar(query.where(LocalAgentChannelMessage.id == before))
        if anchor is None:
            raise HTTPException(404, detail="Local agent request cursor not found")
        query = query.where(
            or_(
                LocalAgentChannelMessage.created_at < anchor.created_at,
                and_(LocalAgentChannelMessage.created_at == anchor.created_at, LocalAgentChannelMessage.id < anchor.id),
            )
        )
    rows = list(
        await db.scalars(
            query.order_by(LocalAgentChannelMessage.created_at.desc(), LocalAgentChannelMessage.id.desc()).limit(
                limit + 1
            )
        )
    )
    more, rows = len(rows) > limit, rows[:limit]
    origins, controls, dispositions = {}, {}, {}
    if rows:
        spans = await db.scalars(
            select(InvocationSpan)
            .where(
                InvocationSpan.tenant_id == tenant_id,
                InvocationSpan.session_id == str(session_id),
                InvocationSpan.request_id.in_([row.id for row in rows]),
                InvocationSpan.span_type.in_(["remote_action", "remote_control"]),
            )
            .order_by(InvocationSpan.started_at.desc())
        )
        by_id = {row.id: row for row in rows}
        for span in spans:
            disposition = _work_disposition(span, by_id[span.request_id])
            if disposition is not None:
                dispositions[span.request_id] = disposition
            if span.span_type == "remote_action":
                origins.setdefault(span.request_id, span)
            elif span.name in {"local_agent.cancel", "local_agent.revoke_connection", "local_agent.retire_agent"}:
                metadata = span.metadata_json if isinstance(span.metadata_json, dict) else {}
                receipt = metadata.get("control")
                if not isinstance(receipt, dict):
                    continue
                if (
                    receipt.get("schema") == "hive.local_message_control.v1"
                    and receipt.get("control_id") == str(span.id)
                    and receipt.get("message_id") == str(span.request_id)
                    and receipt.get("session_id") == str(session_id)
                    and receipt.get("actor_user_id") == str(span.user_id)
                    and receipt.get("execution_state")
                    in {"unknown", "not_dispatched", "reported_completed", "reported_failed"}
                ):
                    controls.setdefault(span.request_id, receipt)
    projected = []
    for row in rows:
        control = controls.get(row.id)
        disposition = dispositions.get(row.id)
        origin = origins.get(row.id)
        source_delivery = _source_delivery_fact(row, origin)
        projected.append(
            {
                "id": str(row.id),
                "request_hash": row.request_hash,
                "status": row.status,
                "execution_state": _execution_state(row, origin),
                "target_agent_id": str(row.source_agent_id) if row.source_agent_id else None,
                "approval_id": str(row.approval_id) if row.approval_id else None,
                "source_delivery": source_delivery,
                "decision_reason": row.result if row.status in {"rejected", "needs_reconciliation"} else None,
                "can_retry_source_return": _a2a_local_delegation(row.metadata_json)
                and (bool(disposition) or _unresolved_report_fact(row, origin)
                    or row.status in {"completed", "failed", "cancelled", "rejected"})
                and actor_user_id in {row.sender_user_id, row.owner_user_id}
                and (source_delivery is None or source_delivery["status"] == "needs_reconciliation"),
                "preview": row.content[:240],
                "created_at": row.created_at.isoformat(),
                "control": control,
                "tracking_state": "abandoned"
                if disposition
                else "settled"
                if row.status in {"completed", "failed", "cancelled"}
                else "open",
                "disposition": disposition,
                "can_abandon": not disposition
                and row.status == "needs_reconciliation"
                and actor_user_id == (row.sender_user_id or row.owner_user_id),
                "can_cancel": not disposition
                and actor_user_id in {row.sender_user_id, row.owner_user_id}
                and row.status in {"pending", "waiting_approval", "delivered", "needs_reconciliation"},
                "next_action": "review_late_result"
                if (disposition or (control and control["execution_state"] == "unknown"))
                and row.status in {"completed", "failed"}
                else "reconcile_original_source"
                if source_delivery and source_delivery["status"] == "needs_reconciliation"
                else "revise_original_work"
                if row.status == "rejected"
                else (disposition or control or {}).get("next_action"),
            }
        )
    return {
        "scope": {"actor_user_id": str(actor_user_id), "tenant_id": str(tenant_id), "session_id": str(session_id)},
        "requests": projected,
        "next_cursor": str(rows[-1].id) if more else None,
    }


async def _locked_control_message(
    db: AsyncSession,
    *,
    tenant_id: uuid.UUID,
    session_id: uuid.UUID,
    message_id: uuid.UUID,
    owner_user_id: uuid.UUID,
    actor_user_id: uuid.UUID,
    request_hash: str | None,
) -> LocalAgentChannelMessage:
    message = await db.scalar(
        select(LocalAgentChannelMessage)
        .join(LocalAgentChannelSession, LocalAgentChannelSession.id == LocalAgentChannelMessage.session_id)
        .where(
            LocalAgentChannelMessage.id == message_id,
            LocalAgentChannelMessage.tenant_id == tenant_id,
            LocalAgentChannelMessage.session_id == session_id,
            LocalAgentChannelMessage.owner_user_id == owner_user_id,
            LocalAgentChannelSession.tenant_id == tenant_id,
            LocalAgentChannelSession.owner_user_id == owner_user_id,
        )
        .with_for_update(of=LocalAgentChannelMessage)
        .execution_options(populate_existing=True)
    )
    if message is None:
        raise HTTPException(404, detail="Local agent channel message not found")
    actor = await db.get(User, actor_user_id)
    if actor is None or not actor.is_active or actor_user_id not in {message.sender_user_id, message.owner_user_id}:
        raise HTTPException(403, detail="Only the requester or host owner can withdraw this request")
    if message.request_hash != request_hash:
        raise HTTPException(409, detail={"code": "local_agent_request_changed"})
    return message


async def cancel_channel_message(
    db: AsyncSession,
    *,
    tenant_id: uuid.UUID,
    session_id: uuid.UUID,
    message_id: uuid.UUID,
    owner_user_id: uuid.UUID,
    actor_user_id: uuid.UUID,
    request_hash: str | None,
    idempotency_key: str,
) -> dict:
    """Withdraw one request without inventing an external runtime stop."""
    message = await _locked_control_message(
        db,
        tenant_id=tenant_id,
        session_id=session_id,
        message_id=message_id,
        owner_user_id=owner_user_id,
        actor_user_id=actor_user_id,
        request_hash=request_hash,
    )
    command_hash = _canonical_hash(
        {
            "action": "cancel",
            "message_id": str(message_id),
            "session_id": str(session_id),
            "tenant_id": str(tenant_id),
            "actor_user_id": str(actor_user_id),
            "request_hash": request_hash,
        }
    )
    control_id = uuid.uuid5(message_id, f"cancel:{actor_user_id}:{idempotency_key}")
    previous = await db.get(InvocationSpan, control_id)
    if previous is not None:
        if (
            previous.tenant_id != tenant_id
            or previous.user_id != actor_user_id
            or previous.request_id != message_id
            or previous.session_id != str(session_id)
            or previous.span_type != "remote_control"
            or previous.input_hash != command_hash
        ):
            raise HTTPException(409, detail={"code": "local_agent_control_conflict"})
        metadata = previous.metadata_json if isinstance(previous.metadata_json, dict) else {}
        receipt = metadata.get("control")
        if not isinstance(receipt, dict) or receipt.get("control_id") != str(control_id):
            raise HTTPException(409, detail={"code": "local_agent_control_conflict"})
        return {"receipt": receipt, "event": None}
    result = await _withdraw_locked_message(
        db,
        message=message,
        actor_user_id=actor_user_id,
        control_id=control_id,
        command_hash=command_hash,
        action="cancel",
    )
    await db.commit()
    return result


async def _withdraw_locked_message(
    db: AsyncSession,
    *,
    message: LocalAgentChannelMessage,
    actor_user_id: uuid.UUID,
    control_id: uuid.UUID,
    command_hash: str,
    action: Literal["cancel", "revoke_connection", "retire_agent"],
    connection_id: uuid.UUID | None = None,
) -> dict:
    """Settle exact dispatch facts after the caller establishes control authority and locks the row."""
    tenant_id, session_id, message_id, owner_user_id = (
        message.tenant_id,
        message.session_id,
        message.id,
        message.owner_user_id,
    )
    origin = await db.scalar(
        select(InvocationSpan).where(
            InvocationSpan.tenant_id == tenant_id,
            InvocationSpan.request_id == message_id,
            InvocationSpan.session_id == str(session_id),
            InvocationSpan.trace_id == message.receipt_trace_id,
            InvocationSpan.span_id == message.receipt_span_id,
            InvocationSpan.span_type == "remote_action",
            InvocationSpan.name == "local_agent.execute",
        )
    )
    origin_metadata = (
        dict(origin.metadata_json) if origin is not None and isinstance(origin.metadata_json, dict) else {}
    )
    attested = _leased_dispatch_attested(message, origin)
    now = utcnow()
    if message.status in {"completed", "failed"}:
        state, execution, next_action = "already_terminal", f"reported_{message.status}", "review_result"
    elif (
        attested
        and message.status in {"pending", "waiting_approval", "cancelled"}
        and message.delivery_attempt_count == 0
        and message.delivered_at is None
    ):
        state, execution, next_action = "cancelled", "not_dispatched", "continue_original_work"
        message.status, message.completed_at = "cancelled", now
        message.result = (
            "Connection revoked before dispatch." if action == "revoke_connection" else "Cancelled before dispatch."
        )
        message.delivery_lease_expires_at = None
        origin.status, origin.ended_at = "cancelled", now
        origin.duration_ms = max(0.0, (now - origin.started_at).total_seconds() * 1000)
        origin.metadata_json = {**origin_metadata, "execution_receipt": _receipt_for_message(message)}
    else:
        state, execution, next_action = "needs_reconciliation", "unknown", "inspect_original_runner"
        message.status = "needs_reconciliation"
    receipt = {
        "schema": "hive.local_message_control.v1",
        "control_id": str(control_id),
        "action": action,
        "message_id": str(message_id),
        "session_id": str(session_id),
        "actor_user_id": str(actor_user_id),
        "status": state,
        "execution_state": execution,
        "next_action": next_action,
        "recorded_at": now.isoformat(),
        **({"connection_id": str(connection_id)} if connection_id is not None else {}),
    }
    db.add(
        InvocationSpan(
            id=control_id,
            tenant_id=tenant_id,
            agent_id=message.source_agent_id,
            user_id=actor_user_id,
            execution_identity_type="user",
            execution_identity_id=actor_user_id,
            session_id=str(session_id),
            request_id=message_id,
            trace_id=f"local-agent:{message_id}",
            span_id=f"remote-control:{control_id}",
            span_type="remote_control",
            name=f"local_agent.{action}",
            status="ok",
            started_at=now,
            ended_at=now,
            duration_ms=0,
            input_hash=command_hash,
            evidence_refs=[f"local-agent-message://{message_id}"],
            metadata_json={"control": receipt},
        )
    )
    event = LocalAgentChannelEvent(
        sequence=await _allocate_event_sequence(db, session_id=session_id),
        tenant_id=tenant_id,
        owner_user_id=owner_user_id,
        source_agent_id=message.source_agent_id,
        session_id=session_id,
        message_id=message_id,
        direction="hive_to_local",
        event_type="control",
        payload_json=receipt,
    )
    db.add(event)
    if state == "cancelled":
        await _settle_a2a_source_delivery(db, message=message,
            terminal_status="cancelled", output=str(message.result or ""), artifacts=[])
    await db.flush()
    return {"receipt": receipt, "event": _event_payload(event)}


async def withdraw_connection_requests(
    db: AsyncSession,
    *,
    tenant_id: uuid.UUID,
    owner_user_id: uuid.UUID,
    connection_id: uuid.UUID,
    actor_user_id: uuid.UUID,
) -> dict:
    """Withdraw only requests whose trusted recipient is the revoked credential; caller holds its row lock."""
    recipients = (
        select(LocalAgentCapabilitySnapshot.snapshot_hash)
        .join(LocalAgentChannel, LocalAgentChannel.id == LocalAgentCapabilitySnapshot.channel_id)
        .where(
            LocalAgentCapabilitySnapshot.tenant_id == tenant_id,
            LocalAgentChannel.tenant_id == tenant_id,
            LocalAgentChannel.connection_id == connection_id,
        )
    )
    messages = list(
        await db.scalars(
            select(LocalAgentChannelMessage)
            .join(LocalAgentChannelSession, LocalAgentChannelSession.id == LocalAgentChannelMessage.session_id)
            .where(
                LocalAgentChannelMessage.tenant_id == tenant_id,
                LocalAgentChannelMessage.owner_user_id == owner_user_id,
                LocalAgentChannelMessage.direction == "hive_to_local",
                LocalAgentChannelMessage.status.in_(
                    ["pending", "waiting_approval", "delivered", "needs_reconciliation"]
                ),
                or_(
                    LocalAgentChannelMessage.capability_snapshot_hash.in_(recipients),
                    and_(
                        LocalAgentChannelMessage.capability_snapshot_hash.is_(None),
                        LocalAgentChannelSession.connection_id == connection_id,
                    ),
                ),
            )
            .order_by(LocalAgentChannelMessage.session_id, LocalAgentChannelMessage.id)
            .with_for_update(of=LocalAgentChannelMessage)
            .execution_options(populate_existing=True)
        )
    )
    counts = {"cancelled_before_dispatch": 0, "needs_reconciliation": 0}
    for message in messages:
        control_id = uuid.uuid5(message.id, f"revoke_connection:{connection_id}")
        result = await _withdraw_locked_message(
            db,
            message=message,
            actor_user_id=actor_user_id,
            control_id=control_id,
            command_hash=_canonical_hash(
                {
                    "action": "revoke_connection",
                    "connection_id": str(connection_id),
                    "message_id": str(message.id),
                    "request_hash": message.request_hash,
                    "actor_user_id": str(actor_user_id),
                }
            ),
            action="revoke_connection",
            connection_id=connection_id,
        )
        counts[
            "cancelled_before_dispatch" if result["receipt"]["status"] == "cancelled" else "needs_reconciliation"
        ] += 1
    return {
        "schema": "hive.local_connection_control.v1",
        "connection_id": str(connection_id),
        "actor_user_id": str(actor_user_id),
        "request_counts": counts,
        "host_execution_state": "unknown",
        "stop_confirmation": "unavailable",
        "next_action": "inspect_original_runner",
        "recorded_at": utcnow().isoformat(),
    }


async def list_channel_events(
    db: AsyncSession,
    *,
    session_id: uuid.UUID,
    owner_user_id: uuid.UUID | None = None,
    after_sequence: int = 0,
    limit: int = 100,
) -> list[dict[str, Any]]:
    stmt = select(LocalAgentChannelEvent).where(LocalAgentChannelEvent.session_id == session_id)
    if owner_user_id is not None:
        stmt = stmt.where(LocalAgentChannelEvent.owner_user_id == owner_user_id)
    stmt = stmt.where(LocalAgentChannelEvent.sequence > max(0, int(after_sequence)))
    stmt = stmt.order_by(LocalAgentChannelEvent.sequence.asc()).limit(limit)
    result = await db.execute(stmt)
    return [_event_payload(event) for event in result.scalars().all()]


async def apply_local_agent_action_approval(
    db: AsyncSession,
    *,
    approval: ApprovalRequest,
) -> dict[str, Any] | None:
    """Apply a standard approval decision to exactly one durable local action."""

    if approval.action_type != "local_agent.execute":
        return None
    raw_message_id = str((approval.details or {}).get("local_agent_message_id") or "").strip()
    try:
        message_id = uuid.UUID(raw_message_id)
    except ValueError as exc:
        raise ValueError("Local Agent approval is missing a valid message binding") from exc
    message = (
        await db.execute(
            select(LocalAgentChannelMessage)
            .where(
                LocalAgentChannelMessage.id == message_id,
                LocalAgentChannelMessage.approval_id == approval.id,
                LocalAgentChannelMessage.tenant_id == approval.tenant_id,
            )
            .with_for_update().execution_options(populate_existing=True)
        )
    ).scalar_one_or_none()
    if message is None:
        raise ValueError("Local Agent approval message binding not found")
    if message.status != "waiting_approval":
        if message.status == "rejected":
            await _settle_a2a_source_delivery(db, message=message, terminal_status="rejected",
                output=str(message.result or "Local Agent action was not released."), artifacts=[])
        if message.status in {"pending", "delivered", "rejected", "cancelled", "needs_reconciliation"}:
            return _message_payload(message)
        raise ValueError(f"Local Agent message cannot resolve approval from {message.status}")

    approved = approval.status == "approved"
    policy_changed = False
    if approved:
        try:
            policy = await _effective_capability_policy(
                db,
                tenant_id=message.tenant_id,
                agent_id=message.source_agent_id,
                capability="local_agent.execute",
            )
            _enforce_action_conditions(
                policy,
                source=await _message_action_source(db, message),
                content=message.content,
                attachments=list(message.attachments_json or []),
            )
        except HTTPException:
            approved = False
            policy_changed = True

    message.status = "pending" if approved else "rejected"
    message.completed_at = None if approved else utcnow()
    if approved:
        approval.execution_status = "approved"
    elif policy_changed:
        message.result = "Local Agent policy changed before approval release."
        approval.execution_status = "failed"
        approval.execution_result = message.result
    else:
        message.result = "Owner rejected this Local Agent action."
        approval.execution_status = "rejected"
    if not approved:
        await _settle_a2a_source_delivery(db, message=message, terminal_status="rejected",
            output=str(message.result or "Local Agent action was not released."), artifacts=[])
        await _complete_remote_action_span(
            db,
            message=message,
            receipt=_receipt_for_message(message, receipt_status=message.status),
            failed=True,
        )
    event = LocalAgentChannelEvent(
        sequence=await _allocate_event_sequence(db, session_id=message.session_id),
        tenant_id=message.tenant_id,
        owner_user_id=message.owner_user_id,
        source_agent_id=message.source_agent_id,
        session_id=message.session_id,
        message_id=message.id,
        direction="hive_to_local",
        event_type="approval_resolved",
        payload_json={
            "approval_id": str(approval.id),
            "status": approval.status,
            "execution_status": approval.execution_status,
            "message_status": message.status,
            "request_hash": message.request_hash,
            "reason": message.result,
        },
    )
    db.add(event)
    await db.flush()
    return {**_message_payload(message), "event": _event_payload(event)}


async def notify_local_agent_action_resolution(payload: dict[str, Any] | None) -> None:
    """Best-effort live wakeup; durable ping/poll remains the recovery path."""

    if not payload or payload.get("status") != "pending":
        return
    try:
        from app.database import tenant_scoped_session

        async with tenant_scoped_session(uuid.UUID(str(payload['tenant_id'])), require_tenant=True) as db:
            await dispatch_channel_message(db, message_id=uuid.UUID(str(payload['id'])),
                owner_user_id=uuid.UUID(str(payload['owner_user_id'])))
    except Exception:
        # The transaction is already durable. An online runner polls on ping,
        # while an offline runner claims the same replay_key on reconnect.
        return


async def dispatch_channel_message(db: AsyncSession, *, message_id: uuid.UUID, owner_user_id: uuid.UUID) -> dict:
    """Use the durable poll lease for one online push to its original recipient."""
    from app.api.local_agent_channel import channel_ws_manager

    message = await db.scalar(select(LocalAgentChannelMessage).where(
        LocalAgentChannelMessage.id == message_id, LocalAgentChannelMessage.owner_user_id == owner_user_id))
    if message is None or message.status != 'pending':
        return {'status': 'not_pending'}
    pair = (await db.execute(select(LocalAgentCapabilitySnapshot, LocalAgentChannel).join(LocalAgentChannel,
        LocalAgentChannel.id == LocalAgentCapabilitySnapshot.channel_id).where(
        LocalAgentCapabilitySnapshot.snapshot_hash == message.capability_snapshot_hash,
        LocalAgentCapabilitySnapshot.tenant_id == message.tenant_id,
        LocalAgentChannel.tenant_id == message.tenant_id,
        LocalAgentChannel.owner_user_id == owner_user_id))).first()
    if pair is None:
        return {'status': 'unavailable', 'reason_code': 'original_runner_unavailable'}
    snapshot, channel = pair
    connection = await db.scalar(select(LocalAgentBridgeConnection).join(User,
        User.id == LocalAgentBridgeConnection.user_id).join(Tenant, Tenant.id == LocalAgentBridgeConnection.tenant_id).where(
        LocalAgentBridgeConnection.id == channel.connection_id,
        LocalAgentBridgeConnection.tenant_id == message.tenant_id,
        LocalAgentBridgeConnection.user_id == owner_user_id,
        LocalAgentBridgeConnection.agent_id == snapshot.subject_agent_id,
        LocalAgentBridgeConnection.status == 'active', LocalAgentBridgeConnection.expires_at > utcnow(),
        User.is_active.is_(True), User.tenant_id == message.tenant_id, Tenant.is_active.is_(True)))
    if connection is None:
        return {'status': 'unavailable', 'reason_code': 'original_runner_unavailable'}
    context = BridgeAuthContext(connection_id=connection.id, tenant_id=connection.tenant_id,
        agent_id=connection.agent_id, user_id=connection.user_id, scopes=tuple(connection.scopes or ()),
        client_kind=connection.client_kind, device_name=connection.device_name)
    if not await channel_ws_manager.has_connection(context):
        return {'status': 'pending'}
    claimed = await poll_pending_channel_messages(db, context=context, limit=1, message_id=message_id)
    if not claimed:
        return {'status': 'not_pending'}
    sent = await channel_ws_manager.send_to_connection(context, {'type': 'message', 'message': claimed[0]})
    delivery_status = 'sent' if sent else 'unknown'
    retained = await db.scalar(select(LocalAgentChannelMessage).where(
        LocalAgentChannelMessage.id == message_id).with_for_update().execution_options(populate_existing=True))
    if retained is not None and retained.delivery_attempt_count == claimed[0]['delivery_attempt_count']:
        retained.metadata_json = {**dict(retained.metadata_json or {}), 'last_live_delivery': {
            'status': delivery_status, 'connection_id': str(context.connection_id),
            'attempt': retained.delivery_attempt_count, 'observed_at': utcnow().isoformat()}}
        await db.commit()
    return {'status': delivery_status, 'replay_key': claimed[0]['replay_key']}


async def _reconcile_stale_deliveries(
    db: AsyncSession,
    *,
    context: BridgeAuthContext,
) -> int:
    now = utcnow()
    stale = (
        (
            await db.execute(
                select(LocalAgentChannelMessage)
                .join(LocalAgentChannelSession, LocalAgentChannelSession.id == LocalAgentChannelMessage.session_id)
                .where(
                    LocalAgentChannelMessage.owner_user_id == context.user_id,
                    LocalAgentChannelMessage.tenant_id == context.tenant_id,
                    LocalAgentChannelMessage.direction == "hive_to_local",
                    LocalAgentChannelMessage.status == "delivered",
                    LocalAgentChannelMessage.delivery_lease_expires_at.is_not(None),
                    LocalAgentChannelMessage.delivery_lease_expires_at <= now,
                    *_runner_session_scope(context), *_runner_message_scope(context),
                )
                .with_for_update(skip_locked=True).execution_options(populate_existing=True)
            )
        )
        .scalars()
        .all()
    )
    for message in stale:
        if int(message.delivery_attempt_count or 0) >= MAX_DELIVERY_ATTEMPTS:
            message.status = "needs_reconciliation"
            message.delivery_lease_expires_at = None
            event_type = "delivery_reconciliation_required"
            reconciliation = {
                "status": "needs_reconciliation",
                "reason": "delivery_attempt_limit",
                "replay_key": message.replay_key,
                "delivery_attempt_count": int(message.delivery_attempt_count or 0),
                "retryable": False,
                "manual_review_required": True,
            }
            await _complete_remote_action_span(
                db,
                message=message,
                receipt=_receipt_for_message(message, receipt_status="needs_reconciliation"),
                failed=True,
                error=DELIVERY_RECONCILIATION_ERROR,
                terminal_metadata={"reconciliation": reconciliation},
            )
        else:
            message.status = "pending"
            message.delivery_lease_expires_at = None
            event_type = "delivery_requeued"
            reconciliation = {}
        db.add(
            LocalAgentChannelEvent(
                sequence=await _allocate_event_sequence(db, session_id=message.session_id),
                tenant_id=message.tenant_id,
                owner_user_id=message.owner_user_id,
                source_agent_id=message.source_agent_id,
                session_id=message.session_id,
                message_id=message.id,
                direction="hive_to_local",
                event_type=event_type,
                payload_json={
                    "replay_key": message.replay_key,
                    "delivery_attempt_count": int(message.delivery_attempt_count or 0),
                    **reconciliation,
                },
            )
        )
    if stale:
        await db.flush()
    return len(stale)


async def _dispatch_approval(db: AsyncSession, message: LocalAgentChannelMessage) -> ApprovalRequest | None:
    approval = await db.get(ApprovalRequest, message.approval_id, populate_existing=True) if message.approval_id else None
    details = (approval.details or {}) if approval is not None else {}
    if (approval is not None and approval.tenant_id == message.tenant_id
        and approval.agent_id == message.source_agent_id and approval.action_type == "local_agent.execute"
        and details.get("local_agent_message_id") == str(message.id)
        and details.get("request_hash") == message.request_hash and details.get("replay_key") == message.replay_key):
        return approval
    return None


async def _withhold_message_dispatch(db: AsyncSession, *, message: LocalAgentChannelMessage,
    reason: str) -> None:
    origin = await _dispatch_origin(db, message)
    execution = _execution_state(message, origin)
    message.status = "rejected" if execution == "not_dispatched" else "needs_reconciliation"
    message.result = reason
    message.delivery_lease_expires_at = None
    if execution == "not_dispatched":
        message.completed_at = utcnow()
    approval = await _dispatch_approval(db, message)
    if approval is not None and approval.status == "approved":
        approval.execution_status = "failed" if execution == "not_dispatched" else "needs_reconciliation"
        approval.execution_result = reason
    await _settle_a2a_source_delivery(db, message=message, terminal_status=message.status,
        output=reason, artifacts=[])
    await _complete_remote_action_span(db, message=message, receipt=_receipt_for_message(message),
        failed=True, error=reason, terminal_metadata={"dispatch_policy": {
            "status": message.status, "execution_state": execution, "reason": reason}})
    db.add(LocalAgentChannelEvent(sequence=await _allocate_event_sequence(db, session_id=message.session_id),
        tenant_id=message.tenant_id, owner_user_id=message.owner_user_id, source_agent_id=message.source_agent_id,
        session_id=message.session_id, message_id=message.id, direction="hive_to_local",
        event_type="dispatch_withheld", payload_json={"status": message.status,
            "execution_state": execution, "reason": reason, "request_hash": message.request_hash}))


async def _authorize_message_dispatch(db: AsyncSession, *, message: LocalAgentChannelMessage,
    snapshot_hash: str) -> bool:
    """Apply the live action policy before creating another delivery attempt."""
    try:
        if _a2a_local_delegation(message.metadata_json):
            await _validated_a2a_source_route(db, tenant_id=message.tenant_id,
                sender_agent_id=message.sender_agent_id, sender_user_id=message.sender_user_id,
                target_agent_id=message.source_agent_id, target_owner_user_id=message.owner_user_id,
                metadata=dict(message.metadata_json or {}))
        from app.services.local_trigger_runtime import load_local_trigger_message

        scheduled = await load_local_trigger_message(db, message=message)
        policy = await _effective_capability_policy(db, tenant_id=message.tenant_id,
            agent_id=message.source_agent_id, capability="local_agent.execute")
        source = "trigger" if scheduled is not None else await _message_action_source(db, message)
        _enforce_action_conditions(policy, source=source, content=message.content,
            attachments=list(message.attachments_json or []))
    except HTTPException as exc:
        if isinstance(exc.detail, dict) and exc.detail.get("code") == "local_trigger_delivery_pending":
            return False
        await _withhold_message_dispatch(db, message=message, reason=str(exc.detail))
        return False
    if not policy.requires_approval:
        return True
    approval = await _dispatch_approval(db, message)
    if approval is not None and approval.status == "approved" and approval.execution_status == "approved":
        return True
    if _execution_state(message, await _dispatch_origin(db, message)) != "not_dispatched":
        await _withhold_message_dispatch(db, message=message,
            reason="Live policy requires approval; prior device execution needs reconciliation.")
        return False
    if message.approval_id and not (approval is not None and approval.status == "pending"):
        await _withhold_message_dispatch(db, message=message, reason="Exact Local Agent approval is unavailable.")
        return False
    if approval is None:
        await _request_message_approval(db, message=message, source=source, policy=policy, snapshot_hash=snapshot_hash)
    else:
        message.status = "waiting_approval"
    db.add(LocalAgentChannelEvent(sequence=await _allocate_event_sequence(db, session_id=message.session_id),
        tenant_id=message.tenant_id, owner_user_id=message.owner_user_id, source_agent_id=message.source_agent_id,
        session_id=message.session_id, message_id=message.id, direction="hive_to_local",
        event_type="approval_required", payload_json=_message_payload(message)))
    return False


async def poll_pending_channel_messages(
    db: AsyncSession,
    *,
    context: BridgeAuthContext,
    limit: int = 10,
    message_id: uuid.UUID | None = None,
) -> list[dict[str, Any]]:
    """Lease pending work; stale deliveries requeue with the same replay key."""

    _require_scope(context, "local_agent:receive")
    snapshot = None
    if isinstance(db, AsyncSession):
        try:
            _channel, snapshot = await _active_snapshot_for_context(db, context=context, capability="execute")
        except _LiveCapabilityDenied:
            return []
        await _reconcile_stale_deliveries(db, context=context)
    result = await db.execute(
        select(LocalAgentChannelMessage)
        .join(LocalAgentChannelSession, LocalAgentChannelSession.id == LocalAgentChannelMessage.session_id)
        .where(
            LocalAgentChannelMessage.owner_user_id == context.user_id,
            LocalAgentChannelMessage.tenant_id == context.tenant_id,
            LocalAgentChannelMessage.direction == "hive_to_local",
            LocalAgentChannelMessage.status == "pending",
            *_runner_session_scope(context), *_runner_message_scope(context),
            *([LocalAgentChannelMessage.id == message_id] if message_id is not None else []),
        )
        .order_by(LocalAgentChannelMessage.created_at.asc())
        .limit(limit)
        .with_for_update(skip_locked=True).execution_options(populate_existing=True)
    )
    candidates = result.scalars().all()
    messages: list[LocalAgentChannelMessage] = []
    snapshot_hash = snapshot.snapshot_hash if snapshot is not None else "compatibility-test"
    for message in candidates:
        if context.agent_id is not None and message.source_agent_id not in {None, context.agent_id}:
            continue
        if isinstance(db, AsyncSession) and not await _authorize_message_dispatch(db,
            message=message, snapshot_hash=snapshot_hash):
            continue
        messages.append(message)
    now = utcnow()
    lease_seconds = max(
        10,
        int(getattr(settings, "LOCAL_AGENT_DELIVERY_LEASE_SECONDS", DEFAULT_DELIVERY_LEASE_SECONDS)),
    )
    for message in messages:
        message.status = "delivered"
        message.delivered_at = now
        message.delivery_attempt_count = int(message.delivery_attempt_count or 0) + 1
        message.delivery_lease_expires_at = now + timedelta(seconds=lease_seconds)
        message.metadata_json = {
            **dict(message.metadata_json or {}),
            "last_delivery_snapshot_hash": snapshot_hash,
        }
    if messages or isinstance(db, AsyncSession):
        await db.commit()
    return [_message_payload(message) for message in messages]


def _runner_session_scope(context: BridgeAuthContext):
    conditions = [or_(LocalAgentChannelSession.connection_id.is_(None),
        LocalAgentChannelSession.connection_id == context.connection_id)]
    if context.agent_id is not None:
        conditions.append(or_(LocalAgentChannelSession.source_agent_id.is_(None),
            LocalAgentChannelSession.source_agent_id == context.agent_id))
    return conditions


def _runner_message_scope(context: BridgeAuthContext):
    recipient = select(LocalAgentCapabilitySnapshot.id).join(LocalAgentChannel,
        LocalAgentChannel.id == LocalAgentCapabilitySnapshot.channel_id).where(
        LocalAgentCapabilitySnapshot.snapshot_hash == LocalAgentChannelMessage.capability_snapshot_hash,
        LocalAgentCapabilitySnapshot.tenant_id == context.tenant_id,
        LocalAgentCapabilitySnapshot.subject_agent_id == context.agent_id,
        LocalAgentChannel.tenant_id == context.tenant_id,
        LocalAgentChannel.owner_user_id == context.user_id,
        LocalAgentChannel.connection_id == context.connection_id,
    ).correlate(LocalAgentChannelMessage).exists()
    conditions = [or_(LocalAgentChannelMessage.capability_snapshot_hash.is_(None), recipient)]
    if context.agent_id is not None:
        conditions.append(or_(LocalAgentChannelMessage.source_agent_id.is_(None),
            LocalAgentChannelMessage.source_agent_id == context.agent_id))
    return conditions


async def ack_channel_message(
    db: AsyncSession,
    *,
    context: BridgeAuthContext,
    message_id: uuid.UUID,
) -> dict[str, Any]:
    _require_scope(context, "local_agent:receive")
    if isinstance(db, AsyncSession):
        await _active_snapshot_for_context(db, context=context, capability="execute")
    result = await db.execute(
        select(LocalAgentChannelMessage).join(LocalAgentChannelSession,
            LocalAgentChannelSession.id == LocalAgentChannelMessage.session_id).where(
            LocalAgentChannelMessage.id == message_id,
            LocalAgentChannelMessage.owner_user_id == context.user_id,
            LocalAgentChannelMessage.tenant_id == context.tenant_id,
            *_runner_session_scope(context), *_runner_message_scope(context),
        ).with_for_update().execution_options(populate_existing=True)
    )
    message = result.scalar_one_or_none()
    if message is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Local agent channel message not found")
    await _require_dispatched_callback(db, message)
    if message.status == "pending":
        message.status = "delivered"
        message.delivered_at = utcnow()
    if message.status == "delivered":
        activity_seconds = max(
            30,
            int(
                getattr(
                    settings,
                    "LOCAL_AGENT_DELIVERY_ACTIVITY_LEASE_SECONDS",
                    DEFAULT_DELIVERY_ACTIVITY_LEASE_SECONDS,
                )
            ),
        )
        message.delivery_lease_expires_at = utcnow() + timedelta(seconds=activity_seconds)
    await db.commit()
    return {"status": message.status}


async def record_channel_event(
    db: AsyncSession,
    *,
    context: BridgeAuthContext,
    session_id: uuid.UUID,
    message_id: uuid.UUID | None,
    event_type: str,
    payload: dict[str, Any] | None = None,
) -> dict[str, Any]:
    _require_scope(context, "local_agent:send")
    if isinstance(db, AsyncSession):
        await _active_snapshot_for_context(db, context=context, capability="event_stream")
    session_result = await db.execute(
        select(LocalAgentChannelSession).where(
            LocalAgentChannelSession.id == session_id,
            LocalAgentChannelSession.owner_user_id == context.user_id,
            LocalAgentChannelSession.tenant_id == context.tenant_id,
            *_runner_session_scope(context),
        )
    )
    session = session_result.scalar_one_or_none()
    if session is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Local agent channel session not found")
    if message_id is not None and isinstance(db, AsyncSession):
        bound_message = (
            await db.execute(
                select(LocalAgentChannelMessage).where(
                    LocalAgentChannelMessage.id == message_id,
                    LocalAgentChannelMessage.session_id == session.id,
                    LocalAgentChannelMessage.owner_user_id == context.user_id,
                    *_runner_message_scope(context),
                ).with_for_update().execution_options(populate_existing=True)
            )
        ).scalar_one_or_none()
        if bound_message is None:
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Local agent channel message not found")
        if bound_message.status == 'cancelled':
            raise HTTPException(409, detail={'code': 'local_agent_request_cancelled'})
        await _require_dispatched_callback(db, bound_message)
        if bound_message.status == "delivered":
            activity_seconds = max(
                30,
                int(
                    getattr(
                        settings,
                        "LOCAL_AGENT_DELIVERY_ACTIVITY_LEASE_SECONDS",
                        DEFAULT_DELIVERY_ACTIVITY_LEASE_SECONDS,
                    )
                ),
            )
            bound_message.delivery_lease_expires_at = utcnow() + timedelta(seconds=activity_seconds)
    chat_session: ChatSession | None = None
    chat_user_id = context.user_id
    if session.chat_session_id and hasattr(db, "get"):
        chat_session = await db.get(ChatSession, session.chat_session_id)
        if chat_session is not None and getattr(chat_session, "user_id", None):
            chat_user_id = chat_session.user_id
    event = LocalAgentChannelEvent(
        sequence=await _allocate_event_sequence(db, session_id=session.id),
        tenant_id=context.tenant_id,
        owner_user_id=context.user_id,
        source_agent_id=session.source_agent_id,
        session_id=session.id,
        message_id=message_id,
        direction="local_to_hive",
        event_type=event_type[:64],
        payload_json=dict(payload or {}),
    )
    db.add(event)
    if event_type == "text":
        content = str((payload or {}).get("text") or (payload or {}).get("content") or "")
        if content and session.chat_session_id and session.source_agent_id:
            db.add(
                ChatMessage(
                    agent_id=session.source_agent_id,
                    tenant_id=context.tenant_id,
                    user_id=chat_user_id,
                    role="assistant",
                    content=content,
                    conversation_id=str(session.chat_session_id),
                )
            )
    await db.flush()
    await db.commit()
    return _event_payload(event)


async def record_channel_result(
    db: AsyncSession,
    *,
    context: BridgeAuthContext,
    session_id: uuid.UUID,
    message_id: uuid.UUID,
    result_status: str,
    output: str,
    artifacts: list[dict[str, Any]] | None = None,
    metadata: dict[str, Any] | None = None,
) -> dict[str, Any]:
    _require_scope(context, "local_agent:report")
    if isinstance(db, AsyncSession):
        await _active_snapshot_for_context(db, context=context, capability="result_report")
    session_result = await db.execute(
        select(LocalAgentChannelSession).where(
            LocalAgentChannelSession.id == session_id,
            LocalAgentChannelSession.owner_user_id == context.user_id,
            LocalAgentChannelSession.tenant_id == context.tenant_id,
            *_runner_session_scope(context),
        )
    )
    session = session_result.scalar_one_or_none()
    if session is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Local agent channel session not found")
    chat_session: ChatSession | None = None
    chat_user_id = context.user_id
    if session.chat_session_id and hasattr(db, "get"):
        chat_session = await db.get(ChatSession, session.chat_session_id)
        if chat_session is not None and getattr(chat_session, "user_id", None):
            chat_user_id = chat_session.user_id

    message_result = await db.execute(
        select(LocalAgentChannelMessage)
        .where(
            LocalAgentChannelMessage.id == message_id,
            LocalAgentChannelMessage.session_id == session.id,
            LocalAgentChannelMessage.owner_user_id == context.user_id,
            LocalAgentChannelMessage.tenant_id == context.tenant_id,
            *_runner_message_scope(context),
        )
        .with_for_update().execution_options(populate_existing=True)
    )
    message = message_result.scalar_one_or_none()
    if message is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Local agent channel message not found")
    if message.status == 'cancelled':
        raise HTTPException(409, detail={'code': 'local_agent_request_cancelled'})
    await _require_dispatched_callback(db, message)
    if message.status in {"completed", "failed"}:
        report = dict((message.metadata_json or {}).get("report") or {})
        persisted_artifacts = report.get("artifacts")
        if not isinstance(persisted_artifacts, list):
            persisted_artifacts = []
        source_delivery = await _settle_a2a_source_delivery(
            db,
            message=message,
            terminal_status=message.status,
            output=str(message.result or ""),
            artifacts=persisted_artifacts,
        )
        if source_delivery is not None:
            await db.flush()
            await db.commit()
        return {
            "status": message.status,
            "event": None,
            "message": _message_payload(message),
            "receipt": _receipt_for_message(message),
            "source_delivery": source_delivery,
            "idempotent_replay": True,
        }
    unresolved = result_status not in {"completed", "failed"}
    normalized_status = "needs_reconciliation" if unresolved else result_status
    reported = {"reported_status": result_status} if unresolved else {}
    persisted_report = {**dict(metadata or {}), "artifacts": list(artifacts or []), **reported}
    report_hash = _canonical_hash({"status": result_status, "output": output, "report": persisted_report}) if unresolved else None
    if unresolved and isinstance(db, AsyncSession):
        origin = await _dispatch_origin(db, message)
        origin_metadata = dict(origin.metadata_json or {}) if _origin_matches(message, origin) else {}
        previous = _unresolved_report_fact(message, origin)
        if previous and previous.get("report_hash") == report_hash:
            source_delivery = await _settle_a2a_source_delivery(db, message=message,
                terminal_status=normalized_status, output=output, artifacts=list(artifacts or []))
            await db.flush()
            await db.commit()
            return {"status": normalized_status, "event": None, "message": _message_payload(message),
                "receipt": origin_metadata["execution_receipt"], "source_delivery": source_delivery,
                "idempotent_replay": True}
    message.status = normalized_status
    message.result = output
    result_refs = _result_refs(artifacts)
    receipt = _receipt_for_message(
        message,
        result_refs=result_refs,
        receipt_status=normalized_status,
    )
    message.metadata_json = {
        **dict(message.metadata_json or {}),
        "report": persisted_report,
        **(
            {"execution_receipt": receipt}
            if receipt is not None
            else {"receipt_unavailable_reason": "legacy_message_without_capability_snapshot"}
        ),
    }
    message.completed_at = None if unresolved else utcnow()
    message.delivery_lease_expires_at = None
    event = LocalAgentChannelEvent(
        sequence=await _allocate_event_sequence(db, session_id=session.id),
        tenant_id=context.tenant_id,
        owner_user_id=context.user_id,
        source_agent_id=session.source_agent_id,
        session_id=session.id,
        message_id=message.id,
        direction="local_to_hive",
        event_type="result",
        payload_json={
            "status": normalized_status,
            **reported,
            "output": output,
            "artifacts": list(artifacts or []),
            "metadata": dict(metadata or {}),
        },
    )
    db.add(event)
    if session.chat_session_id and session.source_agent_id:
        db.add(
            ChatMessage(
                agent_id=session.source_agent_id,
                tenant_id=context.tenant_id,
                user_id=chat_user_id,
                role="assistant",
                content=output,
                conversation_id=str(session.chat_session_id),
            )
        )
        if chat_session is not None:
            chat_session.last_message_at = utcnow()
    await _complete_remote_action_span(
        db,
        message=message,
        receipt=receipt,
        failed=normalized_status != "completed",
        error=f"Unresolved Local Agent result status: {result_status!r}" if unresolved else None,
        terminal_metadata={"unresolved_result_report": {"schema": "hive.local_unresolved_report.v1",
            "request_hash": message.request_hash, "report_hash": report_hash,
            "reported_status": result_status}} if unresolved else None,
    )
    source_delivery = await _settle_a2a_source_delivery(
        db,
        message=message,
        terminal_status=normalized_status,
        output=output,
        artifacts=list(artifacts or []),
    )
    await db.flush()
    await db.commit()
    return {
        "status": normalized_status,
        "event": _event_payload(event),
        "message": _message_payload(message),
        "receipt": receipt,
        "source_delivery": source_delivery,
        "idempotent_replay": False,
    }
