import json
import shutil
from contextlib import contextmanager
from datetime import UTC, datetime, timedelta
from uuid import uuid4

import pytest

from app.scripts import storage_lifecycle as cli
from app.services import storage_lifecycle as lifecycle
from app.services.storage_lifecycle import StorageManifestMismatchError


def _put_json(path, value):
    path.write_text(json.dumps(value), encoding="utf-8")


@pytest.fixture
async def committed_job(tmp_path, monkeypatch):
    from app.memory.t0.ledger import append_t0_session_event
    from app.memory.t2 import segment_package as t2
    from tests.memory.test_t2_segment_package_builder import _approved_review_xml, _labels_xml, _summary_xml

    root = tmp_path / "agents"
    agent_id, tenant_id, session_id = uuid4(), uuid4(), uuid4()
    event = append_t0_session_event(
        data_root=root,
        agent_id=agent_id,
        tenant_id=tenant_id,
        session_id=session_id,
        role="user",
        event_type="user_message",
        content="Keep the original evidence.",
    )

    async def build(**kwargs):
        bundle = t2._build_source_bundle(
            root=root,
            agent_id=agent_id,
            session_id=session_id,
            tenant_id=tenant_id,
            t0_segment_id=event.segment_id,
            package_id=kwargs["package_id"],
        )
        return await t2.build_t2_segment_package(
            **kwargs,
            _source_bundle=bundle,
            summary_agent=_summary_xml,
            learning_brain=lambda source, summary: _labels_xml(source),
            memory_gate=lambda source, summary, labels: _approved_review_xml(
                package_id=source["package_id"], ref=source["source_refs"][0]["uri"]
            ),
        )

    monkeypatch.setattr(t2, "build_t2_segment_package_with_llm", build)
    monkeypatch.setattr(t2, "_now", lambda: (datetime.now(UTC) - timedelta(days=90)).isoformat())
    result = await t2.run_t2_segment_package_job(
        data_root=root, agent_id=agent_id, tenant_id=tenant_id, session_id=session_id, t0_segment_id=event.segment_id
    )
    assert result.status == "committed"
    return root, result.staging_dir, result.package_dir


async def _run(root, *argv):
    return await cli._run(cli.build_parser().parse_args(["--data-root", str(root), *argv]))


def _reviewed(tmp_path, manifest):
    path = tmp_path / (manifest["run_id"] + ".json")
    _put_json(path, manifest)
    return ["--manifest", str(path), "--manifest-sha256", manifest["manifest_sha256"]]


@contextmanager
def _after_grace(monkeypatch):
    """Run the lifecycle clock one minute past the quarantine grace (a sweep reads no other clock)."""
    real = lifecycle._now
    with monkeypatch.context() as patch:
        patch.setattr(lifecycle, "_now", lambda value=None: real(value) + lifecycle.DEFAULT_QUARANTINE_GRACE + timedelta(minutes=1))
        yield


@pytest.mark.asyncio
async def test_staging_cli_marks_only_finished_duplicates_and_restores_them(tmp_path, committed_job):
    root, job, package = committed_job
    (job / "operator-note.md").write_text("keep this unique note")
    (job / "summary.candidate.md").write_text("keep this earlier draft")
    for name in ("held", "running", "not_applicable", "queued", "failed", "recent", "unknown"):
        other = shutil.copytree(job, job.parent / name)
        manifest = json.loads((other / "job_manifest.json").read_bytes())
        manifest.update(job_id=name, status=name)
        if name == "recent":
            manifest.update(status="committed", updated_at=datetime.now(UTC).isoformat())
        _put_json(other / "job_manifest.json", manifest)
    shutil.copytree(job, job.parent.parent / "t3_jobs" / job.name)
    before = {p: p.read_bytes() for p in root.rglob("*") if p.is_file()}
    mark = await _run(root, "staging", "--dry-run", "--older-than-days", "30")
    wanted = [job / "labels.candidate.md", job / "review.candidate.md"]
    assert mark["candidate_count"] == 2
    assert mark["candidate_bytes"] == sum(len(before[p]) for p in wanted)
    assert {p: p.read_bytes() for p in root.rglob("*") if p.is_file()} == before
    assert not (root / ".storage_lifecycle").exists()
    args = _reviewed(tmp_path, mark)
    with pytest.raises(SystemExit, match="confirm"):
        await _run(root, "staging", "--apply", *args)
    with pytest.raises(StorageManifestMismatchError):
        await _run(root, "staging", "--apply", *args, "--manifest-sha256", "wrong", "--confirm")
    applied = await _run(root, "staging", "--apply", *args, "--confirm")
    assert applied["processed_count"] == 2 and applied["skipped"] == []
    assert all(not p.exists() for p in wanted)
    assert all(p.read_bytes() == data for p, data in before.items() if p not in wanted)
    assert not (await _run(root, "staging", "--dry-run", "--older-than-days", "30"))["candidates"]
    (package / "review.md").write_text("A later published version")
    restored = await _run(root, "staging-restore", "--apply", *args, "--confirm")
    assert restored["processed_count"] == 2
    assert all(p.read_bytes() == before[p] for p in wanted)
    assert (package / "review.md").read_text() == "A later published version"
    assert (await _run(root, "staging-restore", "--apply", *args, "--confirm"))["processed_count"] == 0


@pytest.mark.asyncio
async def test_staging_apply_and_sweep_recheck_current_copies(tmp_path, committed_job, monkeypatch):
    root, job, package = committed_job
    mark = await _run(root, "staging", "--dry-run", "--older-than-days", "30")
    assert mark["candidate_count"] == 3
    args = _reviewed(tmp_path, mark)
    (job / "summary.candidate.md").write_text("changed after mark")
    applied = await _run(root, "staging", "--apply", *args, "--confirm")
    assert applied["processed_count"] == 2 and len(applied["skipped"]) == 1
    # v3 fix: a sweep now refuses copies quarantined less than the grace ago, so this sweep runs after
    # it. Every assertion below is unchanged; the grace itself is covered by the test after this one.
    with _after_grace(monkeypatch):
        sweep = await _run(root, "staging-sweep", "--dry-run", *args)
        assert sweep["candidate_count"] == 2
        (package / "review.md").unlink()
        result = await _run(root, "staging-sweep", "--apply", *_reviewed(tmp_path, sweep), "--confirm")
    assert result["processed_count"] == 1 and len(result["skipped"]) == 1
    (job / "review.candidate.md").write_text("new work")
    assert (await _run(root, "staging-restore", "--apply", *args, "--confirm"))["processed_count"] == 0
    assert (job / "review.candidate.md").read_text() == "new work"
    (job / "review.candidate.md").unlink()
    assert (await _run(root, "staging-restore", "--apply", *args, "--confirm"))["processed_count"] == 1
    assert (job / "summary.candidate.md").read_text() == "changed after mark"
    assert (job / "job_manifest.json").exists() and (job / "source_bundle.json").exists()
    assert not (job / "labels.candidate.md").exists() and (package / "labels.md").exists()


@pytest.mark.asyncio
@pytest.mark.parametrize("change", ["recent", "running", "damaged", "mismatched_package", "linked_candidate"])
async def test_staging_holds_changed_or_unproven_jobs(tmp_path, committed_job, change):
    root, job, package = committed_job
    mark = await _run(root, "staging", "--dry-run", "--older-than-days", "30")
    args = _reviewed(tmp_path, mark)
    job_manifest = job / "job_manifest.json"
    if change in {"recent", "running"}:
        manifest = json.loads(job_manifest.read_bytes())
        manifest.update({"updated_at": datetime.now(UTC).isoformat()} if change == "recent" else {"status": "running"})
        _put_json(job_manifest, manifest)
    elif change == "damaged":
        job_manifest.write_text("{")
    elif change == "mismatched_package":
        path = package / "manifest.json"
        _put_json(path, {**json.loads(path.read_bytes()), "job_id": "other"})
    else:
        for kind in ("labels", "summary", "review"):
            path = job / f"{kind}.candidate.md"
            path.unlink()
            path.symlink_to(package / f"{kind}.md")
    assert (await _run(root, "staging", "--dry-run", "--older-than-days", "30"))["candidate_count"] == 0
    assert (await _run(root, "staging", "--apply", *args, "--confirm"))["processed_count"] == 0
    assert len(list(job.glob("*.candidate.md"))) == 3


@pytest.mark.asyncio
async def test_direct_build_gate_is_completion_evidence_for_its_own_package(committed_job):
    root, job, package = committed_job
    (job / "job_manifest.json").unlink()
    assert (await _run(root, "staging", "--dry-run", "--older-than-days", "30"))["candidate_count"] == 3
    (package / "manifest.json").unlink()
    assert (await _run(root, "staging", "--dry-run", "--older-than-days", "30"))["candidate_count"] == 0


@pytest.mark.asyncio
async def test_concurrent_replacement_keeps_the_new_draft(tmp_path, committed_job, monkeypatch):
    import os

    root, job, _ = committed_job
    mark = await _run(root, "staging", "--dry-run", "--older-than-days", "30")
    move = os.replace

    def replace(source, destination):
        if source == job / "summary.candidate.md":
            source.write_text("concurrent draft")
        move(source, destination)

    monkeypatch.setattr(os, "replace", replace)
    report = await _run(root, "staging", "--apply", *_reviewed(tmp_path, mark), "--confirm")
    assert report["processed_count"] == 2 and report["skipped"][0]["reason"] == "draft_changed_during_quarantine"
    assert (job / "summary.candidate.md").read_text() == "concurrent draft"


@pytest.mark.asyncio
async def test_staging_sweep_waits_for_the_quarantine_grace(tmp_path, committed_job, monkeypatch):
    root, job, package = committed_job
    mark = await _run(root, "staging", "--dry-run", "--older-than-days", "30")
    args = _reviewed(tmp_path, mark)
    assert (await _run(root, "staging", "--apply", *args, "--confirm"))["processed_count"] == 3
    quarantined = list((root / ".storage_lifecycle/quarantine").rglob("*.candidate.md"))
    assert len(quarantined) == 3
    early = await _run(root, "staging-sweep", "--dry-run", *args)
    assert early["candidate_count"] == 0
    assert {hold["reason"] for hold in early["holds"]} == {"quarantine_grace_not_elapsed"}
    with _after_grace(monkeypatch):
        due = await _run(root, "staging-sweep", "--dry-run", *args)
    assert due["candidate_count"] == 3
    # A manifest reviewed after the grace is still refused when applied before it.
    refused = await _run(root, "staging-sweep", "--apply", *_reviewed(tmp_path, due), "--confirm")
    assert refused["processed_count"] == 0
    assert {item["reason"] for item in refused["skipped"]} == {"quarantine_grace_not_elapsed"}
    assert all(path.is_file() for path in quarantined)
    with _after_grace(monkeypatch):
        swept = await _run(root, "staging-sweep", "--apply", *_reviewed(tmp_path, due), "--confirm")
    assert swept["processed_count"] == 3 and not any(path.exists() for path in quarantined)


@pytest.mark.asyncio
async def test_staging_quarantine_rechecks_the_whole_package_after_the_move(tmp_path, committed_job, monkeypatch):
    import os

    # v3 fix: the move used to re-check only the moved bytes. The job and package can change while the
    # draft is moving, so the same full check that runs before the move runs again afterwards.
    root, job, package = committed_job
    mark = await _run(root, "staging", "--dry-run", "--older-than-days", "30")
    draft = job / "summary.candidate.md"
    original = draft.read_bytes()
    move = os.replace

    def replace(source, destination):
        if source == draft:
            (package / "summary.md").write_text("republished while the draft moves")
        move(source, destination)

    monkeypatch.setattr(os, "replace", replace)
    report = await _run(root, "staging", "--apply", *_reviewed(tmp_path, mark), "--confirm")
    assert report["processed_count"] == 2
    assert [item["reason"] for item in report["skipped"]] == ["distinct_or_missing_copy"]
    assert draft.read_bytes() == original
    assert not list((root / ".storage_lifecycle/quarantine").rglob("summary.candidate.md"))
