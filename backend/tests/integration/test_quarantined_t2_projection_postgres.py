"""A normal authorized T2 job keeps its package and downstream evidence after T0 cleanup."""

import json

import pytest

from app.memory import t3_consolidation as t3
from app.memory.t2 import segment_package as t2
from tests.integration.test_t2_source_revocation_postgres import _model, native_workspace, read_turn  # noqa: F401
from tests.scripts.test_storage_staging import _reviewed, _run

pytestmark = pytest.mark.usefixtures("migrated_pg_url")


async def test_reviewed_t2_job_and_t3_evidence_survive_projection_quarantine(read_turn, monkeypatch):  # noqa: F811
    n = read_turn.n
    root = n.root.parent
    source = n.root / "memory/t0/sessions" / str(n.session) / "segments" / read_turn.segment / "source.md"
    monkeypatch.setattr(t2, "_now", lambda: "2026-11-07T00:00:00+00:00")
    monkeypatch.setattr(t3, "_now", t2._now)
    calls, _ = _model(monkeypatch)

    async def build():
        calls.clear()
        result = await t2.run_t2_segment_package_job(agent_id=n.agent, tenant_id=n.tenant,
            session_id=n.session, t0_segment_id=read_turn.segment, data_root=root)
        assert result.status == "committed", result.issues
        assert calls and read_turn.body in json.dumps(calls[0]["t0_events"])
        batch = t3.build_t3_consolidation_batch(agent_id=n.agent, data_root=root,
            package_dirs=[result.package_dir], job_id="compare-quarantine")
        assert batch.status == "staged", batch.issues
        evidence = json.loads((batch.job_dir / "source_bundle.json").read_bytes())["source_packages"][0]
        assert evidence["t0_evidence_complete"] and read_turn.body in evidence["t0_evidence"][0]["source_md"]
        return (result.staging_dir / "source_bundle.json").read_bytes(), {
            p.name: p.read_bytes() for p in result.package_dir.iterdir()
        }, evidence

    before = await build()
    marked = await _run(root, "t0-projection", "--dry-run")
    receipt = await _run(root, "t0-projection", "--apply", *_reviewed(root, marked), "--confirm")
    assert receipt["processed_count"] == 1 and not receipt["skipped"] and not source.exists()
    assert await build() == before
    assert not source.exists()
