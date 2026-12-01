"""Recoverable User offboarding with atomic Agent ownership transfer."""

from __future__ import annotations

import asyncio
import uuid
from dataclasses import dataclass, field
from datetime import datetime, timezone
from typing import Any

from fastapi import HTTPException, status
from loguru import logger
from sqlalchemy import cast, delete, func, select, update
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.permissions import agent_owned_by_clause
from app.models.agent import Agent, AgentPermission
from app.models.audit import ApprovalRequest, AuditLog
from app.models.channel_config import ChannelConfig
from app.models.custom_api_account import CustomApiAccount, CustomApiAccountGrant
from app.models.email_account import EmailAccount, EmailAccountGrant
from app.models.mcp_server import MCPAccountGrant, MCPServer
from app.models.external_principal import ExternalPrincipal
from app.models.knowledge import KnowledgeDocument, KnowledgeGrant, KnowledgeIndexJob
from app.models.local_agent_channel import LocalAgentChannel, LocalAgentChannelSession, LocalAgentChannelWsTicket
from app.models.local_bridge import LocalAgentBridgeConnection, LocalAgentBridgePairingSession
from app.models.refresh_token import RefreshToken
from app.models.runtime_task import RuntimeTask
from app.models.security_audit import ResourcePermission
from app.models.storage_blob import StorageBlobRef
from app.models.task import Task
from app.models.user import User
from app.models.workspace_resource import WorkspaceResourceManifest
from app.services.agent_ownership_service import defer_agent_handover_audits, transfer_loaded_agent_owner
from app.services.trigger_resource_authority import quarantine_transferred_trigger_authority
from app.services.external_principal_service import unlink_external_principal


@dataclass(frozen=True, slots=True)
class RuntimeTaskRevocationSignal:
    task_id: uuid.UUID
    task_type: str
    parent_agent_id: uuid.UUID | None = None
    parent_session_id: str | None = None
    business_task_id: uuid.UUID | None = None


@dataclass(frozen=True, slots=True)
class AuthorityRevocationReceipt:
    agent_permissions: int = 0
    resource_permissions: int = 0
    knowledge_grants: int = 0
    refresh_tokens: int = 0
    external_principals: int = 0
    local_bridge_connections: int = 0
    runtime_tasks: int = 0
    pending_approvals: int = 0
    runtime_task_signals: tuple[RuntimeTaskRevocationSignal, ...] = ()


@dataclass(frozen=True, slots=True)
class UserOffboardingReceipt:
    status: str
    user_id: uuid.UUID
    successor_user_id: uuid.UUID
    transferred_agent_ids: list[uuid.UUID]
    revocations: AuthorityRevocationReceipt
    request_id: str


@dataclass(frozen=True, slots=True)
class UserOffboardingPreview:
    user_id: uuid.UUID
    display_name: str
    is_active: bool
    owned_agents: list[dict[str, str]]
    eligible_successors: list[dict[str, str]]
    default_successor_id: uuid.UUID | None
    agent_permissions: int
    resource_permissions: int
    knowledge_grants: int
    refresh_tokens: int
    external_principals: int
    local_bridge_connections: int
    runtime_tasks: int
    pending_approvals: int
    handover: dict
    blockers: list[str] = field(default_factory=list)


def _rowcount(result: object) -> int:
    return max(0, int(getattr(result, "rowcount", 0) or 0))


def _runtime_task_signal_from_dict(value: dict[str, Any]) -> RuntimeTaskRevocationSignal:
    return RuntimeTaskRevocationSignal(
        task_id=uuid.UUID(str(value["task_id"])),
        task_type=str(value.get("task_type") or ""),
        parent_agent_id=(uuid.UUID(str(value["parent_agent_id"])) if value.get("parent_agent_id") else None),
        parent_session_id=str(value["parent_session_id"]) if value.get("parent_session_id") else None,
        business_task_id=(uuid.UUID(str(value["business_task_id"])) if value.get("business_task_id") else None),
    )


def _runtime_task_signal_to_dict(value: RuntimeTaskRevocationSignal) -> dict[str, str | None]:
    return {
        "task_id": str(value.task_id),
        "task_type": value.task_type,
        "parent_agent_id": str(value.parent_agent_id) if value.parent_agent_id else None,
        "parent_session_id": value.parent_session_id,
        "business_task_id": str(value.business_task_id) if value.business_task_id else None,
    }


async def find_user_offboarding_replay(
    db: AsyncSession,
    *,
    target_user: User,
    successor_user_id: uuid.UUID,
    expected_agent_ids: list[uuid.UUID],
    reason: str,
    request_id: str,
) -> UserOffboardingReceipt | None:
    """Return a committed receipt for an exact network retry.

    The target User row is locked by the API before this lookup. That lock
    serializes concurrent attempts for one member, while the append-only audit
    receipt makes a response-lost retry recoverable without repeating effects.
    """

    clean_request_id = str(request_id or "").strip()
    clean_reason = str(reason or "").strip()
    if not clean_request_id:
        raise HTTPException(status_code=400, detail="Offboarding request_id is required")
    if not clean_reason:
        raise HTTPException(status_code=400, detail="Offboarding reason is required")

    result = await db.execute(
        select(AuditLog)
        .where(
            AuditLog.tenant_id == target_user.tenant_id,
            AuditLog.action == "user:offboarded",
            AuditLog.details["target_user_id"].as_string() == str(target_user.id),
            AuditLog.details["request_id"].as_string() == clean_request_id,
        )
        .order_by(AuditLog.created_at.desc())
        .limit(1)
    )
    audit = result.scalar_one_or_none()
    if audit is None:
        return None

    details = dict(audit.details or {})
    recorded_expected = {str(value) for value in details.get("expected_agent_ids", [])}
    current_expected = {str(value) for value in expected_agent_ids}
    same_input = (
        str(details.get("successor_user_id") or "") == str(successor_user_id)
        and str(details.get("reason") or "").strip() == clean_reason
        and recorded_expected == current_expected
    )
    if not same_input:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail={
                "code": "offboarding_idempotency_conflict",
                "request_id": clean_request_id,
                "target_user_id": str(target_user.id),
            },
        )

    revocations = dict(details.get("revocations") or {})
    return UserOffboardingReceipt(
        status="already_inactive" if details.get("already_inactive") else "deactivated",
        user_id=target_user.id,
        successor_user_id=uuid.UUID(str(details["successor_user_id"])),
        transferred_agent_ids=[uuid.UUID(str(value)) for value in details.get("transferred_agent_ids", [])],
        revocations=AuthorityRevocationReceipt(
            agent_permissions=int(revocations.get("agent_permissions") or 0),
            resource_permissions=int(revocations.get("resource_permissions") or 0),
            knowledge_grants=int(revocations.get("knowledge_grants") or 0),
            refresh_tokens=int(revocations.get("refresh_tokens") or 0),
            external_principals=int(revocations.get("external_principals") or 0),
            local_bridge_connections=int(revocations.get("local_bridge_connections") or 0),
            runtime_tasks=int(revocations.get("runtime_tasks") or 0),
            pending_approvals=int(revocations.get("pending_approvals") or 0),
            runtime_task_signals=tuple(
                _runtime_task_signal_from_dict(value)
                for value in details.get("runtime_task_signals", [])
                if isinstance(value, dict) and value.get("task_id")
            ),
        ),
        request_id=clean_request_id,
    )


async def _lock_owned_agents(
    db: AsyncSession,
    *,
    target_user_id: uuid.UUID,
    tenant_id: uuid.UUID,
) -> list[Agent]:
    # FOR NO KEY UPDATE, not FOR UPDATE: the protected property is
    # serialization of Agent ownership/status mutation against other agent
    # writers, which this strength fully enforces. FOR UPDATE additionally
    # blocks FOR KEY SHARE — the only lock an in-flight transcript append
    # needs on the agents row via the ``chat_transcript_events.agent_id``
    # FK — so FOR UPDATE here would put this outer offboarding transaction
    # (agents row lock held across ``revoke_user_authority``'s session
    # advisories) on the row → advisory side of the global order and
    # deadlock a concurrent user turn (reproduced by the CC6 outer
    # offboarding probe). FK child insertion does not mutate the parent, so
    # admitting it does not weaken the offboarding authority.
    result = await db.execute(
        select(Agent)
        .where(Agent.tenant_id == tenant_id, agent_owned_by_clause(target_user_id))
        .order_by(Agent.id.asc())
        .with_for_update(key_share=True)
    )
    return list(result.scalars().all())


async def revoke_user_authority(
    db: AsyncSession,
    *,
    target_user: User,
    actor_user: User,
    now: datetime,
) -> AuthorityRevocationReceipt:
    tenant_id = target_user.tenant_id
    target_user_id = target_user.id

    # Canonical advisory-first batch order: the shared terminal settlement
    # below acquires each task's session advisory, so THIS caller must hold
    # every affected session advisory BEFORE taking the RuntimeTask row locks
    # — locking the rows first would be the row → advisory side of the global
    # order and deadlocks against any concurrent advisory-first writer of the
    # same session (in-flight transcript append, Stop fence, canonical
    # web-chat terminal writer). Sorted multi-session acquisition keeps two
    # batch writers from cycling among themselves.
    from app.services.runtime_terminal_settlement import lock_runtime_task_batch_with_session_authority

    # Canonical advisory → row batch order with late-admission closure: the
    # helper holds every affected session advisory before the first row lock
    # and restarts under a savepoint when a task is admitted between its
    # prescan and the FOR UPDATE batch, so the newcomer's session advisory is
    # acquired BEFORE its row. The previous trailing ``late_session_ids``
    # acquisition took advisories while rows were already held — a real
    # row → advisory edge (demonstrated deadlock by the CC5 late-admission
    # probe) — and is gone.
    revocable_statuses = ("pending", "running", "suspended", "resumable")
    runtime_tasks = await lock_runtime_task_batch_with_session_authority(
        db,
        statement=select(RuntimeTask)
        .where(
            RuntimeTask.tenant_id == tenant_id,
            RuntimeTask.root_user_id == target_user_id,
            RuntimeTask.status.in_(revocable_statuses),
        )
        .order_by(RuntimeTask.id.asc()),
    )
    runtime_task_signals: list[RuntimeTaskRevocationSignal] = []
    business_tasks_by_runtime_id: dict[uuid.UUID, Task] = {}
    if runtime_tasks:
        business_tasks_by_runtime_id = {
            business_task.active_runtime_task_id: business_task
            for business_task in (
                await db.execute(
                    select(Task)
                    .where(
                        Task.tenant_id == tenant_id,
                        Task.active_runtime_task_id.in_([task.id for task in runtime_tasks]),
                    )
                    .with_for_update()
                )
            )
            .scalars()
            .all()
            if business_task.active_runtime_task_id is not None
        }
    from app.services.runtime_terminal_settlement import settle_and_enqueue_runtime_task_terminal

    for task in runtime_tasks:
        previous_status = str(task.status)
        original_metadata = dict(task.metadata_json or {})
        business_task = business_tasks_by_runtime_id.get(task.id)
        business_binding_matches = bool(
            business_task is not None
            and task.task_type == "business_task"
            and str(original_metadata.get("business_task_id") or "") == str(business_task.id)
            and task.parent_agent_id == business_task.agent_id
        )
        if business_binding_matches:
            from app.services.business_task_runtime import apply_business_task_cancellation

            await apply_business_task_cancellation(
                db=db,
                task=business_task,
                runtime_task=task,
                cancelled_by_user_id=actor_user.id,
                reason="Root User was offboarded; previous execution authority was revoked.",
                completed_at=now,
            )
        else:
            task.status = "needs_reconciliation" if previous_status == "running" else "killed"
            task.claim_version = int(task.claim_version or 0) + 1
            task.claimed_by = None
            task.claim_expires_at = None
            task.completed_at = now
        task.budget_terminal_reason = "root_user_offboarded"
        task.metadata_json = {
            **dict(task.metadata_json or {}),
            "authority_revoked": True,
            "authority_revocation_reason": "root_user_offboarded",
            "authority_revoked_user_id": str(target_user_id),
            "authority_revoked_by_user_id": str(actor_user.id),
            "authority_revoked_at": now.isoformat(),
            "pre_revocation_status": previous_status,
            "side_effect_state": "unknown" if previous_status == "running" else "not_started",
        }
        business_task_id = business_task.id if business_binding_matches else None
        raw_business_task_id = original_metadata.get("business_task_id")
        if raw_business_task_id:
            try:
                business_task_id = uuid.UUID(str(raw_business_task_id))
            except ValueError:
                business_task_id = None
        runtime_task_signals.append(
            RuntimeTaskRevocationSignal(
                task_id=task.id,
                task_type=str(task.task_type),
                parent_agent_id=task.parent_agent_id,
                parent_session_id=task.parent_session_id,
                business_task_id=business_task_id,
            )
        )
        await settle_and_enqueue_runtime_task_terminal(
            db,
            task,
            terminal_source="user_offboarding_service:authority_revocation",
            root_reason_code="root_user_offboarded",
        )

    pending_approvals = list(
        (
            await db.execute(
                select(ApprovalRequest)
                .where(
                    ApprovalRequest.tenant_id == tenant_id,
                    ApprovalRequest.requested_by == target_user_id,
                    ApprovalRequest.status == "pending",
                )
                .order_by(ApprovalRequest.id.asc())
                .with_for_update()
            )
        )
        .scalars()
        .all()
    )
    for approval in pending_approvals:
        approval.status = "rejected"
        approval.execution_status = "rejected"
        approval.resolved_at = now
        approval.resolved_by = actor_user.id
        approval.execution_result = "Request rejected because the requesting User was offboarded."
        approval.execution_receipt = {
            **dict(approval.execution_receipt or {}),
            "status": "rejected",
            "side_effect_state": "not_started",
            "reason": "requesting_user_offboarded",
            "resolved_by_user_id": str(actor_user.id),
        }

    agent_permissions = _rowcount(
        await db.execute(
            delete(AgentPermission).where(
                AgentPermission.tenant_id == tenant_id,
                AgentPermission.scope_type == "user",
                AgentPermission.scope_id == target_user_id,
            )
        )
    )
    resource_permissions = _rowcount(
        await db.execute(
            delete(ResourcePermission).where(
                ResourcePermission.tenant_id == tenant_id,
                ResourcePermission.principal_type == "user",
                ResourcePermission.principal_id == target_user_id,
            )
        )
    )
    knowledge_grants = _rowcount(
        await db.execute(
            update(KnowledgeGrant)
            .where(
                KnowledgeGrant.tenant_id == tenant_id,
                KnowledgeGrant.revoked_at.is_(None),
                (
                    ((KnowledgeGrant.scope_type == "person") & (KnowledgeGrant.scope_id == target_user_id))
                    | ((KnowledgeGrant.grantee_type == "user") & (KnowledgeGrant.grantee_id == target_user_id))
                    | (KnowledgeGrant.requester_user_id == target_user_id)
                ),
            )
            .values(revoked_at=now, revoked_by_user_id=actor_user.id)
        )
    )
    for account_model, grant_model in (
        (EmailAccount, EmailAccountGrant),
        (CustomApiAccount, CustomApiAccountGrant),
        (MCPServer, MCPAccountGrant),
    ):
        values = {"config_json": {}, "auth_status": "none", "status": "needs_auth"} if account_model is MCPServer else {
            "config": {}, "version": account_model.version + 1}
        await db.execute(update(account_model).where(account_model.tenant_id == tenant_id,
            account_model.owner_user_id == target_user_id).values(**values))
        owned_accounts = select(account_model.id).where(
            account_model.tenant_id == tenant_id, account_model.owner_user_id == target_user_id,
        )
        await db.execute(
            update(grant_model).where(
                grant_model.tenant_id == tenant_id,
                grant_model.enabled.is_(True),
                (grant_model.requester_user_id == target_user_id) | grant_model.account_id.in_(owned_accounts),
            ).values(enabled=False, version=grant_model.version + 1)
        )
    refresh_tokens = _rowcount(
        await db.execute(
            update(RefreshToken)
            .where(RefreshToken.user_id == target_user_id, RefreshToken.revoked.is_(False))
            .values(revoked=True)
        )
    )

    principal_ids = list(
        (
            await db.execute(
                select(ExternalPrincipal.id).where(
                    ExternalPrincipal.tenant_id == tenant_id,
                    ExternalPrincipal.linked_user_id == target_user_id,
                )
            )
        )
        .scalars()
        .all()
    )
    for principal_id in principal_ids:
        await unlink_external_principal(
            db,
            tenant_id=tenant_id,
            principal_id=principal_id,
            actor_user_id=actor_user.id,
            reason=f"User offboarding: {target_user_id}",
        )

    # Fail closed even for legacy channel bindings that predate an
    # ExternalPrincipal row.
    channel_configs = list(
        (
            await db.execute(
                select(ChannelConfig)
                .where(
                    ChannelConfig.tenant_id == tenant_id,
                    ChannelConfig.self_identity_user_id == target_user_id,
                )
                .with_for_update()
            )
        )
        .scalars()
        .all()
    )
    for config in channel_configs:
        config.self_identity_user_id = None
        config.self_identity_verified_at = None
        config.is_connected = False
        if config.channel_type == "feishu":
            config.is_configured = False
        config.extra_config = {
            **dict(config.extra_config or {}),
            "connection_status": "identity_rebind_required",
            "identity_status": "rebind_required",
        }

    local_bridge_connections = _rowcount(
        await db.execute(
            update(LocalAgentBridgeConnection)
            .where(
                LocalAgentBridgeConnection.tenant_id == tenant_id,
                LocalAgentBridgeConnection.user_id == target_user_id,
                LocalAgentBridgeConnection.status == "active",
            )
            .values(status="revoked", revoked_at=now)
        )
    )
    await db.execute(
        update(LocalAgentBridgePairingSession)
        .where(
            LocalAgentBridgePairingSession.tenant_id == tenant_id,
            LocalAgentBridgePairingSession.user_id == target_user_id,
            LocalAgentBridgePairingSession.status.in_(("pending", "approved")),
        )
        .values(status="rejected")
    )
    await db.execute(
        update(LocalAgentChannel)
        .where(LocalAgentChannel.tenant_id == tenant_id, LocalAgentChannel.owner_user_id == target_user_id)
        .values(status="offline")
    )
    await db.execute(
        update(LocalAgentChannelSession)
        .where(
            LocalAgentChannelSession.tenant_id == tenant_id,
            LocalAgentChannelSession.owner_user_id == target_user_id,
            LocalAgentChannelSession.status == "active",
        )
        .values(status="closed")
    )
    await db.execute(
        update(LocalAgentChannelWsTicket)
        .where(
            LocalAgentChannelWsTicket.tenant_id == tenant_id,
            LocalAgentChannelWsTicket.user_id == target_user_id,
            LocalAgentChannelWsTicket.consumed_at.is_(None),
        )
        .values(consumed_at=now)
    )

    return AuthorityRevocationReceipt(
        agent_permissions=agent_permissions,
        resource_permissions=resource_permissions,
        knowledge_grants=knowledge_grants,
        refresh_tokens=refresh_tokens,
        external_principals=len(principal_ids),
        local_bridge_connections=local_bridge_connections,
        runtime_tasks=len(runtime_tasks),
        pending_approvals=len(pending_approvals),
        runtime_task_signals=tuple(runtime_task_signals),
    )


def _validate_successor(*, target_user: User, successor: User) -> None:
    if successor.id == target_user.id:
        raise HTTPException(status_code=400, detail="Successor must be a different user")
    if not successor.is_active:
        raise HTTPException(status_code=400, detail="Successor must be active")
    if successor.tenant_id != target_user.tenant_id:
        raise HTTPException(status_code=400, detail="Successor must belong to the same company")


OFFBOARDING_KNOWLEDGE_PROCESSING_MESSAGE = "知识仍在处理中，请一两分钟后重试。"


async def _offboarding_knowledge_processing(db, *, tenant_id, user_ids) -> bool:
    return bool((await db.scalars(select(KnowledgeIndexJob.id).where(
        KnowledgeIndexJob.tenant_id == tenant_id, KnowledgeIndexJob.scope_type == "person",
        KnowledgeIndexJob.scope_id.in_(user_ids),
        KnowledgeIndexJob.status.in_(("queued", "claimed", "running"))).limit(1))).all())


async def offboard_loaded_user(
    db: AsyncSession,
    *,
    target_user: User,
    successor: User,
    actor: User,
    expected_agent_ids: list[uuid.UUID],
    reason: str,
    request_id: str,
) -> UserOffboardingReceipt:
    """Transfer responsibilities, revoke authority, then deactivate one User."""

    clean_reason = str(reason or "").strip()
    clean_request_id = str(request_id or "").strip()
    if not clean_reason:
        raise HTTPException(status_code=400, detail="Offboarding reason is required")
    if not clean_request_id:
        raise HTTPException(status_code=400, detail="Offboarding request_id is required")
    if target_user.tenant_id is None:
        raise HTTPException(status_code=409, detail="Target user has no company")
    if target_user.role == "platform_admin":
        raise HTTPException(status_code=400, detail="Platform administrators cannot be offboarded from a tenant")
    if target_user.id == actor.id:
        raise HTTPException(status_code=400, detail="Administrators cannot offboard their own account")
    _validate_successor(target_user=target_user, successor=successor)

    agents = await _lock_owned_agents(
        db,
        target_user_id=target_user.id,
        tenant_id=target_user.tenant_id,
    )
    current_agent_ids = [agent.id for agent in agents]
    if set(current_agent_ids) != set(expected_agent_ids):
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail={
                "code": "offboarding_preview_stale",
                "expected_agent_ids": sorted(str(value) for value in expected_agent_ids),
                "current_agent_ids": sorted(str(value) for value in current_agent_ids),
            },
        )

    if await _offboarding_knowledge_processing(db, tenant_id=target_user.tenant_id,
        user_ids=[target_user.id, successor.id]):
        raise HTTPException(status_code=409, detail={"code": "offboarding_knowledge_processing", "retryable": True,
            "message": OFFBOARDING_KNOWLEDGE_PROCESSING_MESSAGE})

    transferred_agent_ids: list[uuid.UUID] = []
    # Advisory (inside revoke) must be held before any Trigger row lock.
    # The handover audit is inserted only after quarantine, so the append-only
    # audit_logs trigger never sees an UPDATE of quarantined_trigger_ids.
    with defer_agent_handover_audits() as handover_audits:
        for agent in agents:
            receipt = await transfer_loaded_agent_owner(
                db,
                agent=agent,
                new_owner=successor,
                actor=actor,
                reason=clean_reason,
                expected_owner_id=target_user.id,
                mode="user_offboarding",
                request_id=clean_request_id,
                flush=False,
            )
            if receipt.status == "transferred":
                transferred_agent_ids.append(agent.id)

    # Files inside a bot are company assets and move with it (plan 3.2). A workspace file's owner lives only in its
    # manifest, so re-own the leaver's manifests in the bots that moved. root_session_id stays: the conversation is a
    # company record with its own privacy, and file ownership never opens it.
    reowned_manifest_ids = [
        str(manifest_id)
        for manifest_id in (await db.scalars(
            update(WorkspaceResourceManifest)
            .where(
                WorkspaceResourceManifest.tenant_id == target_user.tenant_id,
                WorkspaceResourceManifest.agent_id.in_(transferred_agent_ids),
                WorkspaceResourceManifest.owner_user_id == target_user.id,
            )
            .values(owner_user_id=successor.id)
            .returning(WorkspaceResourceManifest.id)
            .execution_options(synchronize_session=False)
        )).all()
    ]
    workspace_files_reowned = len(reowned_manifest_ids)
    if reowned_manifest_ids:
        # An uploaded file's original attachment keeps its own copy of the owner, and every read or reuse of the
        # original requires it to equal the manifest owner (channel_originals, original_input_refs). Move it with the
        # file, or the original turns unreadable after offboarding, for an admin too. Same links as original_input_refs.
        await db.execute(
            update(StorageBlobRef)
            .where(
                StorageBlobRef.tenant_id == target_user.tenant_id,
                StorageBlobRef.purpose == "original_attachment",
                StorageBlobRef.metadata_json["owner_user_id"].astext == str(target_user.id),
                ((StorageBlobRef.owner_type == "channel_upload") & StorageBlobRef.owner_id.in_(reowned_manifest_ids))
                | (
                    (StorageBlobRef.owner_type == "chat_upload")
                    & StorageBlobRef.metadata_json["workspace_manifest_id"].astext.in_(reowned_manifest_ids)
                ),
            )
            .values(metadata_json=StorageBlobRef.metadata_json.op("||")(
                cast({"owner_user_id": str(successor.id)}, JSONB)))
            .execution_options(synchronize_session=False)
        )

    now = datetime.now(timezone.utc)
    grants = (await db.scalars(select(KnowledgeGrant).where(KnowledgeGrant.tenant_id == target_user.tenant_id,
        KnowledgeGrant.scope_type == "person", KnowledgeGrant.scope_id == target_user.id,
        KnowledgeGrant.grantee_type == "agent", KnowledgeGrant.grantee_id.in_(current_agent_ids),
        KnowledgeGrant.requester_user_id == target_user.id, KnowledgeGrant.revoked_at.is_(None)).with_for_update())).all()
    document_ids = (await db.scalars(select(KnowledgeDocument.id).where(
        KnowledgeDocument.tenant_id == target_user.tenant_id, KnowledgeDocument.scope_type == "person",
        KnowledgeDocument.scope_id == target_user.id))).all() if any(grant.resource_type == "scope" for grant in grants) else []
    for grant in grants:
        if grant.resource_type == "document":
            grant.scope_id = grant.requester_user_id = successor.id
        else:
            for document_id in document_ids:
                values = {col.name: getattr(grant, col.name) for col in KnowledgeGrant.__table__.columns
                    if col.name not in {"id", "scope_id", "requester_user_id", "resource_type", "resource_id", "document_id", "binding_key"}}
                db.add(KnowledgeGrant(**values, scope_id=successor.id, requester_user_id=successor.id,
                    resource_type="document", resource_id=document_id, document_id=document_id,
                    binding_key=f"offboard:{grant.id}:{document_id}"))
    revocations = await revoke_user_authority(
        db,
        target_user=target_user,
        actor_user=actor,
        now=now,
    )
    for audit in handover_audits:
        quarantined_trigger_ids = await quarantine_transferred_trigger_authority(
            db,
            agent_id=audit.agent_id,
            previous_owner_id=target_user.id,
        )
        audit.details = {
            **dict(audit.details or {}),
            "quarantined_trigger_ids": [str(value) for value in quarantined_trigger_ids],
        }
    from app.services.offboarding_notice import transfer_knowledge_and_notify

    handover_details = await transfer_knowledge_and_notify(db, target_user=target_user, successor=successor, agents=agents,
        handover_audits=handover_audits)
    db.add_all(handover_audits)
    was_active = bool(target_user.is_active)
    target_user.is_active = False
    db.add(
        AuditLog(
            user_id=actor.id,
            tenant_id=target_user.tenant_id,
            action="user:offboarded",
            details={
                "schema": "hive.user_offboarding.v1",
                "target_user_id": str(target_user.id),
                "successor_user_id": str(successor.id),
                "expected_agent_ids": [str(value) for value in expected_agent_ids],
                "transferred_agent_ids": [str(value) for value in transferred_agent_ids],
                **handover_details,
                "workspace_files_reowned": workspace_files_reowned,
                "revocations": {
                    "agent_permissions": revocations.agent_permissions,
                    "resource_permissions": revocations.resource_permissions,
                    "knowledge_grants": revocations.knowledge_grants,
                    "refresh_tokens": revocations.refresh_tokens,
                    "external_principals": revocations.external_principals,
                    "local_bridge_connections": revocations.local_bridge_connections,
                    "runtime_tasks": revocations.runtime_tasks,
                    "pending_approvals": revocations.pending_approvals,
                },
                "runtime_task_signals": [
                    _runtime_task_signal_to_dict(value) for value in revocations.runtime_task_signals
                ],
                "reason": clean_reason,
                "request_id": clean_request_id,
                "already_inactive": not was_active,
            },
        )
    )
    await db.flush()
    return UserOffboardingReceipt(
        status="deactivated" if was_active else "already_inactive",
        user_id=target_user.id,
        successor_user_id=successor.id,
        transferred_agent_ids=transferred_agent_ids,
        revocations=revocations,
        request_id=clean_request_id,
    )


async def build_user_offboarding_preview(
    db: AsyncSession,
    *,
    target_user: User,
    actor: User,
    successor_user_id: uuid.UUID | None = None,
) -> UserOffboardingPreview:
    if target_user.tenant_id is None:
        raise HTTPException(status_code=409, detail="Target user has no company")
    tenant_id = target_user.tenant_id
    agents = list(
        (
            await db.execute(
                select(Agent)
                .where(Agent.tenant_id == tenant_id, agent_owned_by_clause(target_user.id))
                .order_by(Agent.name.asc(), Agent.id.asc())
            )
        )
        .scalars()
        .all()
    )
    successors = list(
        (
            await db.execute(
                select(User)
                .where(
                    User.tenant_id == tenant_id,
                    User.is_active.is_(True),
                    User.id != target_user.id,
                )
                .order_by(User.display_name.asc(), User.username.asc())
            )
        )
        .scalars()
        .all()
    )

    async def count_where(model, *clauses) -> int:
        result = await db.execute(select(func.count()).select_from(model).where(*clauses))
        return int(result.scalar() or 0)

    knowledge_clause = (
        ((KnowledgeGrant.scope_type == "person") & (KnowledgeGrant.scope_id == target_user.id))
        | ((KnowledgeGrant.grantee_type == "user") & (KnowledgeGrant.grantee_id == target_user.id))
        | (KnowledgeGrant.requester_user_id == target_user.id)
    )
    default_successor_id = actor.id if actor.tenant_id == tenant_id and actor.id != target_user.id else None
    if default_successor_id not in {user.id for user in successors}:
        default_successor_id = None
    successor = next((user for user in successors if user.id == (successor_user_id or default_successor_id)), None)
    if successor_user_id is not None and successor is None:
        raise HTTPException(status_code=400, detail="Successor must be an active member of the same company")
    from app.services.offboarding_notice import preview_handover

    blockers = [] if successors else ["No active company member can receive ownership"]
    if await _offboarding_knowledge_processing(db, tenant_id=tenant_id,
        user_ids=[target_user.id, successor.id] if successor else [target_user.id]):
        blockers.append(OFFBOARDING_KNOWLEDGE_PROCESSING_MESSAGE)
    return UserOffboardingPreview(
        user_id=target_user.id,
        display_name=target_user.display_name,
        is_active=target_user.is_active,
        owned_agents=[
            {
                "id": str(agent.id),
                "name": agent.name,
                "status": str(agent.status),
                "agent_class": str(agent.agent_class),
            }
            for agent in agents
        ],
        eligible_successors=[
            {
                "id": str(user.id),
                "display_name": user.display_name,
                "email": user.email,
                "role": user.role,
            }
            for user in successors
        ],
        default_successor_id=default_successor_id,
        agent_permissions=await count_where(
            AgentPermission,
            AgentPermission.tenant_id == tenant_id,
            AgentPermission.scope_type == "user",
            AgentPermission.scope_id == target_user.id,
        ),
        resource_permissions=await count_where(
            ResourcePermission,
            ResourcePermission.tenant_id == tenant_id,
            ResourcePermission.principal_type == "user",
            ResourcePermission.principal_id == target_user.id,
        ),
        knowledge_grants=await count_where(
            KnowledgeGrant,
            KnowledgeGrant.tenant_id == tenant_id,
            KnowledgeGrant.revoked_at.is_(None),
            knowledge_clause,
        ),
        refresh_tokens=await count_where(
            RefreshToken,
            RefreshToken.user_id == target_user.id,
            RefreshToken.revoked.is_(False),
        ),
        external_principals=await count_where(
            ExternalPrincipal,
            ExternalPrincipal.tenant_id == tenant_id,
            ExternalPrincipal.linked_user_id == target_user.id,
        ),
        local_bridge_connections=await count_where(
            LocalAgentBridgeConnection,
            LocalAgentBridgeConnection.tenant_id == tenant_id,
            LocalAgentBridgeConnection.user_id == target_user.id,
            LocalAgentBridgeConnection.status == "active",
        ),
        runtime_tasks=await count_where(
            RuntimeTask,
            RuntimeTask.tenant_id == tenant_id,
            RuntimeTask.root_user_id == target_user.id,
            RuntimeTask.status.in_(("pending", "running", "suspended", "resumable")),
        ),
        pending_approvals=await count_where(
            ApprovalRequest,
            ApprovalRequest.tenant_id == tenant_id,
            ApprovalRequest.requested_by == target_user.id,
            ApprovalRequest.status == "pending",
        ),
        handover=await preview_handover(db, target_user=target_user, agents=agents, successor=successor),
        blockers=blockers,
    )


async def publish_user_authority_runtime_cancellations(
    *,
    user_id: uuid.UUID,
    revocations: AuthorityRevocationReceipt,
) -> None:
    """Best-effort wakeups after a User authority revocation is committed.

    The DB status and claim-version fence are authoritative. Redis signals only
    shorten the stop latency for work already executing in another process.
    """

    from app.services.runtime_control_bus import (
        publish_business_task_cancel,
        publish_delegation_cancel,
        publish_subagent_cancel,
        publish_web_chat_cancel,
    )

    chat_task_types = {"web_chat_turn", "goal_continuation", "team_member", "advanced_plan", "a2a_continuation"}
    signal_limit = asyncio.Semaphore(16)

    async def publish_one(signal: RuntimeTaskRevocationSignal) -> None:
        async with signal_limit:
            try:
                if (
                    signal.task_type in chat_task_types
                    and signal.parent_agent_id is not None
                    and signal.parent_session_id
                ):
                    await publish_web_chat_cancel(
                        run_id=signal.task_id,
                        agent_id=signal.parent_agent_id,
                        session_id=signal.parent_session_id,
                        user_id=user_id,
                    )
                elif signal.task_type == "business_task" and signal.business_task_id is not None:
                    await publish_business_task_cancel(
                        task_id=signal.business_task_id,
                        runtime_task_id=signal.task_id,
                    )
                elif signal.task_type in {"delegation", "a2a_delegation"}:
                    await publish_delegation_cancel(
                        task_id=signal.task_id.hex,
                        parent_agent_id=signal.parent_agent_id,
                    )
                elif signal.task_type == "subagent":
                    await publish_subagent_cancel(
                        run_id=signal.task_id,
                        parent_agent_id=signal.parent_agent_id,
                    )
            except Exception as exc:  # noqa: BLE001 - the durable fence already revoked authority.
                logger.warning(
                    "User offboarding runtime cancellation wakeup failed for %s: %s",
                    signal.task_id,
                    exc,
                )

    await asyncio.gather(*(publish_one(signal) for signal in revocations.runtime_task_signals))


async def publish_user_offboarding_runtime_cancellations(receipt: UserOffboardingReceipt) -> None:
    await publish_user_authority_runtime_cancellations(
        user_id=receipt.user_id,
        revocations=receipt.revocations,
    )
