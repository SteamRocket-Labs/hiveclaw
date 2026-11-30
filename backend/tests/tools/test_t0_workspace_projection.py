import hashlib
import io
from dataclasses import replace
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import AsyncMock
from uuid import uuid4

import pytest

from app.memory.t0 import ledger


def test_workspace_read_and_download_snapshot_resolve_only_the_authorized_projection(tmp_path):
    from app.services.agent_tool_domains.workspace import _read_file
    from app.services.workspace_resource_authority import WorkspaceAuthorityScope, snapshot_workspace_file

    agent, session = uuid4(), uuid4()
    event = ledger.append_t0_session_event(agent_id=agent, session_id=session, role="user",
        event_type="user_message", content="Keep this private session.", data_root=tmp_path)
    ws = tmp_path / str(agent)
    path = event.path.relative_to(ws).as_posix()
    scope = WorkspaceAuthorityScope(agent_id=agent, user_id=uuid4(), root_session_id=session, allowed_paths=frozenset(),
        operator_view=False, authority_source="resource_owner", session_source_ids=frozenset({str(session)}))
    original = event.path.read_bytes()
    before = _read_file(ws, path, authority_scope=scope)
    assert "Keep this private session." in str(before)
    event.path.unlink()
    assert _read_file(ws, path, authority_scope=scope) == before
    denied = _read_file(ws, path, authority_scope=replace(scope, session_source_ids=frozenset()))
    assert "auth_or_permission" in str(denied) and "Keep this private session." not in str(denied)
    directory, snapshot = snapshot_workspace_file(ws, path, hashlib.sha256(original).hexdigest())
    with directory:
        assert snapshot.read_bytes() == original
    assert not event.path.exists()


@pytest.mark.asyncio
async def test_browser_file_read_and_download_serve_the_same_quarantined_source(tmp_path, monkeypatch):
    from app.api import files

    agent = uuid4()
    event = ledger.append_t0_session_event(agent_id=agent, session_id=uuid4(), role="user",
        event_type="user_message", content="browser evidence", data_root=tmp_path)
    ws = tmp_path / str(agent)
    path = event.path.relative_to(ws).as_posix()
    original = event.path.read_bytes()
    monkeypatch.setattr(files, "_agent_base_dir", lambda _agent: ws)
    monkeypatch.setattr(files, "check_agent_access", AsyncMock(return_value=(SimpleNamespace(), "manage")))
    monkeypatch.setattr(files, "_load_download_user_from_jwt", AsyncMock(return_value=SimpleNamespace()))
    authorize = AsyncMock(return_value="session_owner")
    monkeypatch.setattr(files, "_authorize_session_source", authorize)
    before = await files.read_file(agent, path, current_user=SimpleNamespace(), db=None)
    event.path.unlink()
    after = await files.read_file(agent, path, current_user=SimpleNamespace(), db=None)
    assert after == before and after.content_hash == hashlib.sha256(original).hexdigest()
    response = await files.download_file(agent, path, credentials=SimpleNamespace(credentials="local"), db=None)
    with response._snapshot_dir:
        assert Path(response.path).read_bytes() == original
    authorize.side_effect = files.HTTPException(status_code=403)
    with pytest.raises(files.HTTPException) as denied:
        await files.read_file(agent, path, current_user=SimpleNamespace(), db=None)
    assert denied.value.status_code == 403
    assert not event.path.exists()


def _spelled(canonical, spelling):
    head, segment, name = canonical.rsplit("/", 2)
    return {
        "backslash": canonical.replace("/", "\\"),
        "redundant_dotdot": f"{head}/other/../{segment}/{name}",
        "padded": f" {canonical} ",
    }[spelling]


@pytest.mark.parametrize("spelling", ["backslash", "redundant_dotdot", "padded"])
def test_a_spelling_that_reads_a_present_projection_reads_it_after_quarantine(tmp_path, spelling):
    from app.services.agent_tool_domains.workspace import _read_file
    from app.services.workspace_resource_authority import WorkspaceAuthorityScope, snapshot_workspace_file

    agent, session = uuid4(), uuid4()
    event = ledger.append_t0_session_event(agent_id=agent, session_id=session, role="user",
        event_type="user_message", content="Keep this private session.", data_root=tmp_path)
    ws = tmp_path / str(agent)
    path = _spelled(event.path.relative_to(ws).as_posix(), spelling)
    scope = WorkspaceAuthorityScope(agent_id=agent, user_id=uuid4(), root_session_id=session, allowed_paths=frozenset(),
        operator_view=False, authority_source="resource_owner", session_source_ids=frozenset({str(session)}))
    original = event.path.read_bytes()
    before = _read_file(ws, path, authority_scope=scope)
    assert "Keep this private session." in str(before)
    event.path.unlink()
    assert _read_file(ws, path, authority_scope=scope) == before
    directory, snapshot = snapshot_workspace_file(ws, path, hashlib.sha256(original).hexdigest())
    with directory:
        assert snapshot.read_bytes() == original


@pytest.mark.asyncio
@pytest.mark.parametrize("spelling", ["backslash", "redundant_dotdot", "padded"])
async def test_browser_spellings_read_the_same_file_before_and_after_quarantine(tmp_path, monkeypatch, spelling):
    from app.api import files

    agent = uuid4()
    event = ledger.append_t0_session_event(agent_id=agent, session_id=uuid4(), role="user",
        event_type="user_message", content="browser evidence", data_root=tmp_path)
    ws = tmp_path / str(agent)
    path = _spelled(event.path.relative_to(ws).as_posix(), spelling)
    original = event.path.read_bytes()
    monkeypatch.setattr(files, "_agent_base_dir", lambda _agent: ws)
    monkeypatch.setattr(files, "check_agent_access", AsyncMock(return_value=(SimpleNamespace(), "manage")))
    monkeypatch.setattr(files, "_load_download_user_from_jwt", AsyncMock(return_value=SimpleNamespace()))
    monkeypatch.setattr(files, "_authorize_session_source", AsyncMock(return_value="session_owner"))
    before = await files.read_file(agent, path, current_user=SimpleNamespace(), db=None)
    event.path.unlink()
    after = await files.read_file(agent, path, current_user=SimpleNamespace(), db=None)
    assert after == before and after.content_hash == hashlib.sha256(original).hexdigest()
    response = await files.download_file(agent, path, credentials=SimpleNamespace(credentials="local"), db=None)
    with response._snapshot_dir:
        assert Path(response.path).read_bytes() == original


def test_a_present_projection_is_streamed_and_only_a_missing_one_is_built_in_memory(tmp_path):
    from app.services.workspace_resource_authority import open_readable_workspace_file

    agent = uuid4()
    event = ledger.append_t0_session_event(agent_id=agent, session_id=uuid4(), role="user",
        event_type="user_message", content="stream me", data_root=tmp_path)
    ws = tmp_path / str(agent)
    path = event.path.relative_to(ws).as_posix()
    original = event.path.read_bytes()
    with open_readable_workspace_file(ws, path) as source:
        assert not isinstance(source, io.BytesIO) and source.fileno() >= 0
        assert source.read(16) == original[:16]
        assert source.read() == original[16:]
    event.path.unlink()
    with open_readable_workspace_file(ws, path) as rendered:
        assert isinstance(rendered, io.BytesIO) and rendered.read() == original
