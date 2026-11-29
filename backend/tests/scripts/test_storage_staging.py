from datetime import UTC, datetime, timedelta
from uuid import uuid4

import pytest

from app.scripts import storage_lifecycle as cli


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


@pytest.mark.asyncio
async def test_direct_build_gate_is_completion_evidence_for_its_own_package(committed_job):
    root, job, package = committed_job
    (job / "job_manifest.json").unlink()
    assert (await _run(root, "staging", "--dry-run", "--older-than-days", "30"))["candidate_count"] == 3
    (package / "manifest.json").unlink()
    assert (await _run(root, "staging", "--dry-run", "--older-than-days", "30"))["candidate_count"] == 0
