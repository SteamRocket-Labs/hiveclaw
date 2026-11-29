"""Skills API — global skill registry CRUD."""

import asyncio
import base64
import logging
import os
import re

import httpx
from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel
from sqlalchemy import and_, or_, select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import selectinload

from app.database import get_db, tenant_scoped_session
from app.models.skill import Skill, SkillFile
from app.core.security import get_current_admin, get_current_user
from app.models.user import User
from app.services.external_capabilities.skill_source_adapter import (
    stage_remote_external_skill_source_review_for_tenant,
)
from app.services.skill_guard import SkillGuardReport, scan_skill_files
from app.services.skill_installation import _safe_folder_name

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/skills", tags=["skills"])

CLAWHUB_BASE = "https://clawhub.ai/api"
GITHUB_API = "https://api.github.com"
_GITHUB_TOKEN_ENV = os.environ.get("GITHUB_TOKEN", "")
MAX_SKILL_SIZE = 512_000  # 500 KB total limit per skill


async def _get_tenant_setting(tenant_id: str | None, key: str) -> str:
    """Resolve a tenant setting value: tenant_settings DB > empty."""
    if tenant_id:
        try:
            from app.models.tenant_setting import TenantSetting
            import uuid as _uid

            async with tenant_scoped_session(tenant_id) as db:
                result = await db.execute(
                    select(TenantSetting).where(
                        TenantSetting.tenant_id == _uid.UUID(tenant_id),
                        TenantSetting.key == key,
                    )
                )
                setting = result.scalar_one_or_none()
                if setting and setting.value.get("token"):
                    return setting.value["token"]
        except Exception:
            pass
    return ""


async def _get_github_token(tenant_id: str | None = None) -> str:
    """Resolve GitHub token: tenant DB > env var > empty."""
    db_val = await _get_tenant_setting(tenant_id, "github_token")
    return db_val or _GITHUB_TOKEN_ENV


async def _get_clawhub_key(tenant_id: str | None = None) -> str:
    """Resolve ClawHub API key: tenant DB > env var > empty."""
    db_val = await _get_tenant_setting(tenant_id, "clawhub_key")
    return db_val or os.environ.get("CLAWHUB_API_KEY", "")


def _clawhub_headers(api_key: str) -> dict:
    """Build request headers for ClawHub API calls."""
    if api_key:
        return {"Authorization": f"Bearer {api_key}"}
    return {}


class SkillFileIn(BaseModel):
    path: str
    content: str


class SkillCreateIn(BaseModel):
    name: str
    description: str = ""
    category: str = "custom"
    icon: str = "📋"
    folder_name: str
    files: list[SkillFileIn] = []


class ClawhubInstallIn(BaseModel):
    slug: str


class UrlImportIn(BaseModel):
    url: str


# ─── Helpers ──────────────────────────────────────────


def classify_portability(content: str) -> int:
    """Classify skill portability: 1=pure prompt, 2=CLI/API, 3=local runtime native."""
    local_runtime_markers = [
        "bash pty:",
        "process action:",
        "Clawdbot",
        "exec tool",
        "imessage tool",
        "slack tool",
    ]
    cli_markers = [
        "requires:",
        "bins:",
        "env:",
        "OPENAI_API_KEY",
        "GITHUB_TOKEN",
        "python3",
        "brew ",
        "pip install",
        "npm install",
        "curl ",
    ]
    lower = content.lower()
    for kw in local_runtime_markers:
        if kw.lower() in lower:
            return 3
    for kw in cli_markers:
        if kw.lower() in lower:
            return 2
    return 1


def _parse_skill_md_frontmatter(content: str) -> dict:
    """Extract YAML frontmatter from SKILL.md content."""
    import yaml

    match = re.match(r"^---\s*\n(.*?)\n---", content, re.DOTALL)
    if not match:
        return {}
    try:
        return yaml.safe_load(match.group(1)) or {}
    except Exception:
        return {}


def _review_materialized_files(result: dict) -> list[dict]:
    manifest = ((result.get("review") or {}).get("normalized_manifest") or {}) if isinstance(result, dict) else {}
    components = manifest.get("components") if isinstance(manifest, dict) else None
    if not isinstance(components, list) or not components:
        return []
    metadata = components[0].get("metadata") if isinstance(components[0], dict) else None
    files = metadata.get("files") if isinstance(metadata, dict) else None
    if not isinstance(files, list):
        return []
    return [item for item in files if isinstance(item, dict)]


def _skill_guard_detail(report: SkillGuardReport) -> dict:
    disposition = report.disposition
    verb = "quarantined for semantic/admin review" if disposition == "quarantine" else "blocked"
    findings = report.review_findings if disposition == "quarantine" else report.blocking_findings
    return {
        "message": f"SkillGuard {verb} skill package: {len(findings)} finding(s).",
        "skill_guard": report.to_dict(),
    }


def _guard_skill_files_or_raise(files: list[dict], *, source: str) -> SkillGuardReport:
    report = scan_skill_files(files, source=source)
    if not report.allowed:
        raise HTTPException(400, _skill_guard_detail(report))
    if report.requires_review:
        raise HTTPException(409, _skill_guard_detail(report))
    return report


def _parse_github_url(url: str) -> dict | None:
    """Parse a GitHub URL into owner/repo/branch/path components."""
    # https://github.com/{owner}/{repo}/tree/{branch}/{path}
    m = re.match(r"https?://github\.com/([^/]+)/([^/]+)/tree/([^/]+)/(.*?)/?$", url)
    if m:
        return {"owner": m.group(1), "repo": m.group(2), "branch": m.group(3), "path": m.group(4)}
    # https://github.com/{owner}/{repo}/{path} (assume main branch)
    m = re.match(r"https?://github\.com/([^/]+)/([^/]+?)(?:\.git)?/?$", url)
    if m:
        return {"owner": m.group(1), "repo": m.group(2), "branch": "main", "path": ""}
    return None


def _skill_scope_clause(current_user: User):
    """Build tenant visibility scope for skill reads."""
    global_builtin = and_(Skill.tenant_id.is_(None), Skill.is_builtin.is_(True))
    if current_user.tenant_id:
        return or_(global_builtin, Skill.tenant_id == current_user.tenant_id)
    if current_user.role == "platform_admin":
        return None
    return global_builtin


def _skill_visible_to_user(skill: Skill, current_user: User) -> bool:
    """Check whether the caller can read a specific skill."""
    if current_user.role == "platform_admin":
        if current_user.tenant_id:
            return (skill.tenant_id is None and bool(getattr(skill, "is_builtin", False))) or str(
                skill.tenant_id
            ) == str(current_user.tenant_id)
        return True
    if skill.tenant_id is None:
        return bool(getattr(skill, "is_builtin", False))
    return bool(current_user.tenant_id and skill.tenant_id == current_user.tenant_id)


def _installable_folder_or_400(folder_name: str) -> None:
    """Reject a folder the installer would refuse later, before it is stored."""
    try:
        _safe_folder_name(folder_name)
    except ValueError:
        raise HTTPException(400, "Invalid skill folder name") from None


def _current_tenant_or_400(current_user: User):
    """Return the tenant that should own custom skills."""
    if not current_user.tenant_id:
        raise HTTPException(400, "No tenant associated")
    return current_user.tenant_id


def _assert_mutable_custom_skill(skill: Skill) -> None:
    """Builtin skills are global seed data; custom skills must be tenant-owned."""
    if skill.is_builtin:
        raise HTTPException(400, "Builtin skills are read-only")
    if skill.tenant_id is None:
        raise HTTPException(400, "Legacy unscoped custom skills cannot be modified; reinstall it under a tenant")


async def _ensure_custom_skill_available(
    db: AsyncSession,
    *,
    folder_name: str,
    name: str | None,
    tenant_id,
    exclude_skill_id=None,
) -> None:
    """Prevent tenant custom skills from colliding with builtin or same-tenant skills."""
    predicates = [Skill.folder_name == folder_name]
    if name:
        predicates.append(Skill.name == name)

    query = (
        select(Skill)
        .where(
            or_(*predicates),
            or_(
                and_(Skill.tenant_id.is_(None), Skill.is_builtin.is_(True)),
                Skill.tenant_id == tenant_id,
            ),
        )
        .limit(1)
    )
    if exclude_skill_id is not None:
        query = query.where(Skill.id != exclude_skill_id)

    result = await db.execute(query)
    collision = result.scalar_one_or_none()
    if collision:
        raise HTTPException(
            409,
            "A skill with the same name or folder already exists in this tenant scope "
            "or conflicts with a builtin skill.",
        )


async def _fetch_github_directory(
    owner: str,
    repo: str,
    path: str,
    branch: str = "main",
    token: str = "",
) -> list[dict]:
    """Recursively fetch all files from a GitHub directory via API.
    Returns [{"path": relative_path, "content": text}].
    """
    _token = token or _GITHUB_TOKEN_ENV
    files: list[dict] = []
    total_size = 0
    max_depth = 3  # Prevent runaway recursion
    headers = {"Authorization": f"Bearer {_token}"} if _token else {}

    async def _recurse(dir_path: str, rel_prefix: str, depth: int = 0):
        nonlocal total_size
        if depth > max_depth:
            return
        api_url = f"{GITHUB_API}/repos/{owner}/{repo}/contents/{dir_path}?ref={branch}"
        async with httpx.AsyncClient(timeout=30, headers=headers) as client:
            resp = await client.get(api_url)
            if resp.status_code == 404:
                raise HTTPException(404, f"GitHub path not found: {dir_path}")
            if resp.status_code == 403:
                raise HTTPException(429, "GitHub API rate limit exceeded. Try again later.")
            if resp.status_code != 200:
                raise HTTPException(502, f"GitHub API error: {resp.status_code}")
            items = resp.json()

        if isinstance(items, dict):
            # Single file (not a directory)
            items = [items]

        # Early guard: if at top level, check that SKILL.md exists
        if depth == 0:
            has_skill_md = any(i["name"].upper() == "SKILL.MD" and i["type"] == "file" for i in items)
            dir_count = sum(1 for i in items if i["type"] == "dir")
            if not has_skill_md:
                if dir_count > 5:
                    raise HTTPException(
                        400,
                        f"This directory contains {dir_count} subdirectories but no SKILL.md. "
                        "Please provide the URL to a specific skill directory.",
                    )
                raise HTTPException(400, "No SKILL.md found at the root of this directory — not a valid skill package.")

        for item in items:
            name = item["name"]
            rel = f"{rel_prefix}{name}" if rel_prefix else name

            if item["type"] == "dir":
                await _recurse(item["path"], f"{rel}/", depth + 1)
            elif item["type"] == "file":
                size = item.get("size", 0)
                total_size += size
                if total_size > MAX_SKILL_SIZE:
                    raise HTTPException(413, f"Skill exceeds size limit ({MAX_SKILL_SIZE // 1024}KB)")
                # Download file content
                async with httpx.AsyncClient(timeout=30, headers=headers) as client:
                    dl_resp = await client.get(item["url"])
                    if dl_resp.status_code == 200:
                        data = dl_resp.json()
                        content = base64.b64decode(data.get("content", "")).decode("utf-8", errors="replace")
                        files.append({"path": rel, "content": content})

    try:
        await _recurse(path, "")
    except HTTPException:
        raise
    except Exception as e:
        raise HTTPException(502, f"Failed to fetch files from GitHub: {e}")
    return files


async def _save_skill_to_db(
    folder_name: str,
    name: str,
    description: str,
    category: str,
    icon: str,
    files: list[dict],
    source_url: str | None = None,
    tenant_id: str | None = None,
    on_conflict: str = "error",
) -> dict:
    """Create a Skill + SkillFile records in the database."""
    import uuid as _uuid

    async with tenant_scoped_session(tenant_id) as db:
        tenant_uuid = _uuid.UUID(tenant_id) if tenant_id else None
        if tenant_uuid is None:
            raise HTTPException(400, "No tenant associated")
        if tenant_uuid:
            existing = await db.execute(
                select(Skill).where(
                    Skill.folder_name == folder_name,
                    or_(
                        and_(Skill.tenant_id.is_(None), Skill.is_builtin.is_(True)),
                        Skill.tenant_id == tenant_uuid,
                    ),
                )
            )
        else:
            existing = await db.execute(
                select(Skill).where(
                    Skill.folder_name == folder_name,
                    Skill.tenant_id.is_(None),
                )
            )
        existing_skill = existing.scalar_one_or_none()
        if existing_skill:
            if on_conflict == "return_existing":
                return {
                    "id": str(existing_skill.id),
                    "name": existing_skill.name,
                    "folder_name": existing_skill.folder_name,
                    "status": "already_installed",
                }
            raise HTTPException(
                409,
                f"A skill with folder name '{folder_name}' already exists. Delete it first or use a different name.",
            )

        skill = Skill(
            name=name,
            description=description,
            category=category,
            icon=icon,
            folder_name=folder_name,
            is_builtin=False,
            tenant_id=tenant_uuid,
        )
        db.add(skill)
        await db.flush()

        for f in files:
            # PostgreSQL text columns cannot store null bytes
            content = f["content"].replace("\x00", "") if f.get("content") else ""
            db.add(SkillFile(skill_id=skill.id, path=f["path"], content=content))

        await db.commit()
        return {"id": str(skill.id), "name": skill.name, "folder_name": skill.folder_name}


async def _find_existing_skill_by_folder_name(folder_name: str, tenant_id: str | None = None) -> Skill | None:
    """Return an existing skill by folder name within the current scope."""
    import uuid as _uuid

    async with tenant_scoped_session(tenant_id) as db:
        tenant_uuid = _uuid.UUID(tenant_id) if tenant_id else None
        if tenant_uuid:
            result = await db.execute(
                select(Skill).where(
                    Skill.folder_name == folder_name,
                    or_(
                        and_(Skill.tenant_id.is_(None), Skill.is_builtin.is_(True)),
                        Skill.tenant_id == tenant_uuid,
                    ),
                )
            )
        else:
            result = await db.execute(
                select(Skill).where(
                    Skill.folder_name == folder_name,
                    Skill.tenant_id.is_(None),
                )
            )
        return result.scalar_one_or_none()


# ─── ClawHub Integration ─────────────────────────────


@router.get("/clawhub/search")
async def search_clawhub(q: str, current_user: User = Depends(get_current_user)):
    """Proxy search requests to the ClawHub API."""
    tenant_id = str(current_user.tenant_id) if current_user.tenant_id else None
    api_key = await _get_clawhub_key(tenant_id)
    async with httpx.AsyncClient(timeout=15) as client:
        resp = await client.get(f"{CLAWHUB_BASE}/search", params={"q": q}, headers=_clawhub_headers(api_key))
        if resp.status_code != 200:
            raise HTTPException(502, f"ClawHub search failed: {resp.status_code}")
        data = resp.json()
    results = data.get("results", [])
    return [
        {
            "slug": r.get("slug"),
            "displayName": r.get("displayName"),
            "summary": r.get("summary"),
            "score": r.get("score"),
        }
        for r in results
    ]


@router.get("/clawhub/detail/{slug}")
async def clawhub_detail(slug: str, current_user: User = Depends(get_current_user)):
    """Fetch full metadata for a skill from ClawHub."""
    tenant_id = str(current_user.tenant_id) if current_user.tenant_id else None
    api_key = await _get_clawhub_key(tenant_id)
    try:
        async with httpx.AsyncClient(timeout=15) as client:
            resp = await client.get(f"{CLAWHUB_BASE}/v1/skills/{slug}", headers=_clawhub_headers(api_key))
            if resp.status_code == 404:
                raise HTTPException(404, f"Skill '{slug}' not found on ClawHub")
            if resp.status_code == 429:
                raise HTTPException(429, "ClawHub rate limit exceeded. Please wait a moment and try again.")
            if resp.status_code != 200:
                raise HTTPException(502, f"ClawHub API error: {resp.status_code}")
            return resp.json()
    except HTTPException:
        raise
    except Exception as e:
        raise HTTPException(502, f"Failed to connect to ClawHub: {e}")


@router.post("/clawhub/install")
async def install_from_clawhub(body: ClawhubInstallIn, current_user: User = Depends(get_current_user)):
    """Install a skill from ClawHub into the global registry."""
    # Resolve tenant GitHub token
    tenant_id = str(current_user.tenant_id) if current_user.tenant_id else None
    if tenant_id is None:
        raise HTTPException(400, "No tenant associated")
    token = await _get_github_token(tenant_id)
    slug = body.slug

    existing = await _find_existing_skill_by_folder_name(slug, tenant_id)
    if existing is not None:
        return {
            "id": str(existing.id),
            "name": existing.name,
            "folder_name": existing.folder_name,
            "status": "already_installed",
            "source": "clawhub",
        }

    # 1. Fetch metadata from ClawHub (with retry for rate limits)
    api_key = await _get_clawhub_key(tenant_id)
    ch_headers = _clawhub_headers(api_key)
    meta = None
    for attempt in range(3):
        try:
            async with httpx.AsyncClient(timeout=15) as client:
                resp = await client.get(f"{CLAWHUB_BASE}/v1/skills/{slug}", headers=ch_headers)
                if resp.status_code == 404:
                    raise HTTPException(404, f"Skill '{slug}' not found on ClawHub")
                if resp.status_code == 429:
                    if attempt < 2:
                        await asyncio.sleep(1 + attempt)  # 1s, 2s backoff
                        continue
                    raise HTTPException(429, "ClawHub rate limit exceeded. Please wait a moment and try again.")
                if resp.status_code != 200:
                    raise HTTPException(502, f"ClawHub API error: {resp.status_code}")
                meta = resp.json()
                break
        except HTTPException:
            raise
        except Exception as e:
            if attempt < 2:
                await asyncio.sleep(1)
                continue
            raise HTTPException(502, f"Failed to connect to ClawHub: {e}")

    skill_info = meta.get("skill", {})
    owner_info = meta.get("owner", {})
    moderation = meta.get("moderation") or {}

    handle = owner_info.get("handle", "").lower()
    if not handle:
        raise HTTPException(400, "Could not determine skill owner handle from ClawHub")

    # 2. Build result with moderation warning
    is_suspicious = moderation.get("isSuspicious", False)
    moderation_summary = moderation.get("summary", "")

    # 3. Stage remote GitHub archive through the materializer boundary.
    github_path = f"skills/{handle}/{slug}"
    github_url = f"https://github.com/openclaw/skills/tree/main/{github_path}"
    result = await stage_remote_external_skill_source_review_for_tenant(
        tenant_id=current_user.tenant_id,
        created_by_user_id=current_user.id,
        source_uri=f"clawhub:{slug}",
        fetch_uri=github_url,
        folder_name=slug,
        source_format="clawhub_skill",
        token=token,
    )

    files = _review_materialized_files(result)

    # 4. Extract name/description from SKILL.md when materialization produced one.
    skill_md = next((f for f in files if f["path"].upper() == "SKILL.MD"), None)
    frontmatter = _parse_skill_md_frontmatter(skill_md["content"]) if skill_md else {}
    name = frontmatter.get("name", skill_info.get("displayName", slug))
    description = frontmatter.get("description", skill_info.get("summary", ""))

    # 5. Classify portability tier for the review report payload.
    tier = classify_portability(skill_md["content"]) if skill_md else None
    has_scripts = any("/" in f["path"] for f in files if f["path"] != "SKILL.md")

    result["tier"] = tier
    result["name"] = name
    result["description"] = description
    result["is_suspicious"] = is_suspicious
    result["moderation_summary"] = moderation_summary
    result["has_scripts"] = has_scripts
    result["file_count"] = len(files)
    result["source"] = "clawhub"
    return result


@router.post("/import-from-url")
async def import_from_url(body: UrlImportIn, current_user: User = Depends(get_current_user)):
    """Import a skill from any GitHub URL into the global registry."""
    tenant_id = str(current_user.tenant_id) if current_user.tenant_id else None
    if tenant_id is None:
        raise HTTPException(400, "No tenant associated")
    token = await _get_github_token(tenant_id)
    parsed = _parse_github_url(body.url)
    if not parsed:
        raise HTTPException(
            400, "Invalid GitHub URL. Expected format: https://github.com/{owner}/{repo}/tree/{branch}/{path}"
        )

    repo, path = parsed["repo"], parsed["path"]

    # Derive folder_name from the last path segment
    folder_name = path.rstrip("/").split("/")[-1] if path else repo

    existing = await _find_existing_skill_by_folder_name(folder_name, tenant_id)
    if existing is not None:
        return {
            "id": str(existing.id),
            "name": existing.name,
            "folder_name": existing.folder_name,
            "status": "already_installed",
            "source": "url",
        }

    result = await stage_remote_external_skill_source_review_for_tenant(
        tenant_id=current_user.tenant_id,
        created_by_user_id=current_user.id,
        source_uri=body.url,
        folder_name=folder_name,
        source_format="external_skill_url",
        token=token,
    )
    files = _review_materialized_files(result)
    skill_md = next((f for f in files if f["path"].upper() == "SKILL.MD"), None)
    frontmatter = _parse_skill_md_frontmatter(skill_md["content"]) if skill_md else {}
    name = frontmatter.get("name", folder_name)
    description = frontmatter.get("description", "")
    tier = classify_portability(skill_md["content"]) if skill_md else None

    result["tier"] = tier
    result["name"] = name
    result["description"] = description
    result["file_count"] = len(files)
    result["source"] = "url"
    return result


@router.post("/import-from-url/preview")
async def preview_url_import(body: UrlImportIn, current_user: User = Depends(get_current_user)):
    """Preview what will be imported from a GitHub URL without saving."""
    tenant_id = str(current_user.tenant_id) if current_user.tenant_id else None
    token = await _get_github_token(tenant_id)
    parsed = _parse_github_url(body.url)
    if not parsed:
        raise HTTPException(400, "Invalid GitHub URL format")

    owner, repo, branch, path = parsed["owner"], parsed["repo"], parsed["branch"], parsed["path"]

    files = await _fetch_github_directory(owner, repo, path, branch, token=token)
    if not files:
        raise HTTPException(404, "No files found at the specified path")

    skill_md = next((f for f in files if f["path"].upper() == "SKILL.MD"), None)
    if not skill_md:
        raise HTTPException(400, "No SKILL.md found — not a valid skill package")

    frontmatter = _parse_skill_md_frontmatter(skill_md["content"])
    tier = classify_portability(skill_md["content"])
    guard_report = scan_skill_files(files, source=body.url)

    return {
        "name": frontmatter.get("name", path.rstrip("/").split("/")[-1] if path else repo),
        "description": frontmatter.get("description", ""),
        "tier": tier,
        "files": [{"path": f["path"], "size": len(f["content"])} for f in files],
        "total_size": sum(len(f["content"]) for f in files),
        "has_scripts": any("/" in f["path"] for f in files if f["path"] != "SKILL.md"),
        "skill_guard": guard_report.to_dict(),
    }


# ─── Standard CRUD ────────────────────────────────────


@router.get("/")
async def list_skills(current_user: User = Depends(get_current_user)):
    """List global skills scoped by tenant (builtin + tenant-specific)."""
    async with tenant_scoped_session(current_user.tenant_id) as db:
        query = select(Skill).options(selectinload(Skill.files)).order_by(Skill.name)
        scope_clause = _skill_scope_clause(current_user)
        if scope_clause is not None:
            query = query.where(scope_clause)
        result = await db.execute(query)
        skills = result.scalars().all()

        def _skill_declared_metadata(skill: Skill) -> tuple[list[str], list[str]]:
            skill_md = next((f.content for f in skill.files if f.path.upper() == "SKILL.MD"), "")
            frontmatter = _parse_skill_md_frontmatter(skill_md)
            declared_tools = frontmatter.get("tools") or []
            declared_packs = frontmatter.get("packs") or []
            return (
                [str(tool) for tool in declared_tools if tool],
                [str(pack) for pack in declared_packs if pack],
            )

        return [
            {
                "id": str(s.id),
                "name": s.name,
                "description": s.description,
                "category": s.category,
                "icon": s.icon,
                "folder_name": s.folder_name,
                "is_builtin": s.is_builtin,
                "is_default": s.is_default,
                "declared_tools": _skill_declared_metadata(s)[0],
                "declared_packs": _skill_declared_metadata(s)[1],
                "created_at": s.created_at.isoformat() if s.created_at else None,
            }
            for s in skills
        ]


@router.get("/{skill_id}")
async def get_skill(
    skill_id: str,
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    """Get a skill with its files."""
    result = await db.execute(select(Skill).where(Skill.id == skill_id).options(selectinload(Skill.files)))
    skill = result.scalar_one_or_none()
    if not skill or not _skill_visible_to_user(skill, current_user):
        raise HTTPException(404, "Skill not found")
    skill_md = next((f.content for f in skill.files if f.path.upper() == "SKILL.MD"), "")
    frontmatter = _parse_skill_md_frontmatter(skill_md)
    return {
        "id": str(skill.id),
        "name": skill.name,
        "description": skill.description,
        "category": skill.category,
        "icon": skill.icon,
        "folder_name": skill.folder_name,
        "is_builtin": skill.is_builtin,
        "declared_tools": [str(tool) for tool in (frontmatter.get("tools") or []) if tool],
        "declared_packs": [str(pack) for pack in (frontmatter.get("packs") or []) if pack],
        "files": [{"path": f.path, "content": f.content} for f in skill.files],
    }


@router.post("/")
async def create_skill(
    body: SkillCreateIn,
    current_user: User = Depends(get_current_admin),
):
    """Create a custom skill."""
    _installable_folder_or_400(body.folder_name)
    files_for_guard = (
        [{"path": f.path, "content": f.content} for f in body.files]
        if body.files
        else [
            {
                "path": "SKILL.md",
                "content": f"---\nname: {body.name}\ndescription: {body.description}\n---\n\n# {body.name}\n\n## Overview\n{body.description}\n",
            }
        ]
    )
    _guard_skill_files_or_raise(files_for_guard, source="admin_create")
    async with tenant_scoped_session(current_user.tenant_id) as db:
        tenant_id = _current_tenant_or_400(current_user)
        await _ensure_custom_skill_available(
            db,
            folder_name=body.folder_name,
            name=body.name,
            tenant_id=tenant_id,
        )
        skill = Skill(
            name=body.name,
            description=body.description,
            category=body.category,
            icon=body.icon,
            folder_name=body.folder_name,
            is_builtin=False,
            tenant_id=tenant_id,
        )
        db.add(skill)
        await db.flush()

        if not body.files:
            # Auto-create a SKILL.md template
            db.add(
                SkillFile(
                    skill_id=skill.id,
                    path="SKILL.md",
                    content=f"---\nname: {body.name}\ndescription: {body.description}\n---\n\n# {body.name}\n\n## Overview\n{body.description}\n",
                )
            )
        else:
            for f in body.files:
                db.add(SkillFile(skill_id=skill.id, path=f.path, content=f.content))

        await db.flush()
        await db.refresh(skill, attribute_names=["files"])
        from app.services.ai_asset_adapters import project_skill
        from app.services.ai_assets import register_projection

        projection = project_skill(skill, owner_user_id=current_user.id)
        await register_projection(
            db,
            projection,
            change_source="create",
            actor_user_id=current_user.id,
            change_message="Skill created",
        )
        from app.services.config_versioning import save_revision

        await save_revision(db, entity_type="registry_skill_original", entity_id=skill.id, tenant_id=tenant_id,
            content=projection.content, change_source="create", changed_by_user_id=current_user.id,
            change_message="Original registry Skill form captured")
        await db.commit()
        return {"id": str(skill.id), "name": skill.name}


class SkillUpdateIn(BaseModel):
    name: str | None = None
    description: str | None = None
    category: str | None = None
    icon: str | None = None
    files: list[SkillFileIn] | None = None


@router.put("/{skill_id}")
async def update_skill(
    skill_id: str,
    body: SkillUpdateIn,
    current_user: User = Depends(get_current_admin),
):
    """Update a skill's metadata and/or files."""
    if body.files is not None:
        _guard_skill_files_or_raise(
            [{"path": f.path, "content": f.content} for f in body.files],
            source=f"admin_update:{skill_id}",
        )
    async with tenant_scoped_session(current_user.tenant_id) as db:
        result = await db.execute(select(Skill).where(Skill.id == skill_id).options(selectinload(Skill.files)))
        skill = result.scalar_one_or_none()
        if not skill or not _skill_visible_to_user(skill, current_user):
            raise HTTPException(404, "Skill not found")
        _assert_mutable_custom_skill(skill)

        await _ensure_custom_skill_available(
            db,
            folder_name=skill.folder_name,
            name=body.name or skill.name,
            tenant_id=skill.tenant_id,
            exclude_skill_id=skill.id,
        )

        if body.name is not None:
            skill.name = body.name
        if body.description is not None:
            skill.description = body.description
        if body.category is not None:
            skill.category = body.category
        if body.icon is not None:
            skill.icon = body.icon

        # Replace files if provided
        if body.files is not None:
            for f in skill.files:
                await db.delete(f)
            await db.flush()
            for f in body.files:
                db.add(SkillFile(skill_id=skill.id, path=f.path, content=f.content))

        await db.flush()
        await db.refresh(skill, attribute_names=["files"])
        from app.services.ai_asset_adapters import project_skill
        from app.services.ai_assets import register_projection

        await register_projection(
            db,
            project_skill(skill, owner_user_id=current_user.id),
            change_source="update",
            actor_user_id=current_user.id,
            change_message="Skill updated",
        )
        await db.commit()
        return {"id": str(skill.id), "name": skill.name}


@router.delete("/{skill_id}")
async def delete_skill(
    skill_id: str,
    current_user: User = Depends(get_current_admin),
):
    """Delete a skill (not builtin)."""
    async with tenant_scoped_session(current_user.tenant_id) as db:
        result = await db.execute(select(Skill).where(Skill.id == skill_id).options(selectinload(Skill.files)))
        skill = result.scalar_one_or_none()
        if not skill or not _skill_visible_to_user(skill, current_user):
            raise HTTPException(404, "Skill not found")
        if skill.is_builtin:
            raise HTTPException(400, "Cannot delete builtin skill")
        from app.services.ai_asset_adapters import project_skill
        from app.services.ai_assets import register_projection

        await register_projection(
            db,
            project_skill(skill, owner_user_id=current_user.id, lifecycle_status="deleted"),
            change_source="revoke",
            actor_user_id=current_user.id,
            change_message="Skill deleted",
        )
        await db.delete(skill)
        await db.commit()
        return {"ok": True}


# ─── Tenant GitHub Token Settings ───────────────────────────


class SkillSettingsIn(BaseModel):
    github_token: str | None = None
    clawhub_key: str | None = None


async def _upsert_tenant_setting(tenant_id, key: str, value: str):
    """Helper to upsert a tenant setting."""
    from app.models.tenant_setting import TenantSetting

    async with tenant_scoped_session(tenant_id) as db:
        result = await db.execute(
            select(TenantSetting).where(
                TenantSetting.tenant_id == tenant_id,
                TenantSetting.key == key,
            )
        )
        existing = result.scalar_one_or_none()
        if existing:
            existing.value = {"token": value}
        else:
            db.add(
                TenantSetting(
                    tenant_id=tenant_id,
                    key=key,
                    value={"token": value},
                )
            )
        await db.commit()


def _mask_token(token: str) -> str:
    if token and len(token) > 8:
        return f"{token[:4]}...{token[-4:]}"
    return "****" if token else ""


@router.get("/settings/token")
async def get_skill_token_status(
    current_user=Depends(get_current_admin),
):
    """Report the selected company's keys; only operators can inspect environment defaults."""
    tenant_id = str(current_user.tenant_id) if current_user.tenant_id else None
    if current_user.role == "org_admin":
        tenant_id = str(_current_tenant_or_400(current_user))
        gh_token = await _get_tenant_setting(tenant_id, "github_token")
        ch_key = await _get_tenant_setting(tenant_id, "clawhub_key")
    else:
        gh_token = await _get_github_token(tenant_id)
        ch_key = await _get_clawhub_key(tenant_id)
    return {
        "configured": bool(gh_token),
        "source": "tenant" if tenant_id else "env",
        "masked": _mask_token(gh_token),
        "clawhub_configured": bool(ch_key),
        "clawhub_masked": _mask_token(ch_key),
    }


@router.put("/settings/token")
async def set_skill_token(
    body: SkillSettingsIn,
    current_user=Depends(get_current_admin),
):
    """Save GitHub token and/or ClawHub key for this tenant."""
    if not current_user.tenant_id:
        raise HTTPException(400, "No tenant associated")

    if body.github_token is not None:
        await _upsert_tenant_setting(current_user.tenant_id, "github_token", body.github_token)
    if body.clawhub_key is not None:
        await _upsert_tenant_setting(current_user.tenant_id, "clawhub_key", body.clawhub_key)
    return {"ok": True}


# ─── Path-based browse endpoints for FileBrowser ───────────


@router.get("/browse/list")
async def browse_list(path: str = "", current_user: User = Depends(get_current_user)):
    """List skill folders (root) or files/subdirs within a skill folder."""
    async with tenant_scoped_session(current_user.tenant_id) as db:
        if not path or path == "/":
            # Root: list all skill folders (scoped by tenant)
            query = select(Skill).order_by(Skill.name)
            scope_clause = _skill_scope_clause(current_user)
            if scope_clause is not None:
                query = query.where(scope_clause)
            result = await db.execute(query)
            skills = result.scalars().all()
            return [{"name": s.folder_name, "path": s.folder_name, "is_dir": True, "size": 0} for s in skills]

        # Inside a skill folder — resolve the skill and relative subpath
        clean = path.strip("/")
        folder = clean.split("/")[0]
        # Resolve skill folder scoped by tenant
        skill_q = select(Skill).where(Skill.folder_name == folder).options(selectinload(Skill.files))
        scope_clause = _skill_scope_clause(current_user)
        if scope_clause is not None:
            skill_q = skill_q.where(scope_clause)
        result = await db.execute(skill_q)
        skill = result.scalar_one_or_none()
        if not skill:
            return []

        # Calculate the relative prefix within the skill (empty = skill root)
        sub = clean[len(folder) :].strip("/")  # e.g. "" or "scripts" or "scripts/sub"

        items = []
        seen_dirs: set[str] = set()
        for f in skill.files:
            if sub:
                # Only files that start with this sub prefix
                if not f.path.startswith(sub + "/"):
                    continue
                remainder = f.path[len(sub) + 1 :]  # strip "scripts/" prefix
            else:
                remainder = f.path

            if "/" in remainder:
                # This file is in a subdirectory — show the directory
                dir_name = remainder.split("/")[0]
                if dir_name not in seen_dirs:
                    seen_dirs.add(dir_name)
                    dir_path = f"{folder}/{sub}/{dir_name}" if sub else f"{folder}/{dir_name}"
                    items.append({"name": dir_name, "path": dir_path, "is_dir": True, "size": 0})
            else:
                # Direct child file
                file_path = f"{folder}/{f.path}"
                items.append({"name": remainder, "path": file_path, "is_dir": False, "size": len(f.content.encode())})

        return items


@router.get("/browse/read")
async def browse_read(path: str, current_user: User = Depends(get_current_user)):
    """Read a file from a skill folder."""
    parts = path.strip("/").split("/", 1)
    if len(parts) < 2:
        raise HTTPException(400, "Path must include folder and file")
    folder, file_path = parts
    async with tenant_scoped_session(current_user.tenant_id) as db:
        skill_q = select(Skill).where(Skill.folder_name == folder).options(selectinload(Skill.files))
        scope_clause = _skill_scope_clause(current_user)
        if scope_clause is not None:
            skill_q = skill_q.where(scope_clause)
        result = await db.execute(skill_q)
        skill = result.scalar_one_or_none()
        if not skill:
            raise HTTPException(404, "Skill not found")
        for f in skill.files:
            if f.path == file_path:
                return {"content": f.content}
        raise HTTPException(404, "File not found")


class BrowseWriteIn(BaseModel):
    path: str
    content: str


@router.put("/browse/write")
async def browse_write(body: BrowseWriteIn, current_user: User = Depends(get_current_admin)):
    """Write a file in a skill folder. Creates the skill if the folder doesn't exist."""
    parts = body.path.strip("/").split("/", 1)
    if len(parts) < 2:
        raise HTTPException(400, "Path must include folder and file")
    folder, file_path = parts
    _installable_folder_or_400(folder)
    _guard_skill_files_or_raise([{"path": file_path, "content": body.content}], source="admin_browse_write")
    async with tenant_scoped_session(current_user.tenant_id) as db:
        skill_q = select(Skill).where(Skill.folder_name == folder).options(selectinload(Skill.files))
        scope_clause = _skill_scope_clause(current_user)
        if scope_clause is not None:
            skill_q = skill_q.where(scope_clause)
        result = await db.execute(skill_q)
        skill = result.scalar_one_or_none()
        created = skill is None
        if not skill:
            tenant_id = _current_tenant_or_400(current_user)
            await _ensure_custom_skill_available(
                db,
                folder_name=folder,
                name=folder.replace("-", " ").title(),
                tenant_id=tenant_id,
            )
            # Auto-create skill from folder name, scoped to tenant
            skill = Skill(
                name=folder.replace("-", " ").title(),
                description="",
                category="custom",
                icon="--",
                folder_name=folder,
                is_builtin=False,
                tenant_id=tenant_id,
                files=[],
            )
            db.add(skill)
            await db.flush()
        else:
            _assert_mutable_custom_skill(skill)

        # Upsert file
        existing = None
        for f in skill.files:
            if f.path == file_path:
                existing = f
                break
        if existing:
            existing.content = body.content
        else:
            db.add(SkillFile(skill_id=skill.id, path=file_path, content=body.content))
        await db.flush()
        await db.refresh(skill, attribute_names=["files"])
        from app.services.ai_asset_adapters import project_skill
        from app.services.ai_assets import register_projection

        await register_projection(
            db,
            project_skill(skill, owner_user_id=current_user.id),
            change_source="create" if created else "update",
            actor_user_id=current_user.id,
            change_message=f"Skill file written: {file_path}",
        )
        await db.commit()
        return {"ok": True}


@router.delete("/browse/delete")
async def browse_delete(path: str, current_user: User = Depends(get_current_admin)):
    """Delete a file or an entire skill folder."""
    parts = path.strip("/").split("/", 1)
    folder = parts[0]
    async with tenant_scoped_session(current_user.tenant_id) as db:
        skill_q = select(Skill).where(Skill.folder_name == folder).options(selectinload(Skill.files))
        scope_clause = _skill_scope_clause(current_user)
        if scope_clause is not None:
            skill_q = skill_q.where(scope_clause)
        result = await db.execute(skill_q)
        skill = result.scalar_one_or_none()
        if not skill:
            raise HTTPException(404, "Skill not found")
        if skill.is_builtin:
            raise HTTPException(400, "Cannot delete builtin skill")

        if len(parts) == 1:
            # Delete entire skill
            from app.services.ai_asset_adapters import project_skill
            from app.services.ai_assets import register_projection

            await register_projection(
                db,
                project_skill(skill, owner_user_id=current_user.id, lifecycle_status="deleted"),
                change_source="delete",
                actor_user_id=current_user.id,
                change_message="Skill deleted through file browser",
            )
            await db.delete(skill)
        else:
            # Delete specific file
            file_path = parts[1]
            for f in skill.files:
                if f.path == file_path:
                    await db.delete(f)
                    break
            await db.flush()
            await db.refresh(skill, attribute_names=["files"])
            from app.services.ai_asset_adapters import project_skill
            from app.services.ai_assets import register_projection

            await register_projection(
                db,
                project_skill(skill, owner_user_id=current_user.id),
                change_source="update",
                actor_user_id=current_user.id,
                change_message=f"Skill file deleted: {file_path}",
            )
        await db.commit()
        return {"ok": True}
