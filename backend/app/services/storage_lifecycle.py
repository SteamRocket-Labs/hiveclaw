"""Evidence-first lifecycle for large local Agent transaction payloads.

The service deliberately separates read-only inventory/mark from mutation.
Every apply operation is bound to the exact immutable manifest SHA-256 and
rechecks the authoritative journal under the per-Agent asset lock. Unknown,
corrupt, unowned, pinned, held, or changed objects are reported and preserved.
"""

from __future__ import annotations

import hashlib
import json
import os
import shutil
import uuid
from collections import Counter
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any, Iterable

from app.memory.t0 import ledger
from app.services import agent_asset_transaction as asset_tx

MANIFEST_SCHEMA = "hive.storage_lifecycle_manifest.v1"
RECEIPT_SCHEMA = "hive.storage_lifecycle_receipt.v1"
DEFAULT_TRANSACTION_ROLLBACK_WINDOW = timedelta(hours=24)
DEFAULT_QUARANTINE_GRACE = timedelta(hours=24)
SAFE_LEGACY_FINALIZE_OPERATIONS = frozenset(
    {
        "active_skill_package_install",
        "startup_default_registry_skill_batch",
    }
)


class StorageLifecycleError(RuntimeError):
    """Base storage lifecycle failure."""


class StorageManifestMismatchError(StorageLifecycleError):
    """An apply request did not bind the exact generated manifest."""


def _now(value: datetime | None = None) -> datetime:
    resolved = value or datetime.now(UTC)
    if resolved.tzinfo is None:
        resolved = resolved.replace(tzinfo=UTC)
    return resolved.astimezone(UTC)


def _parse_timestamp(value: Any) -> datetime | None:
    if not value:
        return None
    try:
        parsed = datetime.fromisoformat(str(value))
    except (TypeError, ValueError):
        return None
    if parsed.tzinfo is None:
        parsed = parsed.replace(tzinfo=UTC)
    return parsed.astimezone(UTC)


def _canonical_bytes(payload: dict[str, Any]) -> bytes:
    unsigned = {key: value for key, value in payload.items() if key != "manifest_sha256"}
    return json.dumps(unsigned, ensure_ascii=False, sort_keys=True, separators=(",", ":")).encode("utf-8")


def manifest_sha256(payload: dict[str, Any]) -> str:
    return hashlib.sha256(_canonical_bytes(payload)).hexdigest()


def _seal_manifest(payload: dict[str, Any]) -> dict[str, Any]:
    sealed = dict(payload)
    sealed["manifest_sha256"] = manifest_sha256(sealed)
    return sealed


def _validate_manifest(payload: dict[str, Any], expected_manifest_sha256: str, *, mode: str) -> str:
    declared = str(payload.get("manifest_sha256") or "")
    actual = manifest_sha256(payload)
    expected = str(expected_manifest_sha256 or "")
    if not expected or declared != actual or expected != actual:
        raise StorageManifestMismatchError(
            f"storage lifecycle manifest mismatch: expected={expected or '<empty>'} declared={declared or '<empty>'} actual={actual}"
        )
    if payload.get("schema_version") != MANIFEST_SCHEMA or payload.get("mode") != mode:
        raise StorageManifestMismatchError(f"expected a {mode} manifest")
    return actual


def _sha256_file(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as handle:
        for chunk in iter(lambda: handle.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def _tree_bytes(path: Path) -> int:
    if not path.exists():
        return 0
    if path.is_file():
        return path.stat().st_size
    return sum(item.stat().st_size for item in path.rglob("*") if item.is_file())


def _payload_paths(transaction_dir: Path) -> list[Path]:
    return [path for name in ("stage", "backups") if (path := transaction_dir / name).exists()]


def _payload_bytes(transaction_dir: Path) -> int:
    return sum(_tree_bytes(path) for path in _payload_paths(transaction_dir))


def _agent_roots(data_root: Path) -> Iterable[Path]:
    if not data_root.is_dir():
        return ()
    roots: list[Path] = []
    for path in sorted(item for item in data_root.iterdir() if item.is_dir() and not item.name.startswith(".")):
        try:
            uuid.UUID(path.name)
        except ValueError:
            continue
        roots.append(path)
    return tuple(roots)


def _journal_paths(data_root: Path) -> Iterable[tuple[Path, Path]]:
    for agent_root in _agent_roots(data_root):
        transactions = agent_root / "runtime_artifacts" / "asset_transactions" / "transactions"
        if not transactions.is_dir():
            continue
        for journal_path in sorted(transactions.glob("*/journal.json")):
            yield agent_root, journal_path


def _read_journal(journal_path: Path) -> dict[str, Any]:
    try:
        payload = json.loads(journal_path.read_text(encoding="utf-8"))
    except (OSError, UnicodeError, json.JSONDecodeError) as exc:
        raise StorageLifecycleError(f"invalid transaction journal: {journal_path}") from exc
    if not isinstance(payload, dict):
        raise StorageLifecycleError(f"transaction journal is not an object: {journal_path}")
    return payload


def _relative(data_root: Path, path: Path) -> str:
    return path.resolve().relative_to(data_root.resolve()).as_posix()


def _hold(*, agent_id: str, journal_path: Path, data_root: Path, reason: str) -> dict[str, Any]:
    return {
        "agent_id": agent_id,
        "transaction_id": journal_path.parent.name,
        "journal_path": _relative(data_root, journal_path),
        "reason": reason,
    }


def inventory_storage(
    data_root: Path | str,
    *,
    agent_tenants: dict[str, str] | None = None,
    now: datetime | None = None,
) -> dict[str, Any]:
    """Read-only exact inventory. It never creates control directories."""

    root = Path(data_root).resolve()
    operation_counts: Counter[str] = Counter()
    status_counts: Counter[str] = Counter()
    lifecycle_counts: Counter[str] = Counter()
    records: list[dict[str, Any]] = []
    holds: list[dict[str, Any]] = []
    total_bytes = 0
    payload_bytes = 0
    for agent_root, journal_path in _journal_paths(root):
        try:
            journal = _read_journal(journal_path)
        except StorageLifecycleError:
            holds.append(_hold(agent_id=agent_root.name, journal_path=journal_path, data_root=root, reason="journal_corrupt"))
            continue
        transaction_bytes = _tree_bytes(journal_path.parent)
        transaction_payload_bytes = _payload_bytes(journal_path.parent)
        total_bytes += transaction_bytes
        payload_bytes += transaction_payload_bytes
        operation = str(journal.get("operation") or "unknown")
        status = str(journal.get("status") or "unknown")
        lifecycle = str(journal.get("lifecycle_state") or "legacy_unclassified")
        operation_counts[operation] += 1
        status_counts[status] += 1
        lifecycle_counts[lifecycle] += 1
        records.append(
            {
                "agent_id": agent_root.name,
                "tenant_id": (agent_tenants or {}).get(agent_root.name),
                "transaction_id": str(journal.get("transaction_id") or journal_path.parent.name),
                "operation": operation,
                "status": status,
                "lifecycle_state": lifecycle,
                "payload_state": str(journal.get("payload_state") or "hot"),
                "logical_bytes": transaction_bytes,
                "payload_bytes": transaction_payload_bytes,
                "journal_path": _relative(root, journal_path),
            }
        )
    records.sort(key=lambda item: (item["agent_id"], item["transaction_id"]))
    return {
        "schema_version": "hive.storage_inventory.v1",
        "generated_at": _now(now).isoformat(),
        "data_root": str(root),
        "transactions": {
            "count": len(records) + len(holds),
            "logical_bytes": total_bytes,
            "payload_bytes": payload_bytes,
            "by_operation": dict(sorted(operation_counts.items())),
            "by_status": dict(sorted(status_counts.items())),
            "by_lifecycle_state": dict(sorted(lifecycle_counts.items())),
            "records": records,
            "holds": holds,
        },
    }


def _operation_matches_current(agent_root: Path, journal: dict[str, Any]) -> bool:
    for operation in journal.get("operations") or []:
        target = asset_tx._target_path(agent_root, str(operation.get("path") or ""))
        action = str(operation.get("action") or "")
        if action == "write" and asset_tx._sha256_file(target) != operation.get("desired_sha256"):
            return False
        if action == "delete" and target.exists():
            return False
        if action == "append":
            if not target.exists() or target.stat().st_size != int(operation.get("desired_size") or -1):
                return False
            if asset_tx._tail_sha256(target, int(operation.get("append_size") or 0)) != operation.get(
                "append_sha256"
            ):
                return False
        if action not in {"write", "delete", "append", "truncate"}:
            return False
    return True


def build_transaction_backfill_manifest(
    data_root: Path | str,
    *,
    agent_tenants: dict[str, str],
    now: datetime | None = None,
) -> dict[str, Any]:
    """Classify legacy committed payloads; no journal or file is changed."""

    root = Path(data_root).resolve()
    candidates: list[dict[str, Any]] = []
    holds: list[dict[str, Any]] = []
    for agent_root, journal_path in _journal_paths(root):
        agent_id = agent_root.name
        tenant_id = str(agent_tenants.get(agent_id) or "")
        if not tenant_id:
            holds.append(_hold(agent_id=agent_id, journal_path=journal_path, data_root=root, reason="agent_tenant_authority_missing"))
            continue
        try:
            journal = _read_journal(journal_path)
        except StorageLifecycleError:
            holds.append(_hold(agent_id=agent_id, journal_path=journal_path, data_root=root, reason="journal_corrupt"))
            continue
        lifecycle = str(journal.get("lifecycle_state") or "legacy_unclassified")
        bind_tenant = lifecycle == "finalized" and not journal.get("tenant_id") and journal.get("payload_state") == "hot"
        if lifecycle in {"finalized", "compensated"} and not bind_tenant:
            continue
        if not bind_tenant and lifecycle != "legacy_unclassified":
            holds.append(_hold(agent_id=agent_id, journal_path=journal_path, data_root=root, reason="transaction_not_finalized"))
            continue
        if journal.get("status") != "committed":
            holds.append(_hold(agent_id=agent_id, journal_path=journal_path, data_root=root, reason="transaction_not_committed"))
            continue
        operation = str(journal.get("operation") or "unknown")
        if bind_tenant and (journal.get("schema_version") != asset_tx.SCHEMA_VERSION
                            or journal.get("transaction_id") != journal_path.parent.name):
            holds.append(_hold(agent_id=agent_id, journal_path=journal_path, data_root=root, reason="journal_identity_mismatch"))
            continue
        classification = {"classification": "finalized_tenant_binding"}
        if not bind_tenant:
            if operation not in SAFE_LEGACY_FINALIZE_OPERATIONS:
                holds.append(_hold(agent_id=agent_id, journal_path=journal_path, data_root=root, reason="operation_requires_manual_review"))
                continue
            try:
                current_revision = asset_tx.read_agent_asset_revision(agent_root)
                transaction_revision = int(journal["next_revision"])
            except (KeyError, TypeError, ValueError, asset_tx.AssetTransactionError):
                holds.append(_hold(agent_id=agent_id, journal_path=journal_path, data_root=root, reason="revision_evidence_invalid"))
                continue
            if transaction_revision > current_revision:
                holds.append(_hold(agent_id=agent_id, journal_path=journal_path, data_root=root, reason="transaction_revision_ahead"))
                continue
            if transaction_revision == current_revision and not _operation_matches_current(agent_root, journal):
                holds.append(_hold(agent_id=agent_id, journal_path=journal_path, data_root=root, reason="current_projection_mismatch"))
                continue
            classification = {
                "classification": "current_projection_verified" if transaction_revision == current_revision else "superseded_revision",
                "current_revision": current_revision,
                "transaction_revision": transaction_revision,
            }
        transaction_dir = journal_path.parent
        bytes_count = _payload_bytes(transaction_dir)
        if bytes_count <= 0:
            continue
        candidates.append(
            {
                "agent_id": agent_id,
                "tenant_id": tenant_id,
                "transaction_id": str(journal.get("transaction_id") or transaction_dir.name),
                "operation": operation,
                **classification,
                "journal_path": _relative(root, journal_path),
                "journal_sha256": _sha256_file(journal_path),
                "candidate_bytes": bytes_count,
                "payload_paths": [_relative(root, path) for path in _payload_paths(transaction_dir)],
            }
        )
    candidates.sort(key=lambda item: (item["agent_id"], item["transaction_id"]))
    holds.sort(key=lambda item: (item["agent_id"], item["transaction_id"]))
    return _seal_manifest(
        {
            "schema_version": MANIFEST_SCHEMA,
            "mode": "transaction_backfill",
            "policy_version": "transaction-finalization-v1",
            "run_id": f"backfill-{uuid.uuid4().hex}",
            "generated_at": _now(now).isoformat(),
            "candidate_count": len(candidates),
            "candidate_bytes": sum(int(item["candidate_bytes"]) for item in candidates),
            "candidates": candidates,
            "holds": holds,
        }
    )


def _write_receipt(data_root: Path, run_id: str, suffix: str, payload: dict[str, Any]) -> Path:
    receipt_path = data_root / ".storage_lifecycle" / "runs" / f"{run_id}.{suffix}.json"
    receipt_path.parent.mkdir(parents=True, exist_ok=True)
    asset_tx._atomic_write_json(receipt_path, payload)
    return receipt_path


def apply_transaction_backfill(
    data_root: Path | str,
    manifest: dict[str, Any],
    *,
    expected_manifest_sha256: str,
    agent_tenants: dict[str, str] | None = None,
    now: datetime | None = None,
) -> dict[str, Any]:
    root = Path(data_root).resolve()
    manifest_hash = _validate_manifest(manifest, expected_manifest_sha256, mode="transaction_backfill")
    current = _now(now)
    processed: list[dict[str, Any]] = []
    skipped: list[dict[str, Any]] = []
    for candidate in manifest.get("candidates") or []:
        journal_path = (root / str(candidate["journal_path"])).resolve()
        agent_root = root / str(candidate["agent_id"])
        handle = asset_tx._lock(agent_root)
        try:
            if not journal_path.is_file() or _sha256_file(journal_path) != candidate.get("journal_sha256"):
                skipped.append({**candidate, "reason": "candidate_changed"})
                continue
            journal = _read_journal(journal_path)
            if journal.get("status") != "committed" or str(journal.get("operation")) != candidate.get("operation"):
                skipped.append({**candidate, "reason": "candidate_changed"})
                continue
            tenant_binding = {
                "tenant_id": str(candidate["tenant_id"]),
                "tenant_authority_receipt": {
                    "source": "agents.tenant_id",
                    "agent_id": str(candidate["agent_id"]),
                    "tenant_id": str(candidate["tenant_id"]),
                    "manifest_sha256": manifest_hash,
                },
                "updated_at": current.isoformat(),
            }
            if candidate.get("classification") == "finalized_tenant_binding":
                if journal.get("lifecycle_state") != "finalized" or journal.get("tenant_id") or (
                    (agent_tenants or {}).get(agent_root.name) != candidate["tenant_id"]
                ):
                    skipped.append({**candidate, "reason": "tenant_authority_changed"})
                    continue
                asset_tx._atomic_write_json(journal_path, {**journal, **tenant_binding})
                processed.append(candidate)
                continue
            if str(journal.get("lifecycle_state") or "legacy_unclassified") != "legacy_unclassified":
                skipped.append({**candidate, "reason": "transaction_not_legacy"})
                continue
            committed_at = _parse_timestamp(journal.get("committed_at")) or current
            rollback_deadline = committed_at + DEFAULT_TRANSACTION_ROLLBACK_WINDOW
            recorded_deadline = _parse_timestamp(journal.get("rollback_deadline"))
            if recorded_deadline:
                rollback_deadline = max(rollback_deadline, recorded_deadline)
            pin_deadline = _parse_timestamp(journal.get("pinned_until"))
            # Legacy payloads retain their original commit-based rollback
            # window. Backfill must not invent a fresh 24-hour delay, and it
            # must not shorten an active pin.
            payload_gc_at = max(item for item in (rollback_deadline, pin_deadline, _parse_timestamp(journal.get("payload_gc_at"))) if item is not None)
            journal.update(
                {
                    **tenant_binding,
                    "retention_class": str(journal.get("retention_class") or "rollback_payload"),
                    "lifecycle_state": "finalized",
                    "finalized_at": current.isoformat(),
                    "rollback_deadline": rollback_deadline.isoformat(),
                    "payload_gc_at": payload_gc_at.isoformat(),
                    "payload_state": str(journal.get("payload_state") or "hot"),
                    "projection_ref": f"storage-backfill:{manifest_hash}",
                }
            )
            asset_tx._atomic_write_json(journal_path, journal)
            processed.append(candidate)
        finally:
            asset_tx._unlock(handle)
    report = {
        "schema_version": RECEIPT_SCHEMA,
        "mode": "transaction_backfill",
        "run_id": str(manifest["run_id"]),
        "manifest_sha256": manifest_hash,
        "processed_count": len(processed),
        "processed_bytes": sum(int(item["candidate_bytes"]) for item in processed),
        "skipped": skipped,
        "finished_at": current.isoformat(),
    }
    report["receipt_path"] = _relative(root, _write_receipt(root, report["run_id"], "backfill", report))
    return report


def _gc_eligibility(journal: dict[str, Any], *, now: datetime, payload_state: str = "hot") -> str | None:
    if journal.get("status") != "committed" or str(journal.get("lifecycle_state") or "") != "finalized":
        return "transaction_not_finalized"
    if str(journal.get("payload_state") or "hot") != payload_state:
        return "payload_not_" + payload_state
    if not str(journal.get("tenant_id") or ""):
        return "tenant_authority_missing"
    if bool(journal.get("legal_hold")):
        return "legal_hold"
    pinned_until = _parse_timestamp(journal.get("pinned_until"))
    if journal.get("pinned_until") is not None and pinned_until is None:
        return "pin_invalid"
    if pinned_until is not None and pinned_until > now:
        return "pinned"
    payload_gc_at = _parse_timestamp(journal.get("payload_gc_at"))
    rollback_deadline = _parse_timestamp(journal.get("rollback_deadline"))
    if payload_gc_at is None or rollback_deadline is None:
        return "retention_deadline_unverified"
    if max(payload_gc_at, rollback_deadline) > now:
        return "retention_active"
    return None


def build_transaction_gc_manifest(
    data_root: Path | str,
    *,
    now: datetime | None = None,
) -> dict[str, Any]:
    root = Path(data_root).resolve()
    current = _now(now)
    candidates: list[dict[str, Any]] = []
    holds: list[dict[str, Any]] = []
    for agent_root, journal_path in _journal_paths(root):
        try:
            journal = _read_journal(journal_path)
        except StorageLifecycleError:
            holds.append(_hold(agent_id=agent_root.name, journal_path=journal_path, data_root=root, reason="journal_corrupt"))
            continue
        reason = _gc_eligibility(journal, now=current)
        if reason is not None:
            if reason not in {"payload_not_hot", "retention_active"}:
                holds.append(_hold(agent_id=agent_root.name, journal_path=journal_path, data_root=root, reason=reason))
            continue
        bytes_count = _payload_bytes(journal_path.parent)
        if bytes_count <= 0:
            continue
        candidates.append(
            {
                "agent_id": agent_root.name,
                "tenant_id": str(journal["tenant_id"]),
                "transaction_id": str(journal.get("transaction_id") or journal_path.parent.name),
                "journal_path": _relative(root, journal_path),
                "journal_sha256": _sha256_file(journal_path),
                "candidate_bytes": bytes_count,
                "payload_paths": [_relative(root, path) for path in _payload_paths(journal_path.parent)],
                "reason": "finalized_rollback_payload_retention_elapsed",
            }
        )
    candidates.sort(key=lambda item: (item["agent_id"], item["transaction_id"]))
    holds.sort(key=lambda item: (item["agent_id"], item["transaction_id"]))
    return _seal_manifest(
        {
            "schema_version": MANIFEST_SCHEMA,
            "mode": "transaction_gc_dry_run",
            "policy_version": "transaction-payload-gc-v1",
            "run_id": f"gc-{uuid.uuid4().hex}",
            "generated_at": current.isoformat(),
            "candidate_count": len(candidates),
            "candidate_bytes": sum(int(item["candidate_bytes"]) for item in candidates),
            "candidates": candidates,
            "holds": holds,
        }
    )


def _remove_empty_parents(path: Path, *, stop: Path) -> None:
    current = path
    while current != stop:
        try:
            current.rmdir()
        except OSError:
            break
        current = current.parent


def _transaction_quarantine_dir(root: Path, agent_root: Path, journal_path: Path, journal: dict[str, Any]) -> Path | None:
    run_id = journal.get("quarantine_run_id")
    if not isinstance(run_id, str) or not run_id or Path(run_id).name != run_id or run_id == "..":
        return None
    path = root / ".storage_lifecycle" / "quarantine" / run_id / agent_root.name / journal_path.parent.name
    if journal.get("quarantine_path") != path.relative_to(root).as_posix() or path.resolve() != path:
        return None
    return path


def apply_transaction_quarantine(
    data_root: Path | str,
    manifest: dict[str, Any],
    *,
    expected_manifest_sha256: str,
    now: datetime | None = None,
    grace: timedelta = DEFAULT_QUARANTINE_GRACE,
) -> dict[str, Any]:
    root = Path(data_root).resolve()
    manifest_hash = _validate_manifest(manifest, expected_manifest_sha256, mode="transaction_gc_dry_run")
    current = _now(now)
    run_id = str(manifest["run_id"])
    processed: list[dict[str, Any]] = []
    skipped: list[dict[str, Any]] = []
    for candidate in manifest.get("candidates") or []:
        agent_root = root / str(candidate["agent_id"])
        journal_path = (root / str(candidate["journal_path"])).resolve()
        handle = asset_tx._lock(agent_root)
        try:
            if not journal_path.is_file() or _sha256_file(journal_path) != candidate.get("journal_sha256"):
                skipped.append({**candidate, "reason": "candidate_changed"})
                continue
            journal = _read_journal(journal_path)
            if _gc_eligibility(journal, now=current) is not None:
                skipped.append({**candidate, "reason": "candidate_changed"})
                continue
            transaction_dir = journal_path.parent
            payload_paths = _payload_paths(transaction_dir)
            quarantine_dir = root / ".storage_lifecycle" / "quarantine" / run_id / agent_root.name / transaction_dir.name
            if quarantine_dir.resolve() != quarantine_dir:
                skipped.append({**candidate, "reason": "quarantine_path_mismatch"})
                continue
            # A crash can leave either or both reviewed names at the destination
            # before the journal update. Resume only this exact manifest's moves.
            archived = _payload_paths(quarantine_dir)
            present = {path.name for path in (*payload_paths, *archived)}
            if not present or {str((transaction_dir / name).relative_to(root)) for name in present} != set(candidate["payload_paths"]):
                skipped.append({**candidate, "reason": "payload_missing"})
                continue
            if any(os.path.lexists(quarantine_dir / source.name) for source in payload_paths):
                skipped.append({**candidate, "reason": "quarantine_destination_exists"})
                continue
            quarantine_dir.mkdir(parents=True, exist_ok=True)
            for source in payload_paths:
                os.replace(source, quarantine_dir / source.name)
            journal.update(
                {
                    "payload_state": "quarantined",
                    "quarantine_run_id": run_id,
                    "quarantine_path": _relative(root, quarantine_dir),
                    "quarantined_at": current.isoformat(),
                    "quarantine_delete_after": (current + max(grace, timedelta(0))).isoformat(),
                    "gc_manifest_sha256": manifest_hash,
                    "updated_at": current.isoformat(),
                }
            )
            asset_tx._atomic_write_json(journal_path, journal)
            processed.append(candidate)
        finally:
            asset_tx._unlock(handle)
    report = {
        "schema_version": RECEIPT_SCHEMA,
        "mode": "transaction_quarantine",
        "run_id": run_id,
        "manifest_sha256": manifest_hash,
        "processed_count": len(processed),
        "processed_bytes": sum(int(item["candidate_bytes"]) for item in processed),
        "skipped": skipped,
        "finished_at": current.isoformat(),
    }
    report["receipt_path"] = _relative(root, _write_receipt(root, run_id, "quarantine", report))
    return report


def restore_transaction_quarantine(data_root: Path | str, *, run_id: str) -> dict[str, Any]:
    root = Path(data_root).resolve()
    processed: list[dict[str, Any]] = []
    skipped: list[dict[str, Any]] = []
    for agent_root, journal_path in _journal_paths(root):
        try:
            journal = _read_journal(journal_path)
        except StorageLifecycleError:
            continue
        if str(journal.get("payload_state") or "") != "quarantined" or journal.get("quarantine_run_id") != run_id:
            continue
        handle = asset_tx._lock(agent_root)
        try:
            journal = _read_journal(journal_path)
            if journal.get("payload_state") != "quarantined" or journal.get("quarantine_run_id") != run_id:
                continue
            quarantine_dir = _transaction_quarantine_dir(root, agent_root, journal_path, journal)
            if quarantine_dir is None:
                skipped.append({"agent_id": agent_root.name, "transaction_id": journal_path.parent.name, "reason": "quarantine_path_mismatch"})
                continue
            if not quarantine_dir.is_dir():
                skipped.append({"agent_id": agent_root.name, "transaction_id": journal_path.parent.name, "reason": "quarantine_missing"})
                continue
            conflict = any((journal_path.parent / name).exists() for name in ("stage", "backups") if (quarantine_dir / name).exists())
            if conflict:
                skipped.append({"agent_id": agent_root.name, "transaction_id": journal_path.parent.name, "reason": "restore_destination_exists"})
                continue
            for source in sorted(item for item in quarantine_dir.iterdir() if item.name in {"stage", "backups"}):
                os.replace(source, journal_path.parent / source.name)
            journal.update(
                {
                    "payload_state": "hot",
                    "restored_at": _now().isoformat(),
                    "updated_at": _now().isoformat(),
                }
            )
            for key in ("quarantine_run_id", "quarantine_path", "quarantined_at", "quarantine_delete_after"):
                journal.pop(key, None)
            asset_tx._atomic_write_json(journal_path, journal)
            _remove_empty_parents(quarantine_dir, stop=root / ".storage_lifecycle" / "quarantine")
            processed.append({"agent_id": agent_root.name, "transaction_id": journal_path.parent.name})
        finally:
            asset_tx._unlock(handle)
    report = {
        "schema_version": RECEIPT_SCHEMA,
        "mode": "transaction_restore",
        "run_id": run_id,
        "processed_count": len(processed),
        "skipped": skipped,
        "finished_at": _now().isoformat(),
    }
    report["receipt_path"] = _relative(root, _write_receipt(root, run_id, "restore", report))
    return report


def build_transaction_sweep_manifest(
    data_root: Path | str,
    *,
    now: datetime | None = None,
) -> dict[str, Any]:
    root = Path(data_root).resolve()
    current = _now(now)
    candidates: list[dict[str, Any]] = []
    holds: list[dict[str, Any]] = []
    for agent_root, journal_path in _journal_paths(root):
        try:
            journal = _read_journal(journal_path)
        except StorageLifecycleError:
            continue
        if str(journal.get("payload_state") or "") != "quarantined":
            continue
        reason = _gc_eligibility(journal, now=current, payload_state="quarantined")
        if reason:
            holds.append(_hold(agent_id=agent_root.name, journal_path=journal_path, data_root=root, reason=reason))
            continue
        delete_after = _parse_timestamp(journal.get("quarantine_delete_after"))
        if delete_after is None or delete_after > current:
            continue
        quarantine_dir = _transaction_quarantine_dir(root, agent_root, journal_path, journal)
        if quarantine_dir is None:
            holds.append(_hold(agent_id=agent_root.name, journal_path=journal_path, data_root=root, reason="quarantine_path_mismatch"))
            continue
        if not quarantine_dir.is_dir():
            holds.append(_hold(agent_id=agent_root.name, journal_path=journal_path, data_root=root, reason="quarantine_missing"))
            continue
        candidates.append(
            {
                "agent_id": agent_root.name,
                "tenant_id": str(journal.get("tenant_id") or ""),
                "transaction_id": str(journal.get("transaction_id") or journal_path.parent.name),
                "journal_path": _relative(root, journal_path),
                "journal_sha256": _sha256_file(journal_path),
                "quarantine_path": _relative(root, quarantine_dir),
                "candidate_bytes": _payload_bytes(quarantine_dir),
                "reason": "quarantine_grace_elapsed",
            }
        )
    candidates.sort(key=lambda item: (item["agent_id"], item["transaction_id"]))
    holds.sort(key=lambda item: (item["agent_id"], item["transaction_id"]))
    return _seal_manifest(
        {
            "schema_version": MANIFEST_SCHEMA,
            "mode": "transaction_sweep_dry_run",
            "policy_version": "transaction-payload-gc-v1",
            "run_id": f"sweep-{uuid.uuid4().hex}",
            "generated_at": current.isoformat(),
            "candidate_count": len(candidates),
            "candidate_bytes": sum(int(item["candidate_bytes"]) for item in candidates),
            "candidates": candidates,
            "holds": holds,
        }
    )


def apply_transaction_sweep(
    data_root: Path | str,
    manifest: dict[str, Any],
    *,
    expected_manifest_sha256: str,
    now: datetime | None = None,
) -> dict[str, Any]:
    root = Path(data_root).resolve()
    manifest_hash = _validate_manifest(manifest, expected_manifest_sha256, mode="transaction_sweep_dry_run")
    current = _now(now)
    processed: list[dict[str, Any]] = []
    skipped: list[dict[str, Any]] = []
    for candidate in manifest.get("candidates") or []:
        agent_root = root / str(candidate["agent_id"])
        journal_path = (root / str(candidate["journal_path"])).resolve()
        handle = asset_tx._lock(agent_root)
        try:
            if not journal_path.is_file() or _sha256_file(journal_path) != candidate.get("journal_sha256"):
                skipped.append({**candidate, "reason": "candidate_changed"})
                continue
            journal = _read_journal(journal_path)
            delete_after = _parse_timestamp(journal.get("quarantine_delete_after"))
            if (
                _gc_eligibility(journal, now=current, payload_state="quarantined")
                or delete_after is None
                or delete_after > current
            ):
                skipped.append({**candidate, "reason": "candidate_changed"})
                continue
            quarantine_dir = _transaction_quarantine_dir(root, agent_root, journal_path, journal)
            if quarantine_dir is None:
                skipped.append({**candidate, "reason": "quarantine_path_mismatch"})
                continue
            if not quarantine_dir.is_dir():
                skipped.append({**candidate, "reason": "quarantine_missing"})
                continue
            for payload in _payload_paths(quarantine_dir):
                if payload.is_dir() and not payload.is_symlink():
                    shutil.rmtree(payload)
                else:
                    payload.unlink()
            journal.update(
                {
                    "payload_state": "deleted",
                    "payload_deleted_at": current.isoformat(),
                    "payload_deleted_bytes": int(candidate.get("candidate_bytes") or 0),
                    "sweep_manifest_sha256": manifest_hash,
                    "updated_at": current.isoformat(),
                }
            )
            asset_tx._atomic_write_json(journal_path, journal)
            _remove_empty_parents(quarantine_dir, stop=root / ".storage_lifecycle" / "quarantine")
            processed.append(candidate)
        finally:
            asset_tx._unlock(handle)
    report = {
        "schema_version": RECEIPT_SCHEMA,
        "mode": "transaction_sweep",
        "run_id": str(manifest["run_id"]),
        "manifest_sha256": manifest_hash,
        "processed_count": len(processed),
        "processed_bytes": sum(int(item["candidate_bytes"]) for item in processed),
        "skipped": skipped,
        "finished_at": current.isoformat(),
    }
    report["receipt_path"] = _relative(root, _write_receipt(root, report["run_id"], "sweep", report))
    return report


_T2_DRAFTS = {
    "summary.candidate.md": "summary.md",
    "labels.candidate.md": "labels.md",
    "review.candidate.md": "review.md",
}


def _staging_json(path: Path) -> dict[str, Any]:
    if path.resolve() != path:
        raise ValueError("linked_job_evidence")
    value = json.loads(path.read_bytes())
    if not isinstance(value, dict):
        raise ValueError("invalid_job_evidence")
    return value


def _finished_t2_package(job: Path, cutoff: datetime) -> tuple[Path, dict[str, Any]]:
    agent = job.parents[3]
    gate = _staging_json(job / "platform_gate_report.json")
    if gate.get("schema_version") != "t2.platform-gate-report.v1" or gate.get("status") != "committed":
        raise ValueError("job_not_committed")
    stamps = [_parse_timestamp(gate.get("created_at"))]
    # Direct package builds only have a gate report. Queued jobs also have a
    # durable status which may now belong to a retry of the same job.
    job_manifest = job / "job_manifest.json"
    queued = None
    if os.path.lexists(job_manifest):
        queued = _staging_json(job_manifest)
        if (
            queued.get("schema_version") != "t2.segment-package-job.v1"
            or queued.get("status") != "committed"
            or queued.get("job_id") != job.name
            or queued.get("agent_id") != agent.name
            or queued.get("package_dir") != gate.get("package_dir")
        ):
            raise ValueError("job_not_committed")
        stamps.append(_parse_timestamp(queued.get("updated_at")))
    if any(stamp is None or stamp >= cutoff for stamp in stamps):
        raise ValueError("job_age_unproven_or_recent")

    relative = Path(str(gate.get("package_dir") or ""))
    if (
        relative.parts[:-3] not in {("memory", "t2", "sessions"), ("memory", "sessions")}
        or relative.parts[-2] != "segments"
    ):
        raise ValueError("package_path_mismatch")
    package = agent / relative
    manifest = _staging_json(package / "manifest.json")
    if (
        manifest.get("schema_version") != "t2.segment-package.manifest.v1"
        or manifest.get("agent_id") != agent.name
        or manifest.get("job_id") != job.name
        or manifest.get("session_id") != relative.parts[-3]
        or manifest.get("t0_segment_id") != package.name
        or not manifest.get("package_id")
        or not isinstance(manifest.get("files"), dict)
        or (
            queued is not None
            and any(queued.get(key) != manifest.get(key) for key in ("package_id", "session_id", "t0_segment_id"))
        )
    ):
        raise ValueError("package_identity_mismatch")
    return package, manifest


def _duplicate_draft(path: Path, published: Path, expected: str) -> bool:
    return bool(
        expected
        and path.resolve() == path
        and published.resolve() == published
        and path.is_file()
        and published.is_file()
        and path.stat().st_size == published.stat().st_size
        and _sha256_file(path) == expected
        and _sha256_file(published) == expected
    )


def _copy_manifest(root, *, family, action, candidates, holds, cutoff=None, quarantine_run_id=None):
    counts = {}
    if family == "t0_projection":
        for reason in ("active", "different", "legacy", "unproven"):
            group = [item for item in holds if item["kept_because"] == reason]
            counts[f"kept_{reason}_count"] = len(group)
            counts[f"kept_{reason}_bytes"] = sum(item["candidate_bytes"] for item in group)
    return _seal_manifest(
        {
            "schema_version": MANIFEST_SCHEMA,
            "mode": f"{family}_{action}",
            "data_root": str(root),
            "run_id": f"{family}-{uuid.uuid4().hex}",
            "generated_at": _now().isoformat(),
            **({"cutoff": cutoff.isoformat()} if cutoff else {}),
            "quarantine_run_id": quarantine_run_id,
            "candidates": candidates,
            "candidate_count": len(candidates),
            "candidate_bytes": sum(item["candidate_bytes"] for item in candidates),
            "holds": holds,
            **counts,
        }
    )


def build_staging_manifest(data_root: Path | str, *, older_than_days: int) -> dict[str, Any]:
    """Mark byte-identical drafts of finished packages. Manifests and historical inputs stay in place."""
    if older_than_days < 0:
        raise ValueError("older_than_days must be nonnegative")
    root = Path(data_root).resolve()
    cutoff = _now() - timedelta(days=older_than_days)
    candidates, holds = [], []
    for agent in _agent_roots(root):
        jobs = agent / "memory/.staging/t2_jobs"
        if jobs.resolve() != jobs or not jobs.is_dir():
            continue
        for job in sorted(jobs.iterdir()):
            identity = {"agent_id": agent.name, "job_id": job.name}
            try:
                package, manifest = _finished_t2_package(job, cutoff)
                for filename, published_name in _T2_DRAFTS.items():
                    draft = job / filename
                    if not os.path.lexists(draft):
                        continue
                    entry = {**identity, "filename": filename, "package_id": manifest["package_id"]}
                    info = manifest["files"].get(published_name)
                    digest = info.get("sha256") if isinstance(info, dict) else None
                    if not _duplicate_draft(draft, package / published_name, digest):
                        holds.append({**entry, "reason": "distinct_or_missing_copy"})
                        continue
                    candidates.append({**entry, "sha256": digest, "candidate_bytes": draft.stat().st_size})
            except (OSError, ValueError, RuntimeError) as exc:
                holds.append({**identity, "reason": str(exc)})
    return _copy_manifest(root, family="staging", action="quarantine", cutoff=cutoff, candidates=candidates, holds=holds)


def _staging_paths(root, item, run_id):
    agent_id, job_id, filename = item["agent_id"], item["job_id"], item["filename"]
    uuid.UUID(agent_id)
    if not job_id or Path(job_id).name != job_id or job_id == ".." or filename not in _T2_DRAFTS:
        raise StorageLifecycleError("invalid staging candidate")
    agent = root / agent_id
    draft = agent / "memory/.staging/t2_jobs" / job_id / filename
    archived = root / ".storage_lifecycle/quarantine" / run_id / agent_id / job_id / filename
    if draft.resolve() != draft or archived.resolve() != archived:
        raise ValueError("linked_candidate")
    return agent, draft, archived


def _copy_binding(root, manifest, digest, family, action):
    if family not in {"staging", "t0_projection"}:
        raise StorageLifecycleError("unsupported copy operation")
    _validate_manifest(manifest, digest, mode=f"{family}_{action}")
    run_id = manifest["quarantine_run_id"] if action == "sweep" else manifest["run_id"]
    prefix = f"{family}-"
    for value in (run_id, manifest["run_id"]):
        if not isinstance(value, str) or not value.startswith(prefix) or uuid.UUID(value[len(prefix):]).hex != value[len(prefix):]:
            raise StorageLifecycleError(f"invalid {family} run id")
    cutoff = _parse_timestamp(manifest.get("cutoff"))
    if manifest.get("data_root") != str(root) or (family == "staging" and cutoff is None):
        raise StorageLifecycleError(f"{family} manifest data root or cutoff mismatch")
    return run_id, cutoff


def _check_staging_copy(item, draft, source, cutoff):
    package, manifest = _finished_t2_package(draft.parent, cutoff)
    published_name = _T2_DRAFTS[draft.name]
    info = manifest["files"].get(published_name)
    if (
        manifest["package_id"] != item["package_id"]
        or not isinstance(info, dict)
        or info.get("sha256") != item["sha256"]
        or not _duplicate_draft(source, package / published_name, item["sha256"])
    ):
        raise ValueError("distinct_or_missing_copy")


class _ProjectionHold(ValueError):
    def __init__(self, kept_because: str, reason: str):
        super().__init__(reason)
        self.kept_because = kept_because


def _projection_index(session: Path):
    path = session / ledger.INDEX_FILENAME
    if path.resolve() != path or (path.is_file() and path.stat().st_nlink != 1):
        raise ValueError("linked_session_index")
    index = ledger._read_index(session)
    if not index or index.get("session_id") != session.name or index.get("agent_id") != session.parents[3].name:
        raise ValueError("missing_or_mismatched_session_index")
    rows = index.get("segments")
    if not isinstance(rows, list):
        raise ValueError("invalid_segment_index")
    segments = {row["segment_id"]: row for row in rows if isinstance(row, dict) and isinstance(row.get("segment_id"), str)}
    if len(segments) != len(rows):
        raise ValueError("invalid_segment_index")
    return index, segments


def _projection_digest(path: Path, physical_copy: Path, index, segments) -> str:
    segment_id = path.parent.name
    segment = segments.get(segment_id)
    if not segment:
        raise _ProjectionHold("unproven", "segment_not_indexed")
    events = path.with_name(ledger.EVENTS_FILENAME)
    if not segment.get("events_path") and (index.get("truth_surface", ledger.SOURCE_FILENAME) == ledger.SOURCE_FILENAME
                                           or not events.exists()):
        raise _ProjectionHold("legacy", "markdown_primary")
    if (segment.get("state") == "open" or index.get("active_segment_id") == segment_id
        or segment.get("origin") == "legacy_t0_log" or segment.get("seal_reason") == "legacy_import"
        or segment_id.startswith("legacy-")):
        # Imports of identical content from different paths append to the same "sealed" segment.
        # import_legacy_t0_file finds that segment by its legacy-<digest> id alone, whatever the entry says.
        raise _ProjectionHold("active", "segment_still_appendable")
    session = path.parents[2]
    if (segment.get("state") != "sealed" or segment.get("path") != path.relative_to(session).as_posix()
        or segment.get("events_path") != events.relative_to(session).as_posix()
        or events.resolve() != events or not events.is_file() or events.stat().st_nlink != 1
        or not physical_copy.is_file() or physical_copy.stat().st_nlink != 1):
        raise _ProjectionHold("unproven", "sealed_segment_or_primary_unavailable")
    try:
        rendered = ledger._render_segment_markdown(path, segment, check_blocks=True)
    except ledger.T0LedgerIntegrityError as exc:
        raise _ProjectionHold("different", exc.code) from exc
    digest = hashlib.sha256(rendered).hexdigest()
    # Proof must read the physical copy, including when it is already in quarantine.
    if _sha256_file(physical_copy) != digest:
        raise _ProjectionHold("different", "projection_sha256_differs")
    return digest


def build_t0_projection_manifest(data_root: Path | str) -> dict[str, Any]:
    """Inventory only physically present projections. The writer's seal is the inactivity signal."""
    root = Path(data_root).resolve()
    candidates, holds = [], []
    for agent in _agent_roots(root):
        sessions = agent / "memory/t0/sessions"
        if sessions.resolve() != sessions or not sessions.is_dir():
            continue
        for session in sorted(sessions.iterdir()):
            directory = session / "segments"
            if directory.resolve() != directory or not directory.is_dir():
                continue
            try:
                index, segments = _projection_index(session)
                index_error = None
            except (OSError, RuntimeError, ValueError) as exc:
                index_error = str(exc)
            for segment_dir in sorted(directory.iterdir()):
                if segment_dir.is_symlink() or not segment_dir.is_dir():
                    continue
                path = segment_dir / ledger.SOURCE_FILENAME
                try:
                    candidate_bytes = path.lstat().st_size
                except FileNotFoundError:
                    continue
                item = {"agent_id": agent.name, "session_id": session.name, "segment_id": segment_dir.name,
                        "candidate_bytes": candidate_bytes}
                try:
                    if index_error:
                        raise ValueError(index_error)
                    if path.is_symlink() or not path.is_file():
                        raise ValueError("not_a_regular_projection")
                    digest = _projection_digest(path, path, index, segments)
                    candidates.append({**item, "sha256": digest})
                except (OSError, RuntimeError, ValueError) as exc:
                    holds.append({**item, "kept_because": getattr(exc, "kept_because", "unproven"), "reason": str(exc)})
    return _copy_manifest(root, family="t0_projection", action="quarantine", candidates=candidates, holds=holds)


def _copy_paths(root, item, run_id, family):
    if family == "staging":
        return _staging_paths(root, item, run_id)
    agent_id, session_id, segment_id = item["agent_id"], item["session_id"], item["segment_id"]
    uuid.UUID(agent_id)
    if any(not name or Path(name).name != name or name == ".." for name in (session_id, segment_id)):
        raise StorageLifecycleError("invalid projection candidate")
    agent = root / agent_id
    path = agent / "memory/t0/sessions" / session_id / "segments" / segment_id / ledger.SOURCE_FILENAME
    archived = root / ".storage_lifecycle/quarantine" / run_id / agent_id / session_id / segment_id / path.name
    if path.resolve() != path or archived.resolve() != archived:
        raise ValueError("linked_candidate")
    return agent, path, archived


def _check_copy(family, item, path, physical_copy, cutoff):
    if family == "staging":
        _check_staging_copy(item, path, physical_copy, cutoff)
    else:
        index, segments = _projection_index(path.parents[2])
        if _projection_digest(path, physical_copy, index, segments) != item["sha256"]:
            raise ValueError("reviewed_projection_changed")


def _require_quarantine_grace(root, run_id, family, now):
    # Copies have no journal to date the move, so the quarantine apply's receipt does. A re-apply of the
    # same manifest rewrites it later, which only lengthens the wait. A missing receipt refuses the sweep.
    receipt = root / ".storage_lifecycle" / "runs" / f"{run_id}.{family}-quarantine.json"
    try:
        quarantined = _parse_timestamp(json.loads(receipt.read_bytes()).get("finished_at"))
    except (OSError, ValueError, AttributeError):
        quarantined = None
    if quarantined is None:
        raise ValueError("quarantine_time_unknown")
    if now < quarantined + DEFAULT_QUARANTINE_GRACE:
        raise ValueError("quarantine_grace_not_elapsed")


def build_copy_sweep_manifest(data_root, manifest, *, expected_manifest_sha256, family):
    root = Path(data_root).resolve()
    run_id, cutoff = _copy_binding(root, manifest, expected_manifest_sha256, family, "quarantine")
    candidates, holds = [], []
    current = _now()
    for item in manifest["candidates"]:
        try:
            _, path, archived = _copy_paths(root, item, run_id, family)
            if not archived.exists():
                continue
            _require_quarantine_grace(root, run_id, family, current)
            _check_copy(family, item, path, archived, cutoff)
            candidates.append(item)
        except (ValueError, OSError, RuntimeError) as exc:
            hold = {**item, "reason": str(exc)}
            if family == "t0_projection":
                hold["kept_because"] = getattr(exc, "kept_because", "unproven")
            holds.append(hold)
    return _copy_manifest(
        root, family=family, action="sweep", cutoff=cutoff, candidates=candidates, holds=holds, quarantine_run_id=run_id
    )


def _restore_draft(archived: Path, draft: Path) -> None:
    # A writer may have recreated the draft. Only finish an interrupted link
    # when both names already identify the very same file.
    try:
        os.link(archived, draft)
    except FileExistsError:
        if draft.is_symlink() or not archived.samefile(draft):
            raise
    archived.unlink()


def apply_copy_cleanup(data_root, manifest, *, expected_manifest_sha256, family, action):
    root = Path(data_root).resolve()
    if action not in {"quarantine", "restore", "sweep"}:
        raise StorageLifecycleError("unsupported copy operation")
    run_id, cutoff = _copy_binding(root, manifest, expected_manifest_sha256, family, "sweep" if action == "sweep" else "quarantine")
    processed, skipped = [], []
    current = _now()
    for item in manifest["candidates"]:
        try:
            agent, draft, archived = _copy_paths(root, item, run_id, family)
            if not agent.is_dir():
                raise ValueError("agent_missing")
            handle = asset_tx._lock(agent)
            try:
                if action == "restore":
                    if not archived.is_file() or _sha256_file(archived) != item["sha256"]:
                        raise ValueError("quarantine_missing_or_changed")
                    _restore_draft(archived, draft)
                elif action == "quarantine":
                    _check_copy(family, item, draft, draft, cutoff)
                    if os.path.lexists(archived):
                        raise ValueError("quarantine_destination_exists")
                    archived.parent.mkdir(parents=True, exist_ok=True)
                    os.replace(draft, archived)
                    try:
                        if family == "staging" and _sha256_file(archived) != item["sha256"]:
                            raise ValueError("draft_changed_during_quarantine")
                        # The job and package can change while the file moves: repeat the full check.
                        _check_copy(family, item, draft, archived, cutoff)
                    except (ValueError, RuntimeError, OSError):
                        _restore_draft(archived, draft)
                        raise
                else:
                    _require_quarantine_grace(root, run_id, family, current)
                    _check_copy(family, item, draft, archived, cutoff)
                    archived.unlink()
                if action != "quarantine":
                    _remove_empty_parents(archived.parent, stop=root / ".storage_lifecycle/quarantine")
                processed.append(item)
            finally:
                asset_tx._unlock(handle)
        except (OSError, RuntimeError, ValueError) as exc:
            skipped.append({**item, "reason": str(exc)})
    report = {
        "schema_version": RECEIPT_SCHEMA,
        "mode": f"{family}_{action}",
        "run_id": manifest["run_id"],
        "manifest_sha256": expected_manifest_sha256,
        "processed_count": len(processed),
        "processed_bytes": sum(item["candidate_bytes"] for item in processed),
        "skipped": skipped,
        "finished_at": _now().isoformat(),
    }
    report["receipt_path"] = _relative(root, _write_receipt(root, report["run_id"], f"{family}-{action}", report))
    return report


def build_staging_sweep_manifest(data_root, manifest, *, expected_manifest_sha256):
    return build_copy_sweep_manifest(data_root, manifest, expected_manifest_sha256=expected_manifest_sha256, family="staging")


def apply_staging_cleanup(data_root, manifest, *, expected_manifest_sha256, action):
    return apply_copy_cleanup(data_root, manifest, expected_manifest_sha256=expected_manifest_sha256, family="staging", action=action)
