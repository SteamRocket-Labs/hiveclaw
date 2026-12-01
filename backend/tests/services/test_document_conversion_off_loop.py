"""A document conversion inside one tool call never freezes the shared event loop.

All conversations of a backend process share one asyncio loop. Each case replaces
the conversion with a synchronous function that sleeps, runs one tool-path caller,
and requires a concurrent ticker coroutine to keep making progress meanwhile.
A cancelled original-attachment read must also leave nothing of the conversion behind.
"""

from __future__ import annotations

import asyncio
import shutil
import tempfile
import threading
import time
import uuid
from contextlib import asynccontextmanager
from pathlib import Path
from types import SimpleNamespace

import pytest

from tests.services.test_web_mcp_conversion import _FakeAsyncClient
from tests.services.test_web_mcp_resilience import _FakeResponse

_CONVERSION_SECONDS = 0.5
_TICK_SECONDS = 0.01
# A free loop ticks about 50 times in 0.5 s; a frozen loop ticks 0 or 1 times.
_MIN_TICKS = 10


def _slow_result() -> SimpleNamespace:
    time.sleep(_CONVERSION_SECONDS)  # stands in for CPU and file work that blocks its thread
    return SimpleNamespace(
        markdown="# Converted\n\nbody",
        plain_text="Converted body",
        artifact_markdown_path=".hive/document_conversions/x/content.md",
        artifact_metadata_path=".hive/document_conversions/x/metadata.json",
        engine="local_markitdown",
        warnings=(),
        metadata_json={},
    )


async def _ticks_while(awaitable) -> tuple[object, int]:
    """Await ``awaitable`` while a ticker coroutine runs on the same loop."""
    ticks = 0
    stop = asyncio.Event()

    async def ticker() -> None:
        nonlocal ticks
        while not stop.is_set():
            await asyncio.sleep(_TICK_SECONDS)
            ticks += 1

    ticker_task = asyncio.create_task(ticker())
    await asyncio.sleep(0)  # let the ticker start before the conversion begins
    try:
        result = await awaitable
    finally:
        stop.set()
        await ticker_task
    return result, ticks


@pytest.fixture
def slow_service_convert(monkeypatch):
    """Replace both service entry points with synchronous, sleeping conversions."""

    def convert(self, request):
        return _slow_result()

    def convert_bytes(self, **kwargs):
        return _slow_result()

    monkeypatch.setattr("app.services.document_conversion.DocumentConversionService.convert", convert)
    monkeypatch.setattr("app.services.document_conversion.DocumentConversionService.convert_bytes", convert_bytes)


@pytest.fixture(autouse=True)
def _pin_public_web_targets(monkeypatch):
    async def resolver(_hostname: str, _port: int) -> tuple[str, ...]:
        return ("93.184.216.34",)

    monkeypatch.setattr("app.services.governed_egress.resolve_public_addresses", resolver)


@pytest.mark.asyncio
async def test_read_document_conversion_does_not_freeze_the_loop(slow_service_convert, tmp_path):
    from app.services.agent_tool_domains.workspace import _read_document

    ws = tmp_path / "agent"
    source = ws / "workspace" / "uploads" / "report.docx"
    source.parent.mkdir(parents=True)
    source.write_bytes(b"docx")

    result, ticks = await _ticks_while(
        _read_document(ws, "workspace/uploads/report.docx", return_format="markdown")
    )

    assert result == "# Converted\n\nbody"
    assert ticks >= _MIN_TICKS, f"event loop was blocked during the conversion: {ticks} ticks"


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("content_type", "body", "url"),
    [
        ("text/html; charset=utf-8", b"<html><body><h1>Raw</h1></body></html>", "https://example.com/page"),
        ("application/pdf", b"%PDF-1.4 fake", "https://example.com/paper.pdf"),
    ],
    ids=["html", "pdf"],
)
async def test_web_fetch_conversion_does_not_freeze_the_loop(
    slow_service_convert, monkeypatch, tmp_path, content_type, body, url
):
    from app.services.agent_tool_domains import web_mcp

    monkeypatch.setattr(web_mcp, "_WEB_FETCH_CONVERSION_ROOT", tmp_path, raising=False)
    monkeypatch.setattr(
        "httpx.AsyncClient",
        lambda *args, **kwargs: _FakeAsyncClient(
            _FakeResponse(
                status_code=200,
                text=body.decode("utf-8", errors="replace"),
                content=body,
                headers={"content-type": content_type},
            ),
        ),
    )

    result, ticks = await _ticks_while(web_mcp._web_fetch({"url": url, "max_chars": 1000}))

    assert "# Converted" in result
    assert ticks >= _MIN_TICKS, f"event loop was blocked during the conversion: {ticks} ticks"


@pytest.fixture
def staged_original_read(monkeypatch, tmp_path):
    """Fake everything around one document read of an original except the lease directory and the read itself."""
    from app.services import original_tool_reads

    tenant_id = uuid.uuid4()
    agent_id = uuid.uuid4()
    user_id = uuid.uuid4()
    ref_id = uuid.uuid4()
    digest = "a" * 64
    workspace = tmp_path / "agent"
    workspace.mkdir()
    # The real lease is a TemporaryDirectory holding the captured body; the read cleans it up in its finally.
    lease = tempfile.TemporaryDirectory(prefix="hive-upload-download-")
    captured_body = Path(lease.name) / "body"
    captured_body.write_bytes(b"docx")
    metadata = {
        "agent_id": str(agent_id),
        "workspace_path": "workspace/report.docx",
        "filename": "report.docx",
        "size_bytes": 4,
        "content_sha256": digest,
    }
    blob = SimpleNamespace(state="available", size_bytes=4, content_sha256=digest)

    @asynccontextmanager
    async def fake_session(*args, **kwargs):
        yield SimpleNamespace()

    async def fake_user(db, user_id_, *, tenant_id):
        return SimpleNamespace(id=user_id)

    async def fake_download(db, user, ref, *, runtime_principal):
        return blob, metadata

    async def fake_capture(blob_, metadata_, tenant_):
        return lease, captured_body, "report.docx"

    monkeypatch.setattr(original_tool_reads, "tenant_scoped_session", fake_session)
    monkeypatch.setattr("app.services.runtime_user_identity.load_scoped_runtime_user", fake_user)
    monkeypatch.setattr("app.services.upload_originals.resolve_original_download", fake_download)
    monkeypatch.setattr("app.services.upload_originals.capture_original_body", fake_capture)

    scope = SimpleNamespace(agent_id=agent_id, user_id=user_id, operator_view=False)
    context = SimpleNamespace(
        tenant_id=tenant_id,
        user_id=user_id,
        agent_id=agent_id,
        session_id="session-1",
        runtime_task_id=None,
        workspace=str(workspace),
        workspace_authority_scope=scope,
        permission_profile=None,
    )
    yield SimpleNamespace(
        workspace=workspace,
        arguments={"original_attachment_id": str(ref_id), "path": "workspace/report.docx"},
        tenant_id=str(tenant_id),
        context=context,
        lease=lease,
    )
    shutil.rmtree(lease.name, ignore_errors=True)  # a leaked lease directory must not outlive the test


@pytest.mark.asyncio
async def test_original_attachment_document_read_conversion_does_not_freeze_the_loop(
    slow_service_convert, staged_original_read
):
    from app.services import original_tool_reads

    result, ticks = await _ticks_while(
        original_tool_reads._read_original_for_tool(
            staged_original_read.workspace,
            staged_original_read.arguments,
            staged_original_read.tenant_id,
            execution_context=staged_original_read.context,
            tool_name="fs_read",
            document=True,
        )
    )

    assert "# Converted" in result.text
    assert ticks >= _MIN_TICKS, f"event loop was blocked during the conversion: {ticks} ticks"


@pytest.mark.asyncio
@pytest.mark.parametrize("cancels", [1, 2], ids=["cancelled_once", "cancelled_twice"])
async def test_cancelled_original_read_leaves_no_converted_bytes_behind(
    monkeypatch, staged_original_read, cancels
):
    """The worker keeps writing under the lease directory after a cancel; cleanup must wait for it."""
    from app.services import original_tool_reads

    started, finished = threading.Event(), threading.Event()

    def convert(self, request):
        started.set()
        result = _slow_result()
        # The real service writes its artifacts under request.workspace_root, which is the lease directory.
        hive = request.workspace_root / ".hive"
        hive.mkdir(parents=True, exist_ok=True)
        (hive / "content.md").write_text("converted bytes of a private original")
        (hive / "metadata.json").write_text("{}")
        finished.set()
        return result

    recorded: list[dict] = []

    async def record(**kwargs):
        recorded.append(kwargs)

    monkeypatch.setattr("app.services.document_conversion.DocumentConversionService.convert", convert)
    monkeypatch.setattr("app.services.original_tool_sources.record_original_tool_result", record)

    task = asyncio.create_task(
        original_tool_reads.read_original_for_tool(
            staged_original_read.workspace,
            staged_original_read.arguments,
            staged_original_read.tenant_id,
            execution_context=staged_original_read.context,
            tool_name="fs_read",
            document=True,
        )
    )
    assert await asyncio.to_thread(started.wait, 5), "the conversion never started"
    for _ in range(cancels):
        task.cancel()
        await asyncio.sleep(0.05)
    with pytest.raises(asyncio.CancelledError):
        await task
    assert await asyncio.to_thread(finished.wait, 5), "the conversion worker never finished"

    assert task.cancelled()
    lease_dir = Path(staged_original_read.lease.name)
    left = sorted(p.relative_to(lease_dir).as_posix() for p in lease_dir.rglob("*")) if lease_dir.exists() else []
    assert not lease_dir.exists(), f"lease directory survived the cancelled read with {left}"
    assert recorded == [], "a cancelled read must not be recorded as a tool result"


@pytest.mark.asyncio
async def test_project_source_conversion_does_not_freeze_the_loop(slow_service_convert, monkeypatch, tmp_path):
    from app.services import content_input_receipts, project_context

    tenant_id = uuid.uuid4()
    agent_id = uuid.uuid4()
    user = SimpleNamespace(id=uuid.uuid4())
    root = tmp_path / str(agent_id)
    (root / "workspace").mkdir(parents=True)
    (root / "workspace" / "report.docx").write_bytes(b"docx")
    manifest = SimpleNamespace(deleted_at=None, agent_id=agent_id, path="workspace/report.docx")
    receipt = SimpleNamespace(id=uuid.uuid4(), revision=1, content_sha256="b" * 64, dependencies_json={})

    class _Db:
        async def scalar(self, _statement):
            return manifest

    async def fake_latest_receipt(db, tenant_id_, agent_id_, path):
        return receipt

    async def fake_validate(db, tenant_id_, dependency, **kwargs):
        return None

    monkeypatch.setattr(content_input_receipts, "latest_workspace_receipt", fake_latest_receipt)
    monkeypatch.setattr(content_input_receipts, "_validate_workspace_dependency", fake_validate)
    monkeypatch.setattr("app.config.get_settings", lambda: SimpleNamespace(AGENT_DATA_DIR=str(tmp_path)))

    entry = SimpleNamespace(target_kind="workspace_file", target_id=uuid.uuid4())
    (descriptor, dependencies, content), ticks = await _ticks_while(
        project_context._source(
            _Db(), tenant_id=tenant_id, user=user, entry=entry, runtime_request=SimpleNamespace(), body=True
        )
    )

    assert content == "# Converted\n\nbody"
    assert ticks >= _MIN_TICKS, f"event loop was blocked during the conversion: {ticks} ticks"
