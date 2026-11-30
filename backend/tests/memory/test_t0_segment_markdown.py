import hashlib
import json
import shutil
from datetime import UTC, datetime, timedelta
from pathlib import Path
from uuid import uuid4

import pytest

from app.memory.t0 import ledger

FIXTURE = Path(__file__).parent / "fixtures" / "t0_segment_v1"
PINNED_SHA256 = "fd8a134ceb7bfcf00754d4eaaa67be9e0ab2f09a10bb210d5e24c0095d517d6d"


@pytest.mark.parametrize("case", ["normal", "chinese_metadata", "large", "earlier_header"])
def test_event_projection_matches_original_writer_bytes(tmp_path, case):
    ids = {"agent_id": uuid4(), "session_id": uuid4()}
    first = datetime(2025, 4, 7, 3, 2, 1, 123456, tzinfo=UTC)
    if case == "earlier_header":
        # A segment header can already exist when its first recorded event arrives.
        session = ledger._session_dir(tmp_path, **ids)
        index = ledger._load_or_create_index(session, **ids, now=first)
        segment = ledger._ensure_open_segment(index, now=first, runtime_task_id=None, turn_id=None)
        ledger._ensure_segment_file(session / segment["path"], **ids, segment_id=segment["segment_id"], now=first)
        ledger._write_index(session, index)
    content, metadata = "A regular message.", {}
    if case == "chinese_metadata":
        content = "你好 <朋友> & 同事\r\n第二行。"
        metadata = {"嵌套": {"备注": ['"甲"', "<乙> & 丙"]}, "turn_id": "轮次一", "runtime_task_id": "任务一"}
    if case == "large":
        content = "long sentence & <quoted text>\n" * 40_000
    written = ledger.append_t0_session_event(**ids, tenant_id=uuid4(), actor_id=uuid4(), message_id=uuid4(),
        role="user", event_type="user_message", content=content, metadata=metadata,
        created_at=first + timedelta(days=1), data_root=tmp_path)
    ledger.seal_t0_session_segment(**ids, reason="complete", created_at=first + timedelta(days=2), data_root=tmp_path)
    original = written.path.read_bytes()
    assert case != "large" or len(original) > 1024 * 1024
    if case == "earlier_header":
        assert f"created_at: {first.isoformat()}\n".encode() in original
        assert json.loads(written.jsonl_path.read_bytes().splitlines()[0])["created_at"] != first.isoformat()
    written.path.unlink()
    assert ledger.read_t0_segment_markdown(written.path) == original
    assert not written.path.exists()


def test_physical_markdown_has_priority_and_legacy_is_read_verbatim(tmp_path):
    written = ledger.append_t0_session_event(agent_id=uuid4(), session_id=uuid4(), role="user",
        event_type="user_message", content="original", data_root=tmp_path)
    original = b"legacy or edited\r\nwith original bytes \xff\n"
    written.path.write_bytes(original)
    assert ledger.read_t0_segment_markdown(written.path) == original
    written.jsonl_path.unlink()
    assert ledger.read_t0_segment_markdown(written.path) == original


@pytest.mark.asyncio
async def test_quarantined_markdown_preserves_t2_package_and_t3_evidence(tmp_path, monkeypatch):
    from app.memory import t3_consolidation as t3
    from app.memory.t2 import segment_package as t2
    from tests.memory.test_t2_segment_package_builder import _approved_review_xml, _labels_xml, _summary_xml
    from tests.scripts.test_storage_staging import _reviewed, _run

    ids = {"agent_id": uuid4(), "session_id": uuid4(), "tenant_id": uuid4()}
    written = ledger.append_t0_session_event(**ids, role="user", event_type="user_message",
        content="保留原始换行\r\n和引用。", data_root=tmp_path)
    ledger.seal_t0_session_segment(agent_id=ids["agent_id"], session_id=ids["session_id"],
        reason="turn completed", data_root=tmp_path)
    original = written.path.read_bytes()
    source_text = written.path.read_text(encoding="utf-8")
    truth_digest = hashlib.sha256(written.jsonl_path.read_bytes()).hexdigest()
    monkeypatch.setattr(t2, "_now", lambda: "2025-04-07T00:00:00+00:00")
    monkeypatch.setattr(t3, "_now", t2._now)

    async def build():
        args = {**ids, "t0_segment_id": written.segment_id, "package_id": "t2pkg-comparison"}
        bundle = t2._build_source_bundle(root=tmp_path, **args)
        result = await t2.build_t2_segment_package(**args, data_root=tmp_path, job_id="comparison",
            _source_bundle=bundle, summary_agent=_summary_xml, learning_brain=lambda source, summary: _labels_xml(source),
            memory_gate=lambda source, summary, labels: _approved_review_xml(
                package_id=source["package_id"], ref=source["source_refs"][0]["uri"]))
        assert result.status == "committed", result.issues
        batch = t3.build_t3_consolidation_batch(agent_id=ids["agent_id"], data_root=tmp_path,
            package_dirs=[result.package_dir], job_id="comparison")
        assert batch.status == "staged", batch.issues
        package = {p.name: p.read_bytes() for p in result.package_dir.iterdir()}
        evidence_bundle = json.loads((batch.job_dir / "source_bundle.json").read_bytes())
        return bundle, package, evidence_bundle

    before = await build()
    ref = before[0]["source_refs"][0]
    assert ref["sha256"] == hashlib.sha256(source_text.encode()).hexdigest()
    assert ref["truth_sha256"] == truth_digest
    evidence = before[2]["source_packages"][0]["t0_evidence"][0]
    assert evidence["available"] and evidence["source_md"] == source_text
    assert evidence["source_sha256"] == hashlib.sha256(original).hexdigest()
    assert evidence["events_sha256"] == truth_digest
    mark = await _run(tmp_path, "t0-projection", "--dry-run")
    receipt = await _run(tmp_path, "t0-projection", "--apply", *_reviewed(tmp_path, mark), "--confirm")
    assert receipt["processed_count"] == 1 and not receipt["skipped"]
    assert await build() == before
    assert not written.path.exists()


def test_render_reproduces_the_bytes_a_past_writer_stored(tmp_path):
    # v3 fix: every other test here compares the render with the *current* writer, so a change to
    # _render_event_block or _segment_header would pass them while the bytes served for every segment
    # already swept to quarantine (and the source_refs sha256 recorded in T2 packages) silently changed.
    # The fixture is a segment produced by the writer as it was when sweeping was introduced, with
    # Chinese text, a CR and nested metadata. If this fails, old swept segments would change: fix the
    # renderer. Do not regenerate the fixture.
    from app.services.storage_lifecycle import build_t0_projection_manifest

    root = tmp_path / "agents"
    shutil.copytree(FIXTURE, root, ignore=shutil.ignore_patterns(".gitattributes"))
    path = next(root.rglob("source.md"))
    stored = path.read_bytes()
    assert hashlib.sha256(stored).hexdigest() == PINNED_SHA256
    assert "你好 <朋友>".encode() not in stored and "你好 &lt;".encode() in stored and b"\r\n" in stored
    index = json.loads((path.parents[2] / "index.json").read_bytes())
    assert [row["segment_id"] for row in index["segments"]] == [path.parent.name]
    rendered = ledger._render_segment_markdown(path, index["segments"][0])
    assert rendered == stored and hashlib.sha256(rendered).hexdigest() == PINNED_SHA256
    manifest = build_t0_projection_manifest(root)
    assert [row["sha256"] for row in manifest["candidates"]] == [PINNED_SHA256]
    path.unlink()
    assert ledger.read_t0_segment_markdown(path) == stored
    assert not path.exists()


def _sealed_segment(root):
    ids = {"agent_id": uuid4(), "session_id": uuid4()}
    written = ledger.append_t0_session_event(**ids, role="user", event_type="user_message",
        content="keep this evidence", data_root=root)
    ledger.seal_t0_session_segment(**ids, reason="complete", data_root=root)
    return written


def test_only_the_markdown_of_a_t0_segment_is_rendered(tmp_path, monkeypatch):
    written = _sealed_segment(tmp_path)
    original = written.path.read_bytes()
    session = written.path.parents[2]
    monkeypatch.chdir(tmp_path)
    elsewhere = {
        "relative_and_too_short": Path("short") / "source.md",
        "wrong_depth": tmp_path / "short" / "source.md",
        "other_file_name": written.path.with_name("other.md"),
        "not_a_segments_directory": session / "segs" / written.segment_id / "source.md",
    }
    for path in elsewhere.values():
        path.parent.mkdir(parents=True, exist_ok=True)
        if path.parent != written.path.parent:
            shutil.copy(written.jsonl_path, path.with_name("events.jsonl"))
        with pytest.raises(FileNotFoundError):
            ledger.read_t0_segment_markdown(path)
    written.path.unlink()
    assert ledger.read_t0_segment_markdown(written.path) == original


def test_a_legacy_segment_is_never_rendered_even_when_the_session_has_events(tmp_path):
    written = _sealed_segment(tmp_path)
    index_path = written.path.parents[2] / "index.json"
    index = json.loads(index_path.read_bytes())
    # This segment's own entry has no events file: its truth is source.md. A later segment of the
    # same session records events.jsonl as the session's truth surface.
    index["segments"][0].pop("events_path")
    assert index["truth_surface"] == "events.jsonl"
    index_path.write_text(json.dumps(index))
    written.path.unlink()
    with pytest.raises(ledger.T0LedgerIntegrityError, match="t0_primary_missing"):
        ledger.read_t0_segment_markdown(written.path)


def test_markdown_primary_replay_streams_the_file_instead_of_loading_it(tmp_path, monkeypatch):
    # v3 fix: _parse_events_from_source only runs when events.jsonl is absent, so the render fallback can
    # never apply there; it must stream source.md in chunks again rather than load the whole file.
    written = _sealed_segment(tmp_path)
    written.jsonl_path.unlink()
    index_path = written.path.parents[2] / "index.json"
    index = json.loads(index_path.read_bytes())
    index["segments"][0].pop("events_path")
    index_path.write_text(json.dumps(index))

    def whole_file(*args, **kwargs):
        raise AssertionError("replay must not load the whole projection")

    monkeypatch.setattr(ledger, "read_t0_segment_markdown", whole_file)
    events = ledger.replay_t0_session_events(agent_id=written.path.parents[6].name,
        session_id=written.path.parents[2].name, data_root=tmp_path)
    assert [event.content for event in events] == ["keep this evidence", "complete"]
