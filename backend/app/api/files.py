"""File management API routes for agent workspaces."""

import asyncio
import hashlib
import io
import os
import tempfile
import uuid
from pathlib import Path
from urllib.parse import quote

from fastapi import (
    APIRouter,
    Depends,
    File as FastFile,
    HTTPException,
    Query,
    Request,
    UploadFile as UploadFileType,
    status,
)
from fastapi.responses import FileResponse, Response
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer
from pydantic import BaseModel, Field, model_validator
from starlette.background import BackgroundTask

from app.config import get_settings
from app.core.permissions import (
    check_agent_access,
    check_agent_operator_reachability,
    require_agent_manage_access,
)
from app.core.resource_authority import normalize_workspace_resource_path
from app.core.security import get_current_user
from app.database import _current_tenant_id, get_db, pin_rls_tenant_context
from app.models.audit import AuditLog
from app.models.chat_artifact import ChatArtifact
from app.models.chat_session import ChatSession
from app.models.user import User
from app.services.chat_artifact_delivery import (
    is_chat_artifact_snapshot_storage_path,
    read_chat_artifact_snapshot_content,
    resolve_chat_artifact_file,
)
from app.services.file_download_tokens import (
    InvalidChannelFileDownloadToken,
    NotChannelFileDownloadToken,
    verify_channel_file_download_token,
)
from app.services.external_capabilities.skill_source_adapter import stage_remote_external_skill_source_review
from sqlalchemy import or_, select
from sqlalchemy.ext.asyncio import AsyncSession

settings = get_settings()
router = APIRouter(prefix="/agents/{agent_id}/files", tags=["files"])


class FileInfo(BaseModel):
    name: str
    path: str
    is_dir: bool
    size: int = 0
    modified_at: str = ""
    authority_source: str | None = None
    operator_view: bool = False


class FileContent(BaseModel):
    path: str
    content: str
    uses_snapshot: bool | None = None
    legacy_current_file_fallback: bool | None = None
    workspace_changed: bool | None = None
    snapshot_hash: str | None = None
    content_hash: str | None = None
    content_revision: int | None = None
    authority_source: str | None = None
    operator_view: bool = False


class FileWrite(BaseModel):
    model_config = {"extra": "forbid"}

    content: str
    expected_current_hash: str | None = Field(default=None, pattern=r"^[0-9a-f]{64}$")


class FileVersionCurrentState(BaseModel):
    exists: bool
    content_hash: str | None = None
    size: int = 0


class FileVersionSummary(BaseModel):
    version_id: str
    created_at: str
    state: str
    size: int
    content_hash: str | None = None
    restorable: bool


class FileVersionPage(BaseModel):
    path: str
    current: FileVersionCurrentState
    versions: list[FileVersionSummary]
    total: int
    offset: int
    limit: int
    has_more: bool
    coverage_complete: bool


class FileVersionContent(BaseModel):
    path: str
    version_id: str
    state: str
    content: str | None = None
    content_hash: str | None = None
    size: int
    is_binary: bool = False


class FileVersionRestoreRequest(BaseModel):
    expected_current_exists: bool
    expected_current_hash: str | None = Field(default=None, pattern=r"^[0-9a-f]{64}$")

    @model_validator(mode="after")
    def validate_expected_state(self):
        if self.expected_current_exists and self.expected_current_hash is None:
            raise ValueError("expected_current_hash is required when the current file exists")
        if not self.expected_current_exists and self.expected_current_hash is not None:
            raise ValueError("expected_current_hash must be null when the current file does not exist")
        return self


class FileVersionRestoreResult(BaseModel):
    status: str
    path: str
    version_id: str
    current: FileVersionCurrentState


_MAX_VERSION_SESSION_SCAN = 500


def _agent_base_dir(agent_id: uuid.UUID) -> Path:
    return Path(settings.AGENT_DATA_DIR) / str(agent_id)


def _is_within_path(path: Path, root: Path) -> bool:
    try:
        path.resolve().relative_to(root.resolve())
    except ValueError:
        return False
    return True


def _safe_path(agent_id: uuid.UUID, rel_path: str) -> Path:
    """Ensure the path is within the agent's directory (no path traversal)."""
    from app.services.workspace_resource_authority import WorkspaceAuthorityError, resolve_workspace_storage_path

    if is_chat_artifact_snapshot_storage_path(rel_path):
        raise HTTPException(
            status_code=403,
            detail={
                "code": "artifact_snapshot_raw_access_forbidden",
                "message": "Open the artifact by its authorized artifact id; edit its canonical workspace file.",
            },
        )
    try:
        return resolve_workspace_storage_path(_agent_base_dir(agent_id), rel_path)
    except WorkspaceAuthorityError as exc:
        raise _workspace_authority_http_error(exc) from exc


def _safe_agent_relative_path(agent_id: uuid.UUID, rel_path: str) -> Path:
    base = _agent_base_dir(agent_id)
    full = (base / rel_path).resolve()
    if not _is_within_path(full, base):
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Path traversal not allowed")
    return full


def _normalized_rel_path(path: str) -> str:
    try:
        return normalize_workspace_resource_path(path)
    except ValueError as exc:
        raise HTTPException(status_code=403, detail="File path escapes the Agent workspace") from exc


async def _authorize_session_source(db, user, agent_id, path, operator_view, operator_reason):
    from app.services.workspace_resource_authority import WorkspaceAuthorityError, authorize_browser_session_source

    try:
        return await authorize_browser_session_source(
            db, user, agent_id=agent_id, path=path, operator_view=operator_view, operator_reason=operator_reason
        )
    except WorkspaceAuthorityError as exc:
        raise _workspace_authority_http_error(exc) from exc


def _is_governed_memory_path(path: str) -> bool:
    normalized = _normalized_rel_path(path)
    return normalized == "memory" or normalized.startswith("memory/")


def _is_user_workspace_path(path: str) -> bool:
    normalized = _normalized_rel_path(path)
    return normalized == "workspace" or normalized.startswith("workspace/")


def _require_workspace_file_path(path: str) -> str:
    normalized = _normalized_rel_path(path)
    if not normalized.startswith("workspace/") or normalized == "workspace":
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail={"code": "workspace_file_path_required", "message": "Choose one file below workspace/."},
        )
    return normalized


def _content_receipt_http_error(exc) -> HTTPException:
    return HTTPException(
        status_code=exc.status_code, detail={"code": exc.code, "message": str(exc), "retryable": False}
    )


async def _owner_private_version_read(db: AsyncSession, user: User, decision, tenant_id: uuid.UUID) -> bool:
    """RL1 owner rule for an older version: the reader owns the file and it is private work (no grant, admin or operator view).

    The file's own records must show it: a private manifest and, when a root conversation made it, that conversation is a
    private root of this tenant and the reader's own. A file made outside any conversation (upload, PUT files/content,
    /office/create) has no root; there the reader must own the file itself.
    """
    from app.core.resource_authority import is_private_resource_owner

    if decision.authority_source not in {"resource_owner", "root_session_owner"}:
        return False
    if decision.manifest is None or decision.manifest.audience_kind not in {None, "private"}:
        return False
    if decision.root_session_id is None:
        return decision.authority_source == "resource_owner"
    session = await db.get(ChatSession, decision.root_session_id)
    return (
        session is not None
        and session.tenant_id == tenant_id
        and session.audience_kind in {None, "private"}
        and session.root_session_id in {None, session.id}
        and await is_private_resource_owner(db, session, reader_id=user.id, authority_source=decision.authority_source)
    )


def _workspace_content_hash(agent_id: uuid.UUID, path: str) -> str:
    from app.services.workspace_resource_authority import open_workspace_file

    with open_workspace_file(_agent_base_dir(agent_id), path) as source:
        return hashlib.file_digest(source, "sha256").hexdigest()


def _workspace_authority_http_error(exc: Exception) -> HTTPException:
    from app.services.workspace_resource_authority import WorkspaceAuthorityError

    if not isinstance(exc, WorkspaceAuthorityError):
        return HTTPException(status_code=403, detail=str(exc))
    status_code = {
        "workspace_resource_not_found": 404,
        "workspace_resource_changed": 409,
        "workspace_storage_unavailable": 503,
    }.get(exc.code, 403)
    return HTTPException(
        status_code=status_code,
        detail={"code": exc.code, "message": exc.message},
    )


class _WorkspaceDownloadResponse(FileResponse):
    def __init__(self, snapshot_dir, path: Path, filename: str):
        self._snapshot_dir = snapshot_dir
        super().__init__(str(path), filename=filename, background=BackgroundTask(snapshot_dir.cleanup))

    async def __call__(self, scope, receive, send):
        try:
            await super().__call__(scope, receive, send)
        finally:
            # FileResponse skips background cleanup on send failure and invalid ranges.
            self._snapshot_dir.cleanup()


async def _workspace_download_response(agent_id, path, filename, expected_sha256=None):
    from app.services.workspace_resource_authority import WorkspaceAuthorityError, snapshot_workspace_file

    try:
        snapshot_dir, delivery_path = await asyncio.to_thread(
            snapshot_workspace_file,
            _agent_base_dir(agent_id),
            path,
            expected_sha256,
        )
    except WorkspaceAuthorityError as exc:
        raise _workspace_authority_http_error(exc) from exc
    return _WorkspaceDownloadResponse(snapshot_dir, delivery_path, filename)


def _managed_system_path_message(path: str) -> str | None:
    normalized = _normalized_rel_path(path)
    if _is_governed_memory_path(normalized):
        return "memory/ is governed by the Memory Control Plane; use memory APIs instead of raw file writes."
    top_level = normalized.split("/", 1)[0]
    messages = {
        "logs": "logs/ is managed by platform services; raw file writes and deletes are not allowed.",
        "evolution": (
            "evolution/ is managed by platform services; use Skill Candidate Packages and governed APIs "
            "instead of raw file writes."
        ),
        "runtime_artifacts": (
            "runtime_artifacts/ is managed by platform services; raw file writes and deletes are not allowed."
        ),
    }
    return messages.get(top_level)


_ROOT_FILE_WRITE_ALLOWLIST: set[str] = set()
_ROOT_PREFIX_WRITE_ALLOWLIST = {"workspace", "skills"}
_ENTERPRISE_ASSET_PREFIX_MESSAGES = {
    "subagents": "subagents/ contains enterprise Sub-agent assets; use governed Sub-agent APIs instead of raw file writes.",
    "enterprise_info": (
        "enterprise_info/ is generated read-only company context; only company_profile.md and org_structure.md are exposed."
    ),
}
_ROOT_MANAGED_FILE_MESSAGES = {
    "soul.md": (
        "soul.md is governed by Dream/Soul promotion; direct file API writes are refused. "
        "Dream must produce soul.md.next and the promotion gate performs the audited commit."
    ),
    "HEARTBEAT.md": "HEARTBEAT.md is a platform template; heartbeat protocol updates must ship through system templates.",
    "DREAM.md": "DREAM.md is a platform template; dream protocol updates must ship through system templates.",
    "state.json": "state.json is a retired legacy runtime snapshot; runtime state belongs under runtime_artifacts/.",
    "tasks.json": "tasks.json is a read-only DB Task snapshot; use task APIs or Work Ledger tools instead.",
}


def _root_write_guard_message(path: str) -> str | None:
    normalized = _normalized_rel_path(path)
    if not normalized:
        return "Missing file path. Write deliverables under workspace/."
    if normalized in _ROOT_FILE_WRITE_ALLOWLIST:
        return None
    managed_file_message = _ROOT_MANAGED_FILE_MESSAGES.get(normalized)
    if managed_file_message:
        return managed_file_message
    top_level = normalized.split("/", 1)[0]
    enterprise_asset_message = _ENTERPRISE_ASSET_PREFIX_MESSAGES.get(top_level)
    if enterprise_asset_message:
        return enterprise_asset_message
    if "/" in normalized and top_level in _ROOT_PREFIX_WRITE_ALLOWLIST:
        return None
    if "/" not in normalized:
        return "Top-level work files are not allowed. Write deliverables under workspace/."
    if top_level not in _ROOT_PREFIX_WRITE_ALLOWLIST and not _managed_system_path_message(normalized):
        return f"{top_level}/ is not a writable agent file namespace."
    return None


def _skill_package_path_guard_message(path: str, *, operation: str) -> str | None:
    normalized = _normalized_rel_path(path)
    if not normalized.startswith("skills/"):
        return None
    del operation
    return (
        "Active skill packages are governed by Skill promotion. Direct file API writes, edits, uploads, "
        "and deletes under skills/ are refused; use save_skill to submit an activation candidate, or let "
        "Skill Distiller promote a verified SKILL.md.draft through Platform Skill Gate."
    )


def _raise_managed_path_write_guard(path: str) -> None:
    message = _managed_system_path_message(path)
    if message:
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail=message)
    root_message = _root_write_guard_message(path)
    if root_message:
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail=root_message)
    skill_message = _skill_package_path_guard_message(path, operation="write")
    if skill_message:
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail=skill_message)


def _raise_upload_path_guard(path: str, filename: str) -> None:
    normalized_dir = _normalized_rel_path(path)
    target = f"{normalized_dir.rstrip('/')}/{filename}" if normalized_dir else filename
    _raise_managed_path_write_guard(target)


def _is_hidden_browser_entry(entry: Path) -> bool:
    return entry.name.startswith(".")


def _raise_memory_write_guard() -> None:
    raise HTTPException(
        status_code=status.HTTP_403_FORBIDDEN,
        detail="memory/ is governed by the Memory Control Plane; use memory APIs instead of raw file writes.",
    )


def _raise_raw_memory_read_guard() -> None:
    raise HTTPException(
        status_code=status.HTTP_403_FORBIDDEN,
        detail="Raw memory files require manage access; use the Knowledge read model for governed memory reads.",
    )


def _raise_raw_system_read_guard(path: str, *, access_level: str) -> None:
    """Agent use permits execution, not browsing internal Agent state."""

    normalized = _normalized_rel_path(path)
    from app.services.workspace_resource_authority import is_recovery_manifest_storage_path

    if is_recovery_manifest_storage_path(normalized):
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Recovery Manifest storage is available only through its governed context resource.",
        )
    if not normalized:
        return
    top_level = normalized.split("/", 1)[0]
    if top_level in {"runtime_artifacts", "logs"}:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Runtime artifacts and logs are available only through their governed read models.",
        )
    if access_level not in {"use", "operator"} or _is_user_workspace_path(normalized):
        return
    raise HTTPException(
        status_code=status.HTTP_403_FORBIDDEN,
        detail=(
            "Raw Agent system files are not part of Agent use access. Use the scoped Knowledge, "
            "RuntimeTask, Skill, Activity, or Evolution read model instead."
        ),
    )


async def _authorized_workspace_version_sessions(
    *,
    agent_id: uuid.UUID,
    path: str,
    action: str,
    operator_view: bool,
    operator_reason: str | None,
    current_user: User,
    db: AsyncSession,
    for_update: bool = False,
):
    normalized = _require_workspace_file_path(path)
    agent_access = await (
        check_agent_operator_reachability(db, current_user, agent_id)
        if operator_view and action == "read"
        else check_agent_access(db, current_user, agent_id)
    )
    target = _safe_path(agent_id, normalized)
    from app.services.workspace_resource_authority import authorize_workspace_path

    try:
        decision = await authorize_workspace_path(
            db,
            current_user,
            agent_id=agent_id,
            path=normalized,
            action=action,
            path_exists=target.is_file(),
            allow_manager_override=operator_view,
            manager_override_reason=operator_reason,
            for_update=for_update,
            agent_access=agent_access,
        )
    except Exception as exc:
        raise _workspace_authority_http_error(exc) from exc

    query = select(ChatSession).where(
        ChatSession.agent_id == agent_id,
        ChatSession.transcript_metadata_json.is_not(None),
    )
    if decision.root_session_id is not None:
        query = query.where(
            or_(
                ChatSession.id == decision.root_session_id,
                ChatSession.root_session_id == decision.root_session_id,
            )
        )
    elif not decision.operator_view:
        query = query.where(ChatSession.user_id == (decision.owner_user_id or current_user.id))
    query = query.order_by(ChatSession.created_at.desc()).limit(_MAX_VERSION_SESSION_SCAN + 1)
    sessions = (await db.execute(query)).scalars().all()
    coverage_complete = len(sessions) <= _MAX_VERSION_SESSION_SCAN
    return agent_access, decision, list(sessions[:_MAX_VERSION_SESSION_SCAN]), coverage_complete


def _version_summary(record) -> FileVersionSummary:
    return FileVersionSummary(
        version_id=record.version_id,
        created_at=record.created_at,
        state=record.state,
        size=record.size,
        content_hash=record.content_hash,
        restorable=record.restorable,
    )


def _current_file_version_state(agent_id: uuid.UUID, path: str) -> dict:
    from app.services.session_workspace_snapshot import workspace_file_state

    try:
        return workspace_file_state(agent_id=agent_id, path=path)
    except ValueError as exc:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail={"code": "workspace_file_version_unavailable", "message": str(exc)},
        ) from exc


@router.get("/", response_model=list[FileInfo])
async def list_files(
    agent_id: uuid.UUID,
    path: str = "",
    operator_view: bool = False,
    operator_reason: str | None = None,
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    """List files and directories in an agent's file system."""
    _agent, access_level = await (
        check_agent_operator_reachability(db, current_user, agent_id)
        if operator_view
        else check_agent_access(db, current_user, agent_id)
    )
    _raise_raw_system_read_guard(path, access_level=access_level)
    if access_level in {"use", "operator"} and _is_governed_memory_path(path):
        _raise_raw_memory_read_guard()
    await _authorize_session_source(db, current_user, agent_id, path, operator_view, operator_reason)
    target = _safe_path(agent_id, path)

    scope = None
    if _is_user_workspace_path(path):
        from app.services.workspace_resource_authority import load_workspace_authority_scope

        try:
            scope = await load_workspace_authority_scope(
                db,
                current_user,
                agent_id=agent_id,
                operator_view=operator_view,
                operator_reason=operator_reason,
                agent_access=(_agent, access_level),
            )
        except Exception as exc:
            raise _workspace_authority_http_error(exc) from exc

    if not target.exists():
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Path not found")
    if not target.is_dir():
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Path is not a directory")

    items = []
    base_abs = _agent_base_dir(agent_id).resolve()
    for entry in sorted(target.iterdir(), key=lambda e: (not e.is_dir(), e.name)):
        if entry.name == ".gitkeep" or _is_hidden_browser_entry(entry):
            continue
        if access_level in {"use", "operator"} and not _normalized_rel_path(path) and entry.name != "workspace":
            continue
        if scope is not None and not scope.visible_child(path, entry.name, is_dir=entry.is_dir()):
            continue
        logical_rel = entry.relative_to(target).as_posix()
        logical_rel = f"{path.rstrip('/')}/{logical_rel}" if path else logical_rel
        try:
            source_authority = await _authorize_session_source(
                db, current_user, agent_id, logical_rel, operator_view, operator_reason
            )
            rel = _safe_path(agent_id, logical_rel).relative_to(base_abs).as_posix()
        except HTTPException as exc:
            if exc.status_code not in {403, 404}:
                raise
            continue
        stat = entry.stat()
        items.append(
            FileInfo(
                name=entry.name,
                path=rel,
                is_dir=entry.is_dir(),
                size=stat.st_size if entry.is_file() else 0,
                modified_at=str(stat.st_mtime),
                authority_source=scope.authority_source if scope is not None else source_authority,
                operator_view=bool(scope and scope.operator_view),
            )
        )
    return items


@router.get("/content", response_model=FileContent)
async def read_file(
    agent_id: uuid.UUID,
    path: str,
    operator_view: bool = False,
    operator_reason: str | None = None,
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    """Read the content of a file."""
    from app.services.workspace_resource_authority import (
        WorkspaceAuthorityError, open_readable_workspace_file, workspace_read_backing_path,
    )

    _agent, access_level = await (
        check_agent_operator_reachability(db, current_user, agent_id)
        if operator_view
        else check_agent_access(db, current_user, agent_id)
    )
    _raise_raw_system_read_guard(path, access_level=access_level)
    if access_level in {"use", "operator"} and _is_governed_memory_path(path):
        _raise_raw_memory_read_guard()
    source_authority = await _authorize_session_source(db, current_user, agent_id, path, operator_view, operator_reason)
    target = _safe_path(agent_id, path)
    resource_decision = None
    if _is_user_workspace_path(path):
        from app.services.workspace_resource_authority import authorize_workspace_path

        try:
            resource_decision = await authorize_workspace_path(
                db,
                current_user,
                agent_id=agent_id,
                path=path,
                action="read",
                path_exists=target.exists(),
                allow_manager_override=operator_view,
                manager_override_reason=operator_reason,
                agent_access=(_agent, access_level),
            )
        except Exception as exc:
            raise _workspace_authority_http_error(exc) from exc

    if not workspace_read_backing_path(target, path).is_file():
        # Known agent files return empty content instead of 404
        _known_files = {"soul.md", "HEARTBEAT.md"}
        if path in _known_files:
            return FileContent(path=path, content="")
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="File not found")

    _BINARY_EXTS = {
        ".pdf",
        ".png",
        ".jpg",
        ".jpeg",
        ".gif",
        ".bmp",
        ".ico",
        ".webp",
        ".zip",
        ".tar",
        ".gz",
        ".7z",
        ".rar",
        ".exe",
        ".dll",
        ".so",
        ".woff",
        ".woff2",
        ".ttf",
        ".otf",
        ".mp3",
        ".mp4",
        ".wav",
        ".sqlite",
        ".db",
        ".bin",
        ".pyc",
        ".pyo",
    }
    def read_content():
        with open_readable_workspace_file(_agent_base_dir(agent_id), path) as source:
            if target.suffix.lower() not in _BINARY_EXTS:
                raw = source.read()
                try:
                    with io.TextIOWrapper(io.BytesIO(raw), encoding="utf-8") as reader:
                        return reader.read(), hashlib.sha256(raw).hexdigest()
                except UnicodeDecodeError:
                    return f"[二进制文件: {target.name}, {len(raw)} bytes]", None
            size = os.fstat(source.fileno()).st_size
            return f"[二进制文件: {target.name}, {size} bytes]", None

    try:
        content, content_hash = await asyncio.to_thread(read_content)
    except WorkspaceAuthorityError as exc:
        raise _workspace_authority_http_error(exc) from exc
    if source_authority is not None:
        await _authorize_session_source(db, current_user, agent_id, path, operator_view, operator_reason)
    if source_authority == "learned_skill_source":
        from app.services.learned_skill_sources import authorize_browser_learning_path
        from app.services.content_input_receipts import ContentInputReceiptError

        try:
            await authorize_browser_learning_path(
                db,
                current_user,
                agent_id=agent_id,
                path=path,
                observed_sha256=content_hash or await asyncio.to_thread(_workspace_content_hash, agent_id, path),
            )
        except ContentInputReceiptError as exc:
            raise _content_receipt_http_error(exc) from exc
    receipt = None
    if resource_decision is not None:
        from app.services.content_input_receipts import ContentInputReceiptError, latest_workspace_receipt, validate_browser_workspace_receipt

        try:
            await validate_browser_workspace_receipt(db, _agent.tenant_id, current_user, agent_id, path,
                full_control=resource_decision.full_control)
        except ContentInputReceiptError as exc:
            raise _content_receipt_http_error(exc) from exc
        receipt = await latest_workspace_receipt(db, _agent.tenant_id, agent_id, path)
    return FileContent(
        path=path,
        content=content,
        content_hash=content_hash,
        content_revision=receipt.revision if receipt is not None else None,
        authority_source=resource_decision.authority_source if resource_decision else source_authority,
        operator_view=bool(resource_decision and resource_decision.operator_view),
    )


@router.get("/versions", response_model=FileVersionPage)
async def list_file_versions(
    agent_id: uuid.UUID,
    path: str,
    offset: int = Query(default=0, ge=0),
    limit: int = Query(default=20, ge=1, le=100),
    operator_view: bool = False,
    operator_reason: str | None = None,
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    """List authorized, checkpoint-backed versions for one workspace file."""
    normalized = _require_workspace_file_path(path)
    _agent_access, _decision, sessions, coverage_complete = await _authorized_workspace_version_sessions(
        agent_id=agent_id,
        path=normalized,
        action="read",
        operator_view=operator_view,
        operator_reason=operator_reason,
        current_user=current_user,
        db=db,
    )
    from app.services.workspace_file_versions import collect_workspace_file_versions

    versions = await asyncio.to_thread(
        collect_workspace_file_versions,
        agent_id=agent_id,
        path=normalized,
        sessions=sessions,
    )
    from app.services.workspace_receipt_versions import collect_receipt_versions

    receipt_versions = await collect_receipt_versions(db, _agent_access[0].tenant_id, agent_id, normalized)
    if receipt_versions:
        from dataclasses import replace

        versions = [replace(version, restorable=False) for version in versions]
    versions = [*receipt_versions, *versions]
    versions.sort(key=lambda item: (item.created_at, item.version_id), reverse=True)
    page = versions[offset : offset + limit]
    current = _current_file_version_state(agent_id, normalized)
    return FileVersionPage(
        path=normalized,
        current=FileVersionCurrentState(
            exists=bool(current.get("exists")),
            content_hash=current.get("sha256"),
            size=int(current.get("size") or 0),
        ),
        versions=[_version_summary(record) for record in page],
        total=len(versions),
        offset=offset,
        limit=limit,
        has_more=offset + len(page) < len(versions),
        coverage_complete=coverage_complete,
    )


@router.get("/versions/{version_id}/content", response_model=FileVersionContent)
async def read_file_version(
    agent_id: uuid.UUID,
    version_id: str,
    path: str,
    operator_view: bool = False,
    operator_reason: str | None = None,
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    """Read the exact bytes of one authorized checkpoint version when textual."""
    normalized = _require_workspace_file_path(path)
    _agent_access, decision, sessions, _coverage_complete = await _authorized_workspace_version_sessions(
        agent_id=agent_id,
        path=normalized,
        action="read",
        operator_view=operator_view,
        operator_reason=operator_reason,
        current_user=current_user,
        db=db,
    )
    from app.services.workspace_file_versions import (
        WorkspaceFileVersionNotFound,
        WorkspaceFileVersionUnavailable,
        read_workspace_file_version,
    )

    try:
        from app.services.content_input_receipts import ContentInputReceiptError
        from app.services.workspace_receipt_versions import read_receipt_version

        version = await read_receipt_version(
            db, _agent_access[0].tenant_id, agent_id, normalized, version_id, current_user,
            owner_read=await _owner_private_version_read(db, current_user, decision, _agent_access[0].tenant_id),
        )
        if version is None:
            version = await asyncio.to_thread(
                read_workspace_file_version,
                agent_id=agent_id,
                path=normalized,
                version_id=version_id,
                sessions=sessions,
            )
    except ContentInputReceiptError as exc:
        raise _content_receipt_http_error(exc) from exc
    except WorkspaceFileVersionNotFound as exc:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="File version not found") from exc
    except WorkspaceFileVersionUnavailable as exc:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail={"code": "workspace_file_version_unavailable", "message": str(exc)},
        ) from exc

    content: str | None = None
    is_binary = False
    if version.content is not None:
        try:
            content = version.content.decode("utf-8")
            is_binary = "\x00" in content
            if is_binary:
                content = None
        except UnicodeDecodeError:
            is_binary = True
    return FileVersionContent(
        path=normalized,
        version_id=version.version_id,
        state=version.state,
        content=content,
        content_hash=version.content_hash,
        size=version.size,
        is_binary=is_binary,
    )


@router.get("/versions/{version_id}/download")
async def download_file_version(
    agent_id: uuid.UUID,
    version_id: str,
    path: str,
    operator_view: bool = False,
    operator_reason: str | None = None,
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    """Download an authorized checkpoint file without exposing snapshot paths."""
    normalized = _require_workspace_file_path(path)
    _agent_access, decision, sessions, _coverage_complete = await _authorized_workspace_version_sessions(
        agent_id=agent_id,
        path=normalized,
        action="read",
        operator_view=operator_view,
        operator_reason=operator_reason,
        current_user=current_user,
        db=db,
    )
    from app.services.workspace_file_versions import (
        WorkspaceFileVersionNotFound,
        WorkspaceFileVersionUnavailable,
        read_workspace_file_version,
    )

    try:
        from app.services.content_input_receipts import ContentInputReceiptError
        from app.services.workspace_receipt_versions import read_receipt_version

        version = await read_receipt_version(
            db, _agent_access[0].tenant_id, agent_id, normalized, version_id, current_user,
            owner_read=await _owner_private_version_read(db, current_user, decision, _agent_access[0].tenant_id),
        )
        if version is None:
            version = await asyncio.to_thread(
                read_workspace_file_version,
                agent_id=agent_id,
                path=normalized,
                version_id=version_id,
                sessions=sessions,
            )
    except ContentInputReceiptError as exc:
        raise _content_receipt_http_error(exc) from exc
    except WorkspaceFileVersionNotFound as exc:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="File version not found") from exc
    except WorkspaceFileVersionUnavailable as exc:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail={"code": "workspace_file_version_unavailable", "message": str(exc)},
        ) from exc
    if version.state != "available" or version.content is None:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail={"code": "workspace_file_version_unavailable", "message": "This version has no downloadable file."},
        )
    filename = quote(Path(normalized).name, safe="")
    return Response(
        content=version.content,
        media_type="application/octet-stream",
        headers={"Content-Disposition": f"attachment; filename*=UTF-8''{filename}"},
    )


@router.post("/versions/{version_id}/restore", response_model=FileVersionRestoreResult)
async def restore_file_version(
    agent_id: uuid.UUID,
    version_id: str,
    path: str,
    data: FileVersionRestoreRequest,
    operator_view: bool = False,
    operator_reason: str | None = None,
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    """Restore one file from a checkpoint with exact-current-state protection."""
    normalized = _require_workspace_file_path(path)
    mutation_agent_access = await check_agent_access(db, current_user, agent_id)
    from app.services.session_workspace_snapshot import (
        async_agent_workspace_lock,
        finalize_workspace_restore_locked,
        restore_workspace_snapshot_locked,
    )
    from app.services.workspace_file_versions import (
        WorkspaceFileVersionNotFound,
        resolve_workspace_file_version,
    )
    from app.services.workspace_resource_authority import (
        authorize_workspace_path,
        mark_workspace_path_deleted,
        register_workspace_path,
    )

    async with async_agent_workspace_lock(agent_id):
        agent_access, _read_decision, sessions, _coverage_complete = await _authorized_workspace_version_sessions(
            agent_id=agent_id,
            path=normalized,
            action="read",
            operator_view=operator_view,
            operator_reason=operator_reason,
            current_user=current_user,
            db=db,
            for_update=True,
        )
        agent = mutation_agent_access[0]
        try:
            from app.services.content_input_receipts import ContentInputReceiptError
            from app.services.workspace_receipt_versions import resolve_receipt_version

            receipted = await resolve_receipt_version(
                db, agent.tenant_id, agent_id, normalized, version_id, current_user
            )
            version = (
                receipted[1]
                if receipted is not None
                else await asyncio.to_thread(
                    resolve_workspace_file_version,
                    agent_id=agent_id,
                    path=normalized,
                    version_id=version_id,
                    sessions=sessions,
                )
            )
        except ContentInputReceiptError as exc:
            raise _content_receipt_http_error(exc) from exc
        except WorkspaceFileVersionNotFound as exc:
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="File version not found") from exc
        if not version.restorable or version.state == "unavailable":
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail={
                    "code": "workspace_file_version_unavailable",
                    "message": "This checkpoint is incomplete or no longer verifiable.",
                },
            )

        current = _current_file_version_state(agent_id, normalized)
        expected_signature = (data.expected_current_exists, data.expected_current_hash)
        actual_signature = (bool(current.get("exists")), current.get("sha256"))
        if actual_signature != expected_signature:
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail={
                    "code": "workspace_file_version_conflict",
                    "message": "The file changed after version history was opened. Refresh before restoring.",
                },
            )

        try:
            mutation_decision = await authorize_workspace_path(
                db,
                current_user,
                agent_id=agent_id,
                path=normalized,
                action="delete" if version.state == "deleted" else "write",
                path_exists=bool(current.get("exists")),
                allow_manager_override=operator_view,
                manager_override_reason=operator_reason,
                for_update=True,
                agent_access=mutation_agent_access,
            )
        except Exception as exc:
            raise _workspace_authority_http_error(exc) from exc

        from app.services.content_input_receipts import (
            latest_workspace_receipt,
            validate_browser_input_dependencies,
            validate_browser_workspace_receipt,
        )

        previous_receipt = await latest_workspace_receipt(db, agent.tenant_id, agent_id, normalized)
        recover_quarantined = (
            receipted is not None
            and previous_receipt is not None
            and mutation_decision.manifest is not None
            and mutation_decision.manifest.authority_state == "quarantined"
            and mutation_decision.manifest.owner_user_id is not None
        )
        if previous_receipt is not None:
            if receipted is None:
                raise HTTPException(
                    status_code=409,
                    detail={
                        "code": "workspace_content_unverified",
                        "message": "This checkpoint lacks its original source receipt. Preserve it and reconcile before restoring.",
                    },
                )
            try:
                if recover_quarantined:
                    # An explicit restore replaces rejected bytes with a verified snapshot.
                    # Validate the retained source restrictions without attesting those bytes.
                    await validate_browser_input_dependencies(
                        db, agent.tenant_id, current_user, previous_receipt.dependencies_json
                    )
                else:
                    await validate_browser_workspace_receipt(
                        db, agent.tenant_id, current_user, agent_id, normalized,
                        full_control=mutation_decision.full_control,
                    )
            except ContentInputReceiptError as exc:
                raise _content_receipt_http_error(exc) from exc

        if receipted is not None:
            from app.services.content_input_receipts import validate_browser_input_dependencies

            try:
                await validate_browser_input_dependencies(
                    db, agent.tenant_id, current_user, receipted[0].dependencies_json
                )
            except ContentInputReceiptError as exc:
                raise _content_receipt_http_error(exc) from exc

        retained_quarantined_version = None
        if recover_quarantined and current.get("exists"):
            from app.services.workspace_receipt_versions import retain_quarantined_workspace_version
            from app.services.workspace_resource_authority import WorkspaceAuthorityError

            try:
                retained_quarantined_version = await asyncio.to_thread(
                    retain_quarantined_workspace_version,
                    agent_id=agent_id,
                    path=normalized,
                    content_hash=current["sha256"],
                    tenant_id=agent.tenant_id,
                    actor_user_id=current_user.id,
                    version_id=version.version_id,
                )
            except (WorkspaceAuthorityError, OSError) as exc:
                raise HTTPException(
                    status_code=503,
                    detail={
                        "code": "workspace_quarantine_retention_unavailable",
                        "message": "The rejected bytes could not be retained. The file has not been restored.",
                    },
                ) from exc

        restore = await asyncio.to_thread(
            restore_workspace_snapshot_locked,
            agent_id=agent_id,
            snapshot=version.snapshot,
            restore_paths=[normalized],
            expected_current_states={normalized: current},
            require_lineage=False,
            defer_finalize=True,
        )
        if not restore.ok:
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail={
                    "code": "workspace_file_version_restore_failed",
                    "message": restore.error or "The file version could not be restored.",
                },
            )

        transaction_id = str(restore.transaction_id or "")
        target_state = _current_file_version_state(agent_id, normalized)
        try:
            if target_state.get("exists"):
                await register_workspace_path(
                    db,
                    tenant_id=agent.tenant_id,
                    agent_id=agent_id,
                    path=normalized,
                    owner_user_id=mutation_decision.owner_user_id or current_user.id,
                    root_session_id=mutation_decision.root_session_id,
                    source="workspace_file_version_restore",
                    content_hash=target_state.get("sha256"),
                    allow_owner_rebind=False,
                )
            else:
                await mark_workspace_path_deleted(db, agent_id=agent_id, path=normalized)
            if receipted is not None:
                from app.services.content_input_receipts import (
                    record_workspace_receipt,
                    validate_browser_input_dependencies,
                )
                from app.services.workspace_receipt_versions import capture_receipt_version

                restored_receipt = record_workspace_receipt(
                    db,
                    agent.tenant_id,
                    agent_id,
                    normalized,
                    target_state["sha256"],
                    previous_receipt,
                    additional_dependencies=receipted[0].dependencies_json,
                )
                await db.flush()
                try:
                    await validate_browser_input_dependencies(
                        db, agent.tenant_id, current_user, restored_receipt.dependencies_json
                    )
                    await asyncio.to_thread(capture_receipt_version, agent_id, normalized, restored_receipt)
                except ContentInputReceiptError as exc:
                    raise _content_receipt_http_error(exc) from exc
            if recover_quarantined:
                mutation_decision.manifest.authority_state = "owned"
            db.add(
                AuditLog(
                    tenant_id=agent.tenant_id,
                    user_id=current_user.id,
                    agent_id=agent_id,
                    action="workspace_file_version_restored",
                    details={
                        "path": normalized,
                        "version_id": version.version_id,
                        "transaction_id": transaction_id or None,
                        "previous_exists": bool(current.get("exists")),
                        "previous_content_hash": current.get("sha256"),
                        "target_exists": bool(target_state.get("exists")),
                        "target_content_hash": target_state.get("sha256"),
                        "authority_source": mutation_decision.authority_source,
                        "operator_view": bool(mutation_decision.operator_view),
                        **(
                            {
                                "previous_authority_state": "quarantined",
                                "retained_quarantined_version": retained_quarantined_version,
                            }
                            if recover_quarantined
                            else {}
                        ),
                    },
                )
            )
            await db.flush()
            await db.commit()
        except BaseException:
            await db.rollback()
            if transaction_id:
                await asyncio.to_thread(
                    finalize_workspace_restore_locked,
                    agent_id=agent_id,
                    transaction_id=transaction_id,
                    commit=False,
                )
            raise

        if transaction_id:
            finalized = await asyncio.to_thread(
                finalize_workspace_restore_locked,
                agent_id=agent_id,
                transaction_id=transaction_id,
                commit=True,
            )
            if not finalized:
                raise HTTPException(
                    status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
                    detail={
                        "code": "workspace_file_version_restore_needs_reconciliation",
                        "message": "The restore was committed and requires startup reconciliation.",
                    },
                )
        return FileVersionRestoreResult(
            status="unchanged" if not transaction_id else "restored",
            path=normalized,
            version_id=version.version_id,
            current=FileVersionCurrentState(
                exists=bool(target_state.get("exists")),
                content_hash=target_state.get("sha256"),
                size=int(target_state.get("size") or 0),
            ),
        )


async def _load_chat_artifact_or_404(
    *,
    db: AsyncSession,
    agent_id: uuid.UUID,
    artifact_id: uuid.UUID,
) -> ChatArtifact:
    result = await db.execute(
        select(ChatArtifact).where(ChatArtifact.id == artifact_id, ChatArtifact.agent_id == agent_id).limit(1)
    )
    artifact = result.scalar_one_or_none()
    if artifact is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Artifact not found")
    return artifact


async def _load_download_user_from_jwt(*, db: AsyncSession, jwt_token: str, request: Request) -> User:
    """Authenticate browser-friendly download URLs through the canonical path.

    Bearer-header requests already carry the middleware tenant context, but
    query-string JWTs never pass through TenantMiddleware, so the token's own
    tenant is pinned first — exactly what the middleware does for a Bearer
    header. Authentication itself is the canonical
    ``authenticate_request_user``: the validated ``X-Tenant-Id`` semantics
    (existence, liveness, fail-closed impersonation audit) apply to Bearer
    and query JWT downloads alike, so a download URL can never become a
    second, weaker tenant selector than the ordinary API surface.
    """

    from app.core.security import authenticate_request_user, decode_access_token

    if _current_tenant_id.get() is None:
        token_tenant = decode_access_token(jwt_token).get("tid")
        if token_tenant:
            await pin_rls_tenant_context(db, token_tenant)

    return await authenticate_request_user(
        db,
        jwt_token=jwt_token,
        requested_tenant=request.headers.get("x-tenant-id"),
        request=request,
    )


@router.get("/artifacts/{artifact_id}/content", response_model=FileContent)
async def read_artifact_content(
    agent_id: uuid.UUID,
    artifact_id: uuid.UUID,
    operator_view: bool = False,
    operator_reason: str | None = None,
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    """Read the delivery-time snapshot for a chat artifact."""
    agent_access = await (
        check_agent_operator_reachability(db, current_user, agent_id)
        if operator_view
        else check_agent_access(db, current_user, agent_id)
    )
    artifact = await _load_chat_artifact_or_404(db=db, agent_id=agent_id, artifact_id=artifact_id)
    from app.services.chat_artifact_delivery import authorize_artifact_recipient_read

    decision = await authorize_artifact_recipient_read(
        db,
        current_user,
        artifact,
        allow_manager_override=operator_view,
        manager_override_reason=operator_reason,
        agent_access=agent_access,
    )
    from app.services.workspace_resource_authority import WorkspaceAuthorityError

    try:
        content = read_chat_artifact_snapshot_content(artifact, _agent_base_dir(agent_id))
    except WorkspaceAuthorityError as exc:
        raise _workspace_authority_http_error(exc) from exc
    content["authority_source"] = decision.authority_source
    content["operator_view"] = decision.operator_view
    return FileContent(**content)


@router.get("/download")
async def download_file(
    agent_id: uuid.UUID,
    path: str,
    token: str = "",
    operator_view: bool = False,
    operator_reason: str | None = None,
    request: Request = None,  # type: ignore[assignment]
    credentials: HTTPAuthorizationCredentials | None = Depends(HTTPBearer(auto_error=False)),
    db: AsyncSession = Depends(get_db),
):
    """Download / serve a file from the agent workspace (browser-friendly).

    Auth via Bearer header, access-token query parameter, or scoped channel file token.
    """
    if token:
        try:
            channel_token = verify_channel_file_download_token(
                token=token,
                agent_id=agent_id,
                path=path,
            )
        except NotChannelFileDownloadToken:
            pass
        except InvalidChannelFileDownloadToken as exc:
            raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail=str(exc)) from exc
        else:
            if not _normalized_rel_path(path).startswith("workspace/"):
                raise HTTPException(
                    status_code=status.HTTP_403_FORBIDDEN,
                    detail="Scoped channel file tokens may download only workspace/ deliverables.",
                )
            if _is_governed_memory_path(path):
                _raise_raw_memory_read_guard()
            target = _safe_path(agent_id, path)
            if not target.exists() or not target.is_file():
                raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="File not found")
            return await _workspace_download_response(
                agent_id,
                path,
                target.name,
                channel_token.get("content_sha256"),
            )

    # Resolve JWT token from either Bearer header or query param
    jwt_token = None
    if credentials:
        jwt_token = credentials.credentials
    elif token:
        jwt_token = token

    if not jwt_token:
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Authentication required")

    user = await _load_download_user_from_jwt(db=db, jwt_token=jwt_token, request=request)

    _agent, access_level = await (
        check_agent_operator_reachability(db, user, agent_id)
        if operator_view
        else check_agent_access(db, user, agent_id)
    )
    _raise_raw_system_read_guard(path, access_level=access_level)
    if access_level in {"use", "operator"} and _is_governed_memory_path(path):
        _raise_raw_memory_read_guard()
    source_authority = await _authorize_session_source(db, user, agent_id, path, operator_view, operator_reason)
    target = _safe_path(agent_id, path)
    if _is_user_workspace_path(path):
        from app.services.workspace_resource_authority import authorize_workspace_path

        try:
            decision = await authorize_workspace_path(
                db,
                user,
                agent_id=agent_id,
                path=path,
                action="read",
                path_exists=target.exists(),
                allow_manager_override=operator_view,
                manager_override_reason=operator_reason,
                agent_access=(_agent, access_level),
            )
        except Exception as exc:
            raise _workspace_authority_http_error(exc) from exc
        from app.services.content_input_receipts import ContentInputReceiptError, validate_browser_workspace_receipt

        try:
            await validate_browser_workspace_receipt(db, _agent.tenant_id, user, agent_id, path,
                full_control=decision.full_control)
        except ContentInputReceiptError as exc:
            raise _content_receipt_http_error(exc) from exc
    from app.services.workspace_resource_authority import workspace_read_backing_path

    if not workspace_read_backing_path(target, path).is_file():
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="File not found")
    response = await _workspace_download_response(agent_id, path, target.name)
    try:
        if source_authority is not None:
            await _authorize_session_source(db, user, agent_id, path, operator_view, operator_reason)
    except BaseException:
        response._snapshot_dir.cleanup()
        raise
    return response


@router.get("/artifacts/{artifact_id}/download")
async def download_artifact(
    agent_id: uuid.UUID,
    artifact_id: uuid.UUID,
    token: str = "",
    operator_view: bool = False,
    operator_reason: str | None = None,
    request: Request = None,  # type: ignore[assignment]
    credentials: HTTPAuthorizationCredentials | None = Depends(HTTPBearer(auto_error=False)),
    db: AsyncSession = Depends(get_db),
):
    """Download the delivery-time artifact snapshot, falling back only for legacy rows."""
    jwt_token = credentials.credentials if credentials else token
    if not jwt_token:
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Authentication required")
    user = await _load_download_user_from_jwt(db=db, jwt_token=jwt_token, request=request)

    agent_access = await (
        check_agent_operator_reachability(db, user, agent_id)
        if operator_view
        else check_agent_access(db, user, agent_id)
    )
    artifact = await _load_chat_artifact_or_404(db=db, agent_id=agent_id, artifact_id=artifact_id)
    from app.services.chat_artifact_delivery import authorize_artifact_recipient_read

    await authorize_artifact_recipient_read(
        db,
        user,
        artifact,
        allow_manager_override=operator_view,
        manager_override_reason=operator_reason,
        agent_access=agent_access,
    )
    from app.services.workspace_resource_authority import WorkspaceAuthorityError

    try:
        target, artifact_source = resolve_chat_artifact_file(artifact, _agent_base_dir(agent_id))
    except WorkspaceAuthorityError as exc:
        raise _workspace_authority_http_error(exc) from exc
    if target is None:
        detail = (
            "Artifact delivery snapshot is no longer available"
            if artifact_source == "missing_delivery_snapshot"
            else "Artifact file not found"
        )
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=detail)
    snapshot = artifact.snapshot_json or {}
    path = snapshot["snapshot_storage_path"] if artifact_source == "delivery_snapshot" else artifact.path
    expected_hash = snapshot.get("content_hash") if artifact_source == "delivery_snapshot" else None
    return await _workspace_download_response(agent_id, path, artifact.name or target.name, expected_hash)


@router.put("/content")
async def write_file(
    agent_id: uuid.UUID,
    path: str,
    data: FileWrite,
    operator_view: bool = False,
    operator_reason: str | None = None,
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    """Write content to a file (create or overwrite)."""
    return await _write_file_bytes(
        agent_id,
        path,
        data.content.encode("utf-8"),
        expected_current_hash=data.expected_current_hash,
        operator_view=operator_view,
        operator_reason=operator_reason,
        current_user=current_user,
        db=db,
    )


async def _write_file_bytes(
    agent_id: uuid.UUID,
    path: str,
    raw: bytes,
    *,
    expected_current_hash: str | None,
    current_user: User,
    db: AsyncSession,
    operator_view: bool = False,
    operator_reason: str | None = None,
):
    agent, _access = await check_agent_access(db, current_user, agent_id)
    _raise_managed_path_write_guard(path)
    from app.services.session_workspace_snapshot import async_agent_workspace_lock

    async with async_agent_workspace_lock(agent_id):
        target = _safe_path(agent_id, path)
        resource_decision = None
        if _is_user_workspace_path(path):
            from app.services.workspace_resource_authority import authorize_workspace_path

            try:
                resource_decision = await authorize_workspace_path(
                    db,
                    current_user,
                    agent_id=agent_id,
                    path=path,
                    action="write",
                    path_exists=target.exists(),
                    allow_manager_override=operator_view,
                    manager_override_reason=operator_reason,
                    for_update=True,
                    agent_access=(agent, _access),
                )
            except Exception as exc:
                raise _workspace_authority_http_error(exc) from exc
        from app.services.workspace_resource_authority import WorkspaceAuthorityError, open_workspace_file

        previous_receipt = None
        verified_base = None
        receipt = None
        if resource_decision is not None:
            from app.services.content_input_receipts import (
                latest_workspace_receipt,
                lock_workspace_receipt_write,
                record_workspace_receipt,
            )

            await lock_workspace_receipt_write(db, agent.tenant_id, agent_id, path)
            previous_receipt = await latest_workspace_receipt(db, agent.tenant_id, agent_id, path)
            if target.exists():
                try:
                    verified_base = await asyncio.to_thread(_workspace_content_hash, agent_id, path)
                except WorkspaceAuthorityError as exc:
                    raise _workspace_authority_http_error(exc) from exc
                if expected_current_hash is not None and verified_base != expected_current_hash:
                    raise HTTPException(
                        status_code=409,
                        detail={
                            "code": "workspace_content_conflict",
                            "retryable": False,
                            "outcome": "conflict",
                            "message": "The file changed since it was read. Keep your draft and read the current version before saving again.",
                        },
                    )
            elif expected_current_hash is not None:
                raise HTTPException(
                    status_code=409,
                    detail={
                        "code": "workspace_content_conflict",
                        "retryable": False,
                        "outcome": "conflict",
                        "message": "The file is missing. Keep the draft and reconcile before saving again.",
                    },
                )

        content_hash = hashlib.sha256(raw).hexdigest()
        write_started = False

        def save_content():
            nonlocal write_started
            if resource_decision is not None and verified_base is None:
                with open_workspace_file(_agent_base_dir(agent_id), path, mode="xb") as output:
                    write_started = True
                    output.write(raw)
                return
            expected = verified_base if resource_decision is not None else expected_current_hash
            if expected is None:
                with open_workspace_file(_agent_base_dir(agent_id), path, mode="wb") as output:
                    write_started = True
                    output.write(raw)
                return
            with open_workspace_file(_agent_base_dir(agent_id), path, mode="r+b") as output:
                if hashlib.file_digest(output, "sha256").hexdigest() != expected:
                    raise HTTPException(
                        status_code=409,
                        detail={
                            "code": "workspace_content_conflict",
                            "message": "The file changed since it was read. Keep your draft and read the current version before saving again.",
                            "outcome": "conflict",
                            "retryable": False,
                        },
                    )
                output.seek(0)
                write_started = True
                output.write(raw)
                output.truncate()

        try:
            await asyncio.to_thread(save_content)
        except HTTPException as exc:
            if exc.status_code == 409 and verified_base is not None and resource_decision.manifest is not None:
                resource_decision.manifest.authority_state = "quarantined"
                await db.commit()
            raise
        except WorkspaceAuthorityError as exc:
            if write_started:
                raise HTTPException(
                    status_code=503,
                    detail={
                        "code": "workspace_save_unknown",
                        "message": "The save could not be confirmed. Keep your draft and read the file before another save.",
                        "outcome": "unknown",
                        "retryable": False,
                    },
                ) from exc
            raise _workspace_authority_http_error(exc) from exc
        if resource_decision is not None:
            from app.services.workspace_resource_authority import register_workspace_path

            try:
                manifest = await register_workspace_path(
                    db,
                    tenant_id=agent.tenant_id,
                    agent_id=agent_id,
                    path=path,
                    owner_user_id=resource_decision.owner_user_id or current_user.id,
                    root_session_id=resource_decision.root_session_id,
                    source="workspace_api_write",
                    content_hash=content_hash,
                    allow_owner_rebind=resource_decision.operator_view and resource_decision.manifest is None,
                )
                actual_hash = await asyncio.to_thread(_workspace_content_hash, agent_id, path)
                if actual_hash != content_hash:
                    manifest.authority_state = "quarantined"
                    await db.commit()
                    raise RuntimeError("workspace_content_changed_before_receipt")
                receipt = record_workspace_receipt(db, agent.tenant_id, agent_id, path, content_hash, previous_receipt)
                from app.services.workspace_receipt_versions import capture_receipt_version

                await db.flush()
                await asyncio.to_thread(capture_receipt_version, agent_id, path, receipt)
                await db.commit()
            except Exception as exc:
                await db.rollback()
                raise HTTPException(
                    status_code=503,
                    detail={
                        "code": "workspace_save_unknown",
                        "message": "The saved file could not be registered. Keep your draft and reconcile before another save.",
                        "outcome": "unknown",
                        "retryable": False,
                    },
                ) from exc

    return {
        "status": "ok",
        "path": path,
        "content_hash": content_hash,
        "content_revision": receipt.revision if receipt is not None else None,
        "authority_source": resource_decision.authority_source if resource_decision else None,
        "operator_view": bool(resource_decision and resource_decision.operator_view),
    }


@router.delete("/content")
async def delete_file(
    agent_id: uuid.UUID,
    path: str,
    operator_view: bool = False,
    operator_reason: str | None = None,
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    """Delete a file."""
    agent, _access_level = await check_agent_access(db, current_user, agent_id)
    _raise_managed_path_write_guard(path)
    from app.services.session_workspace_snapshot import async_agent_workspace_lock

    async with async_agent_workspace_lock(agent_id):
        target = _safe_path(agent_id, path)
        if not target.exists():
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="File not found")

        resource_decisions = []
        is_directory = target.is_dir()
        if _is_user_workspace_path(path):
            from app.services.workspace_resource_authority import authorize_workspace_path

            candidate_paths = (
                [
                    str(item.resolve().relative_to(_agent_base_dir(agent_id).resolve()))
                    for item in target.rglob("*")
                    if item.is_file()
                ]
                if is_directory
                else [path]
            )
            if not candidate_paths and is_directory:
                raise HTTPException(
                    status_code=403,
                    detail={
                        "code": "workspace_empty_directory_unowned",
                        "message": "Empty legacy directories have no owner and require Operator View.",
                    },
                )
            for candidate_path in candidate_paths:
                try:
                    resource_decisions.append(
                        (
                            candidate_path,
                            await authorize_workspace_path(
                                db,
                                current_user,
                                agent_id=agent_id,
                                path=candidate_path,
                                action="delete",
                                path_exists=True,
                                allow_manager_override=operator_view,
                                manager_override_reason=operator_reason,
                                for_update=True,
                                agent_access=(agent, _access_level),
                            ),
                        )
                    )
                except Exception as exc:
                    raise _workspace_authority_http_error(exc) from exc

        from app.services.workspace_resource_authority import WorkspaceAuthorityError, delete_workspace_path

        try:
            await asyncio.to_thread(delete_workspace_path, _agent_base_dir(agent_id), path, directory=is_directory)
        except WorkspaceAuthorityError as exc:
            error = _workspace_authority_http_error(exc)
            error.detail.update(
                {
                    "outcome": "denied" if error.status_code == 403 else "unknown",
                    "retryable": False,
                    "actionable_hint": "Refresh and reconcile the canonical resource before another deletion.",
                }
            )
            raise error from exc

        from app.services.workspace_resource_authority import mark_workspace_path_deleted

        for candidate_path, _decision in resource_decisions:
            await mark_workspace_path_deleted(db, agent_id=agent_id, path=candidate_path)

    return {
        "status": "ok",
        "path": path,
        "authority_source": resource_decisions[0][1].authority_source if resource_decisions else None,
        "operator_view": any(decision.operator_view for _path, decision in resource_decisions),
    }


class ImportSkillBody(BaseModel):
    skill_id: str


class UninstallSkillBody(BaseModel):
    folder_name: str


@router.post("/uninstall-skill")
async def uninstall_skill_from_agent(
    agent_id: uuid.UUID,
    body: UninstallSkillBody,
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    """Uninstall one workspace copy without deleting the registry or other agents' copies."""
    await require_agent_manage_access(db, current_user, agent_id)
    from app.services.skill_installation import uninstall_active_skill_package
    from app.services.learned_skill_sources import retire_learned_installation
    from app.services.content_input_receipts import ContentInputReceiptError

    try:
        retired = await retire_learned_installation(
            db, agent_id=agent_id, user=current_user, workspace=_agent_base_dir(agent_id), folder_name=body.folder_name
        )
        if retired is not None:
            return retired
        return uninstall_active_skill_package(
            workspace=_agent_base_dir(agent_id),
            folder_name=body.folder_name,
            actor_user_id=str(current_user.id),
        )
    except ContentInputReceiptError as exc:
        raise HTTPException(status_code=exc.status_code, detail={"code": exc.code, "message": str(exc)}) from exc
    except FileNotFoundError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@router.post("/import-skill")
async def import_skill_to_agent(
    agent_id: uuid.UUID,
    body: ImportSkillBody,
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    """Import a global skill into this agent's skills/ workspace folder.

    Copies all files from the global skill registry into
    <agent_workspace>/skills/<folder_name>/.
    """
    agent = await require_agent_manage_access(db, current_user, agent_id)

    from sqlalchemy.orm import selectinload
    from app.models.skill import Skill

    # Load the global skill with its files
    result = await db.execute(select(Skill).where(Skill.id == body.skill_id).options(selectinload(Skill.files)))
    skill = result.scalar_one_or_none()
    from app.api.skills import _skill_visible_to_user

    if not skill or not _skill_visible_to_user(skill, current_user):
        raise HTTPException(status_code=404, detail="Skill not found")

    if not skill.files:
        raise HTTPException(status_code=400, detail="Skill has no files")

    base = _agent_base_dir(agent_id)
    from app.services.skill_source_receipts import install_registry_skill_with_sources

    try:
        install_result = await install_registry_skill_with_sources(
            db, workspace=base, agent=agent, skill=skill, actor=current_user
        )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc

    return {
        "status": "ok",
        "skill_name": skill.name,
        "folder_name": skill.folder_name,
        "files_written": install_result["files_written"],
        "files": install_result["files"],
        "skill_guard": install_result["skill_guard"],
        "source_receipt": install_result["source_receipt"],
    }


upload_router = APIRouter(prefix="/agents/{agent_id}/files", tags=["files"])


@upload_router.post("/upload")
async def upload_file_to_workspace(
    agent_id: uuid.UUID,
    file: UploadFileType = FastFile(...),
    path: str = "workspace/knowledge_base",
    operator_view: bool = False,
    operator_reason: str | None = None,
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    """Upload a binary file to agent workspace."""
    agent, _access = await check_agent_access(db, current_user, agent_id)

    # Validate path prefix
    if not path.startswith("workspace/"):
        raise HTTPException(status_code=400, detail="只能上传到 workspace/ 目录；skills/ 需要走 Skill Gate")

    base = _agent_base_dir(agent_id)
    target_dir = (base / path).resolve()
    try:
        target_dir.relative_to(base.resolve())
    except ValueError:
        raise HTTPException(status_code=403, detail="Path traversal not allowed")

    filename = file.filename or "unnamed"
    # Sanitize filename
    filename = filename.replace("/", "_").replace("\\", "_")
    _raise_upload_path_guard(path, filename)
    save_path = target_dir / filename

    content = await file.read()
    from app.services.session_workspace_snapshot import async_agent_workspace_lock

    async with async_agent_workspace_lock(agent_id):
        from app.services.workspace_resource_authority import authorize_workspace_path, register_workspace_path

        relative_save_path = f"{path.rstrip('/')}/{filename}"
        try:
            resource_decision = await authorize_workspace_path(
                db,
                current_user,
                agent_id=agent_id,
                path=relative_save_path,
                action="upload",
                path_exists=save_path.exists(),
                allow_manager_override=operator_view,
                manager_override_reason=operator_reason,
                for_update=True,
                agent_access=(agent, _access),
            )
        except Exception as exc:
            raise _workspace_authority_http_error(exc) from exc
        from app.services.workspace_resource_authority import WorkspaceAuthorityError, write_workspace_file

        extracted_path = extracted_content = companion_decision = None
        from app.services.text_extractor import needs_extraction, save_extracted_text

        if needs_extraction(filename):
            # Conversion consumes the just-uploaded bytes, never a later path replacement.
            def extract_uploaded_text():
                with tempfile.TemporaryDirectory(prefix="hive-upload-extraction-") as staging:
                    source = Path(staging) / filename
                    source.write_bytes(content)
                    result = save_extracted_text(source, content, filename)
                    return result.read_bytes() if result else None

            extracted_content = await asyncio.to_thread(extract_uploaded_text)
            if extracted_content is not None:
                extracted_path = Path(relative_save_path).with_suffix(".txt").as_posix()
                try:
                    companion_decision = await authorize_workspace_path(
                        db,
                        current_user,
                        agent_id=agent_id,
                        path=extracted_path,
                        action="write",
                        path_exists=(base / extracted_path).exists(),
                        for_update=True,
                        agent_access=(agent, _access),
                    )
                except WorkspaceAuthorityError as exc:
                    raise _workspace_authority_http_error(exc) from exc

        try:
            await asyncio.to_thread(write_workspace_file, base, relative_save_path, content)
        except WorkspaceAuthorityError as exc:
            raise _workspace_authority_http_error(exc) from exc

        import hashlib

        await register_workspace_path(
            db,
            tenant_id=agent.tenant_id,
            agent_id=agent_id,
            path=relative_save_path,
            owner_user_id=resource_decision.owner_user_id or current_user.id,
            root_session_id=resource_decision.root_session_id,
            source="workspace_api_upload",
            content_hash=hashlib.sha256(content).hexdigest(),
            allow_owner_rebind=resource_decision.operator_view and resource_decision.manifest is None,
        )

        if companion_decision is not None:
            try:
                await asyncio.to_thread(write_workspace_file, base, extracted_path, extracted_content)
            except WorkspaceAuthorityError as exc:
                raise _workspace_authority_http_error(exc) from exc
            await register_workspace_path(
                db,
                tenant_id=agent.tenant_id,
                agent_id=agent_id,
                path=extracted_path,
                owner_user_id=companion_decision.owner_user_id or current_user.id,
                root_session_id=companion_decision.root_session_id,
                source="workspace_api_extraction",
                content_hash=hashlib.sha256(extracted_content).hexdigest(),
                allow_owner_rebind=False,
            )

    return {
        "status": "ok",
        "path": f"{path}/{filename}",
        "filename": filename,
        "size": len(content),
        "extracted_text_path": extracted_path,
        "authority_source": resource_decision.authority_source,
        "operator_view": resource_decision.operator_view,
    }


# ─── Agent-level ClawHub / URL Skill Import ─────────────────


class ClawhubImportBody(BaseModel):
    slug: str


class UrlImportBody(BaseModel):
    url: str


@router.post("/import-from-clawhub")
async def agent_import_from_clawhub(
    agent_id: uuid.UUID,
    body: ClawhubImportBody,
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    """Import a skill from ClawHub directly into this agent's skills/ workspace."""
    await check_agent_access(db, current_user, agent_id)

    from app.api.skills import (
        CLAWHUB_BASE,
        _get_github_token,
    )
    import httpx

    slug = body.slug
    base = _agent_base_dir(agent_id)
    folder_name = slug
    existing_skill_md = base / "skills" / folder_name / "SKILL.md"
    if existing_skill_md.exists():
        return {
            "status": "already_installed",
            "folder_name": folder_name,
            "files_written": 0,
            "files": [],
        }

    # 1. Fetch metadata from ClawHub
    try:
        async with httpx.AsyncClient(timeout=15) as client:
            resp = await client.get(f"{CLAWHUB_BASE}/v1/skills/{slug}")
            if resp.status_code == 429:
                raise HTTPException(429, "ClawHub rate limit exceeded. Please wait and try again.")
            if resp.status_code != 200:
                raise HTTPException(502, f"ClawHub API error: {resp.status_code}")
            meta = resp.json()
    except HTTPException:
        raise
    except Exception as e:
        raise HTTPException(502, f"Failed to connect to ClawHub: {e}")

    skill_info = meta.get("skill", {})
    owner_info = meta.get("owner", {})
    handle = owner_info.get("handle", "").lower()
    if not handle:
        raise HTTPException(400, "Could not determine skill owner from ClawHub metadata")

    # 2. Stage GitHub archive through the materializer boundary
    github_path = f"skills/{handle}/{slug}"
    tenant_id = str(current_user.tenant_id) if current_user.tenant_id else None
    token = await _get_github_token(tenant_id)
    if not current_user.tenant_id:
        raise HTTPException(status_code=400, detail="No tenant associated")
    review_result = await stage_remote_external_skill_source_review(
        db,
        tenant_id=current_user.tenant_id,
        created_by_user_id=current_user.id,
        source_uri=f"clawhub:{slug}",
        fetch_uri=f"https://github.com/openclaw/skills/tree/main/{github_path}",
        folder_name=folder_name,
        source_format="clawhub_skill",
        token=token,
    )

    return {
        **review_result,
        "skill_name": skill_info.get("displayName", slug),
    }


@router.post("/import-from-url")
async def agent_import_from_url(
    agent_id: uuid.UUID,
    body: UrlImportBody,
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    """Import a skill from a GitHub URL directly into this agent's skills/ workspace."""
    await check_agent_access(db, current_user, agent_id)

    from app.api.skills import _parse_github_url, _get_github_token

    parsed = _parse_github_url(body.url)
    if not parsed:
        raise HTTPException(400, "Invalid GitHub URL")

    repo, path = parsed["repo"], parsed["path"]
    # Derive folder name
    folder_name = path.rstrip("/").split("/")[-1] if path else repo
    base = _agent_base_dir(agent_id)
    existing_skill_md = base / "skills" / folder_name / "SKILL.md"
    if existing_skill_md.exists():
        return {
            "status": "already_installed",
            "folder_name": folder_name,
            "files_written": 0,
            "files": [],
        }

    tenant_id = str(current_user.tenant_id) if current_user.tenant_id else None
    token = await _get_github_token(tenant_id)
    if not current_user.tenant_id:
        raise HTTPException(status_code=400, detail="No tenant associated")
    return await stage_remote_external_skill_source_review(
        db,
        tenant_id=current_user.tenant_id,
        created_by_user_id=current_user.id,
        source_uri=body.url,
        folder_name=folder_name,
        source_format="external_skill_url",
        token=token,
    )
