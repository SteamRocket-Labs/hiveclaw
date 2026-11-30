import json
import os
from datetime import UTC, datetime
from uuid import uuid4

import pytest

from app.memory.t0 import ledger
from app.scripts import storage_lifecycle as cli
from app.services.storage_lifecycle import StorageManifestMismatchError
from tests.scripts.test_storage_staging import _after_grace, _reviewed, _run


def _segment(root, agent, *, sealed=True):
    session = uuid4()
    args = {"agent_id": agent, "session_id": session, "data_root": root}
    event = ledger.append_t0_session_event(**args, role="user", event_type="user_message", content="留存 & 复查",
        created_at=datetime(2020, 1, 1, tzinfo=UTC))
    if sealed:
        ledger.seal_t0_session_segment(**args, reason="complete")
    return event


def _snapshot(root):
    return {p: (p.read_bytes() if p.is_file() else None) for p in root.rglob("*")}


@pytest.mark.asyncio
async def test_projection_dry_run_counts_and_restore_exact_bytes(tmp_path):
    root, agent = tmp_path / "agents", uuid4()
    candidate = _segment(root, agent)
    active = _segment(root, agent, sealed=False)
    different = _segment(root, agent)
    different.path.write_bytes(different.path.read_bytes().replace(b"\n", b"\r\n"))
    legacy = _segment(root, agent)
    legacy.jsonl_path.unlink()
    index_path = legacy.path.parents[2] / "index.json"
    index = json.loads(index_path.read_bytes())
    index["segments"][0].pop("events_path")
    index["truth_surface"] = "source.md"
    index_path.write_text(json.dumps(index))

    before = _snapshot(root)
    mark = await _run(root, "t0-projection", "--dry-run")
    assert _snapshot(root) == before
    summary = json.loads(cli._render(mark, full_json=False))
    for prefix, written in (("candidate", candidate), ("kept_active", active), ("kept_different", different)):
        assert summary[f"{prefix}_count"] == 1
        assert summary[f"{prefix}_bytes"] == len(before[written.path])
    assert [row["segment_id"] for row in mark["candidates"]] == [candidate.segment_id]
    args = _reviewed(tmp_path, mark)
    with pytest.raises(SystemExit, match="confirm"):
        await _run(root, "t0-projection", "--apply", *args)
    with pytest.raises(StorageManifestMismatchError):
        await _run(root, "t0-projection", "--apply", *args, "--manifest-sha256", "wrong", "--confirm")
    receipt = await _run(root, "t0-projection", "--apply", *args, "--confirm")
    assert receipt["processed_count"] == 1 and not receipt["skipped"]
    assert not candidate.path.exists()
    assert ledger.read_t0_segment_markdown(candidate.path) == before[candidate.path]
    assert all(p.read_bytes() == data for p, data in before.items() if data is not None and p != candidate.path)
    restored = await _run(root, "t0-projection-restore", "--apply", *args, "--confirm")
    assert restored["processed_count"] == 1 and candidate.path.read_bytes() == before[candidate.path]


@pytest.mark.asyncio
async def test_projection_apply_and_sweep_require_current_proof(tmp_path, monkeypatch):
    root, agent = tmp_path / "agents", uuid4()
    good, changed, reopened, damaged = [_segment(root, agent) for _ in range(4)]
    mark = await _run(root, "t0-projection", "--dry-run")
    assert mark["candidate_count"] == 4
    args = _reviewed(tmp_path, mark)
    changed.path.write_bytes(b"independently edited")
    index_path = reopened.path.parents[2] / "index.json"
    index = json.loads(index_path.read_bytes())
    index["active_segment_id"] = reopened.segment_id
    index_path.write_text(json.dumps(index))
    original = damaged.path.read_bytes()
    applied = await _run(root, "t0-projection", "--apply", *args, "--confirm")
    assert applied["processed_count"] == 2 and len(applied["skipped"]) == 2
    assert changed.path.read_bytes() == b"independently edited" and reopened.path.is_file()
    archived = next((root / ".storage_lifecycle/quarantine").rglob(damaged.segment_id)) / "source.md"
    assert archived.read_bytes() == original
    # v3 fix: a sweep now refuses projections quarantined less than the grace ago, so this sweep runs
    # after it. Every assertion below is unchanged; the grace itself has its own test.
    with _after_grace(monkeypatch):
        sweep = await _run(root, "t0-projection-sweep", "--dry-run", *args)
        assert sweep["candidate_count"] == 2 and not good.path.exists()
        damaged.jsonl_path.unlink()
        swept = await _run(root, "t0-projection-sweep", "--apply", *_reviewed(tmp_path, sweep), "--confirm")
    assert swept["processed_count"] == 1 and len(swept["skipped"]) == 1
    assert archived.read_bytes() == original
    assert not list((root / ".storage_lifecycle/quarantine").rglob(good.segment_id))
    damaged.path.write_bytes(b"new local copy")
    assert (await _run(root, "t0-projection-restore", "--apply", *args, "--confirm"))["processed_count"] == 0
    assert damaged.path.read_bytes() == b"new local copy"
    damaged.path.unlink()
    restored = await _run(root, "t0-projection-restore", "--apply", *args, "--confirm")
    assert restored["processed_count"] == 1 and damaged.path.read_bytes() == original


@pytest.mark.asyncio
async def test_sealed_import_can_still_append_and_keeps_its_projection(tmp_path):
    root = tmp_path / "agents"
    args = {"agent_id": uuid4(), "session_id": uuid4(), "data_root": root}
    sources = [tmp_path / name for name in ("first.log", "second.log")]
    for source in sources:
        source.write_text("same legacy log")
    first = ledger.import_legacy_t0_file(**args, legacy_path=sources[0])
    before = first.path.read_bytes()
    mark = await _run(root, "t0-projection", "--dry-run")
    assert mark["candidate_count"] == 0 and mark["kept_active_count"] == 1
    second = ledger.import_legacy_t0_file(**args, legacy_path=sources[1])
    assert second.path == first.path and second.imported
    assert second.path.read_bytes().startswith(before) and second.path.stat().st_size > len(before)


@pytest.mark.asyncio
@pytest.mark.parametrize("change", ["bad_record", "shared_events", "lost_index"])
async def test_unreproducible_or_unproven_files_survive_a_reviewed_apply(tmp_path, change):
    root = tmp_path / "agents"
    event = _segment(root, uuid4())
    mark = await _run(root, "t0-projection", "--dry-run")
    assert mark["candidate_count"] == 1
    if change == "bad_record":
        event.jsonl_path.write_bytes(b"broken record\n")
    elif change == "shared_events":
        os.link(event.jsonl_path, tmp_path / "other-file")
    else:
        (event.path.parents[2] / "index.json").unlink()
    before = _snapshot(root)
    preview = await _run(root, "t0-projection", "--dry-run")
    group = "different" if change == "bad_record" else "unproven"
    assert preview["candidate_count"] == 0 and preview[f"kept_{group}_bytes"] == len(before[event.path])
    assert _snapshot(root) == before
    report = await _run(root, "t0-projection", "--apply", *_reviewed(tmp_path, mark), "--confirm")
    assert report["processed_count"] == 0 and len(report["skipped"]) == 1
    assert event.path.read_bytes() == before[event.path]


@pytest.mark.asyncio
async def test_projection_sweep_waits_for_the_quarantine_grace(tmp_path, monkeypatch):
    root = tmp_path / "agents"
    segment = _segment(root, uuid4())
    original = segment.path.read_bytes()
    mark = await _run(root, "t0-projection", "--dry-run")
    args = _reviewed(tmp_path, mark)
    assert (await _run(root, "t0-projection", "--apply", *args, "--confirm"))["processed_count"] == 1
    archived = next((root / ".storage_lifecycle/quarantine").rglob(segment.segment_id)) / "source.md"
    early = await _run(root, "t0-projection-sweep", "--dry-run", *args)
    assert early["candidate_count"] == 0
    assert {hold["reason"] for hold in early["holds"]} == {"quarantine_grace_not_elapsed"}
    with _after_grace(monkeypatch):
        due = await _run(root, "t0-projection-sweep", "--dry-run", *args)
    assert due["candidate_count"] == 1
    # A manifest reviewed after the grace is still refused when applied before it.
    refused = await _run(root, "t0-projection-sweep", "--apply", *_reviewed(tmp_path, due), "--confirm")
    assert refused["processed_count"] == 0
    assert {item["reason"] for item in refused["skipped"]} == {"quarantine_grace_not_elapsed"}
    assert archived.read_bytes() == original
    with _after_grace(monkeypatch):
        swept = await _run(root, "t0-projection-sweep", "--apply", *_reviewed(tmp_path, due), "--confirm")
    assert swept["processed_count"] == 1 and not archived.exists()


@pytest.mark.asyncio
async def test_legacy_import_segment_is_kept_whatever_its_index_entry_says(tmp_path):
    root = tmp_path / "agents"
    log = tmp_path / "old.log"
    log.write_text("same legacy log")
    first = ledger.import_legacy_t0_file(agent_id=uuid4(), session_id=uuid4(), data_root=root, legacy_path=log)
    assert first.segment_id.startswith("legacy-")
    # import_legacy_t0_file reuses this segment by its id alone, so an index entry that lost the
    # import markers is still appendable.
    index_path = first.path.parents[2] / "index.json"
    index = json.loads(index_path.read_bytes())
    index["segments"][0].pop("origin")
    index["segments"][0]["seal_reason"] = "complete"
    index_path.write_text(json.dumps(index))
    mark = await _run(root, "t0-projection", "--dry-run")
    assert mark["candidate_count"] == 0 and mark["kept_active_count"] == 1
