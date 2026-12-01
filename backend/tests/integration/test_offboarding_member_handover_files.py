"""Offboarding hands the bot's workspace files to the successor; every privacy rule stays as it is.

Plan 3.2: everything inside a bot is a company asset and goes to the successor with the bot. Only the leaver's
conversations (kept as company records) and personal credentials stay behind.
"""

import hashlib
import io
from contextlib import asynccontextmanager
from pathlib import Path
from types import SimpleNamespace
from uuid import uuid4

import pytest
import pytest_asyncio
from fastapi import HTTPException
from sqlalchemy import select
from starlette.datastructures import UploadFile

from app.config import get_settings
from app.database import pin_rls_tenant_context
from app.models.agent import Agent, AgentPermission
from app.models.audit import AuditLog
from app.models.chat_session import ChatSession
from app.models.organization_identity import ContentInputReceipt
from app.models.user import User
from app.models.workspace_resource import WorkspaceResourceManifest
from app.services.user_offboarding_service import offboard_loaded_user
from app.services.workspace_resource_authority import WorkspaceAuthorityError, authorize_workspace_path, register_workspace_path
from tests.integration.test_offboarding_member_handover import offboard, seed_handover

pytestmark = pytest.mark.usefixtures("migrated_pg_url")

QUOTE = "workspace/quote-L.md"
OUTPUT = "workspace/output-L.md"
PEER_NOTES = "workspace/peer-notes.md"
ELSEWHERE = "workspace/L-elsewhere.md"
PROFILE_ENTRY = "profile-quote-style"


@pytest_asyncio.fixture
async def handed_over_files(owner_sessionmaker, app_user_sessionmaker, monkeypatch, tmp_path, request):
    """The leaver owns files in a bot that moves to a plain member, and one file in a bot that does not move.

    Offboarding runs as the table owner by default; ``"rls"`` runs it as the row-level-security application role.
    """
    from app.api.files import upload_file_to_workspace
    from app.api.memory import list_member_memory
    from app.memory.explicit_overlay import prepare_explicit_memory_entry, stage_explicit_memory_entry
    from app.services.agent_asset_transaction import AgentAssetTransaction

    monkeypatch.setattr(get_settings(), "AGENT_DATA_DIR", str(tmp_path))
    root = Path(tmp_path)
    async with owner_sessionmaker() as db:
        state = await seed_handover(db, successor_role="member")
        tenant, bot, leaver, peer = state.tenant, state.bot, state.leaver, state.peer
        other_bot = Agent(id=uuid4(), tenant_id=tenant.id, creator_id=peer.id, sponsor_user_id=peer.id,
            owner_user_id=peer.id, name="Peer bot", role_description="Peer work")
        conversation = ChatSession(id=uuid4(), tenant_id=tenant.id, agent_id=bot.id, user_id=leaver.id,
            session_kind="human_chat", visibility_scope="direct_user")
        db.add_all([other_bot, conversation])
        await db.flush()
        # The peer uses the moved bot through a personal grant; every member uses the bot that stays.
        db.add_all([AgentPermission(tenant_id=tenant.id, agent_id=bot.id, scope_type="user", scope_id=peer.id,
            access_level="use"), AgentPermission(tenant_id=tenant.id, agent_id=other_bot.id, scope_type="company",
            access_level="use")])
        # Bot memory: one company-plane entry and one private entry the leaver's own conversation saved.
        profile = root / str(bot.id) / "memory/profiles/owner.md"
        profile.parent.mkdir(parents=True)
        profile.write_text(f"### Quote style\n<!-- id: {PROFILE_ENTRY} -->\nList unit prices before totals.\n")
        prepared = prepare_explicit_memory_entry(agent_id=bot.id, data_root=root,
            decision=SimpleNamespace(category="user", content="Quote L prefers PDF quotes.", sensitivity="normal", metadata={}),
            source_refs=[], target_hint="profiles", origin="explicit_user_request")
        with AgentAssetTransaction(root / str(bot.id), operation="test_leaver_memory") as tx:
            stage_explicit_memory_entry(tx, prepared)
            tx.commit()
        db.add(ContentInputReceipt(tenant_id=tenant.id, carrier_kind="explicit_memory",
            carrier_ref=f"{bot.id}\n{prepared.entry.entry_id}", revision=1,
            content_sha256=hashlib.sha256(prepared.rendered.encode()).hexdigest(), dependencies_json=[],
            authority_json={"schema": "hive.explicit_memory_authority.v1", "state": "active",
                "tenant_id": str(tenant.id), "agent_id": str(bot.id), "owner_user_id": str(leaver.id),
                "audience_kind": "private", "source_session_id": str(conversation.id), "metadata": prepared.entry.metadata}))
        await db.commit()
        state.other_bot, state.conversation, state.memory_entry_id = other_bot, conversation, prepared.entry.entry_id

        @asynccontextmanager
        async def rls():
            async with app_user_sessionmaker() as app_db:
                await pin_rls_tenant_context(app_db, tenant.id)
                yield app_db

        state.rls = rls

        async def upload(user, agent, name, body):
            async with rls() as app_db:
                await upload_file_to_workspace(agent_id=agent.id, path="workspace/", operator_view=False,
                    operator_reason=None, file=UploadFile(io.BytesIO(body), filename=name), current_user=user, db=app_db)
                await app_db.commit()

        # Files made outside any conversation, from the bot's file panel.
        await upload(leaver, bot, "quote-L.md", b"Quote for ACME: 42 units")
        await upload(peer, bot, "peer-notes.md", b"Peer private notes")
        await upload(leaver, other_bot, "L-elsewhere.md", b"Leaver file in a bot that stays")
        # A chat attachment: its original keeps a second copy of the owner next to the workspace copy.
        from app.api import upload as upload_api

        monkeypatch.setattr(upload_api, "WORKSPACE_ROOT", root)
        async with rls() as app_db:
            state.chat_upload = await upload_api.save_upload_for_agent(file=UploadFile(io.BytesIO(b"L price list"),
                filename="prices-L.txt"), agent_id=bot.id, tenant_id=tenant.id, user_id=leaver.id, db=app_db,
                skip_personal_kb=True)
            await app_db.commit()
        # A file the bot produced inside the leaver's own private conversation.
        (root / str(bot.id) / OUTPUT).write_bytes(b"Draft produced in L's conversation")
        await register_workspace_path(db, tenant_id=tenant.id, agent_id=bot.id, path=OUTPUT, owner_user_id=leaver.id,
            root_session_id=conversation.id, source="tool", content_hash=hashlib.sha256(b"Draft produced in L's conversation").hexdigest())
        await db.commit()
        async with rls() as app_db:
            state.leaver_memory_before = await list_member_memory(bot.id, current_user=leaver, db=app_db)

        if getattr(request, "param", "owner") == "rls":
            async with rls() as app_db:
                state.receipt = await offboard_loaded_user(app_db, target_user=await app_db.get(User, leaver.id),
                    successor=await app_db.get(User, state.successor.id), actor=await app_db.get(User, state.admin.id),
                    expected_agent_ids=[bot.id], reason="Employment ended", request_id="handover-1")
                await app_db.commit()
            await db.refresh(bot)
            await db.refresh(leaver)
        else:
            state.receipt = await offboard(state)
            await db.commit()
        yield state
        await db.rollback()


async def _names(state, user, path="workspace", agent=None):
    from app.api.files import list_files

    async with state.rls() as db:
        return {item.name for item in await list_files(agent_id=(agent or state.bot).id, path=path, current_user=user, db=db)}


async def _read(state, user, path, agent=None, **kwargs):
    from app.api.files import read_file

    async with state.rls() as db:
        return (await read_file(agent_id=(agent or state.bot).id, path=path, current_user=user, db=db, **kwargs)).content


async def _denied(state, user, path, agent=None):
    with pytest.raises(HTTPException) as denied:
        await _read(state, user, path, agent)
    assert denied.value.status_code in {403, 404}


async def test_successor_lists_a_file_the_leaver_uploaded(handed_over_files):
    state = handed_over_files
    assert state.bot.owner_user_id == state.successor.id
    assert "quote-L.md" in await _names(state, state.successor)


async def test_successor_reads_and_edits_a_file_the_leaver_uploaded(handed_over_files):
    from app.api.files import FileWrite, write_file

    state = handed_over_files
    assert await _read(state, state.successor, QUOTE) == "Quote for ACME: 42 units"
    async with state.rls() as db:
        await write_file(agent_id=state.bot.id, path=QUOTE, data=FileWrite(content="Quote for ACME: 43 units"),
            current_user=state.successor, db=db)
    assert await _read(state, state.successor, QUOTE) == "Quote for ACME: 43 units"


async def test_successor_reads_a_file_made_in_the_leavers_private_conversation_but_not_the_conversation(handed_over_files):
    from app.api.chat_sessions import get_session_messages

    state = handed_over_files
    assert await _read(state, state.successor, OUTPUT) == "Draft produced in L's conversation"
    assert "output-L.md" in await _names(state, state.successor)
    async with state.rls() as db:
        with pytest.raises(HTTPException) as transcript:
            await get_session_messages(state.bot.id, state.conversation.id, operator_view=False, operator_reason=None,
                current_user=state.successor, db=db)
    assert transcript.value.status_code == 403
    assert state.conversation.user_id == state.leaver.id
    async with state.rls() as db:
        # Control: the session is reachable, so the successor's refusal comes from its owner rule, not a missing row.
        assert await get_session_messages(state.bot.id, state.conversation.id, operator_view=False, operator_reason=None,
            current_user=state.admin, db=db) == []


async def test_files_of_other_members_and_of_bots_that_did_not_move_stay_closed_to_the_successor(handed_over_files):
    state = handed_over_files
    assert state.receipt.transferred_agent_ids == [state.bot.id]
    assert "peer-notes.md" not in await _names(state, state.successor)
    await _denied(state, state.successor, PEER_NOTES)
    assert await _read(state, state.peer, PEER_NOTES) == "Peer private notes"
    await _denied(state, state.successor, ELSEWHERE, agent=state.other_bot)
    async with state.rls() as db:
        owners = {(row.agent_id, row.path): row.owner_user_id for row in await db.scalars(
            select(WorkspaceResourceManifest).where(WorkspaceResourceManifest.tenant_id == state.tenant.id))}
    assert owners[(state.bot.id, PEER_NOTES)] == state.peer.id
    assert owners[(state.other_bot.id, ELSEWHERE)] == state.leaver.id


async def test_admin_keeps_reading_and_the_leaver_reads_nothing(handed_over_files):
    state = handed_over_files
    assert await _read(state, state.admin, QUOTE) == "Quote for ACME: 42 units"
    assert await _read(state, state.admin, OUTPUT, operator_view=True, operator_reason="Offboarding review") == (
        "Draft produced in L's conversation")
    for path in (QUOTE, OUTPUT):
        await _denied(state, state.leaver, path)
        async with state.rls() as db:
            with pytest.raises((HTTPException, WorkspaceAuthorityError)):
                await authorize_workspace_path(db, state.leaver, agent_id=state.bot.id, path=path, action="read",
                    path_exists=True)


async def test_audit_counts_the_files_that_moved(handed_over_files):
    state = handed_over_files
    async with state.rls() as db:
        owners = {row.path: row.owner_user_id for row in await db.scalars(
            select(WorkspaceResourceManifest).where(WorkspaceResourceManifest.agent_id == state.bot.id))}
    assert owners[QUOTE] == owners[OUTPUT] == owners[state.chat_upload["workspace_path"]] == state.successor.id
    audit = (await state.db.scalars(select(AuditLog).where(AuditLog.tenant_id == state.tenant.id,
        AuditLog.action == "user:offboarded"))).one()
    # Three leaver files in the moved bot: the panel upload, the conversation output and the chat attachment.
    assert audit.details["workspace_files_reowned"] == 3
    assert audit.details["transferred_agent_ids"] == [str(state.bot.id)]


async def test_a_chat_attachments_original_moves_with_its_workspace_copy(handed_over_files):
    """Every read or reuse of an original requires its recorded owner to equal the workspace manifest owner, so the
    original moves with the file; otherwise it would turn unreadable after offboarding (for an admin too)."""
    from app.models.storage_blob import StorageBlobRef
    from app.services.upload_originals import resolve_original_download

    state = handed_over_files
    ref_id = state.chat_upload["original_attachment"]["id"]
    async with state.rls() as db:
        ref = await db.get(StorageBlobRef, ref_id)
        manifest = (await db.scalars(select(WorkspaceResourceManifest).where(
            WorkspaceResourceManifest.agent_id == state.bot.id,
            WorkspaceResourceManifest.path == state.chat_upload["workspace_path"]))).one()
        assert ref.metadata_json["owner_user_id"] == str(manifest.owner_user_id) == str(state.successor.id)
        assert ref.metadata_json["workspace_manifest_id"] == str(manifest.id)
        for reader in (state.successor, state.admin):
            await resolve_original_download(db, reader, ref.id)
        with pytest.raises(HTTPException):
            await resolve_original_download(db, state.peer, ref.id)


async def test_successor_sees_bot_memory_but_not_the_leavers_private_conversation_memory(handed_over_files):
    """Pins current behaviour: the plane the bot learned in is handed over; entries saved from the leaver's private
    conversation stay bound to that conversation's receipt (authority_json.owner_user_id) and are not re-owned."""
    from app.api.memory import get_agent_memory, list_member_memory

    state = handed_over_files
    assert [entry["id"] for entry in state.leaver_memory_before] == [state.memory_entry_id]
    async with state.rls() as db:
        facts = (await get_agent_memory(state.bot.id, current_user=state.successor, db=db))["facts"]
        assert PROFILE_ENTRY in [fact["id"] for fact in facts]
        assert await list_member_memory(state.bot.id, current_user=state.successor, db=db) == []


async def test_a_chat_upload_that_reuses_a_deleted_files_name_belongs_to_the_uploader(handed_over_files, tmp_path,
        monkeypatch):
    """A deleted file only reserves its path. Pasted images share one name, so a member's later chat upload often lands
    on the path of an earlier, deleted upload. Offboarding re-owns the leaver's deleted rows to the successor too; the
    peer's new upload must still be the peer's, not the successor's (and not the deleted file's former owner's)."""
    from app.api import upload
    from app.api.upload import save_upload_for_agent
    from app.services.workspace_resource_authority import mark_workspace_path_deleted

    state = handed_over_files
    monkeypatch.setattr(upload, "WORKSPACE_ROOT", Path(tmp_path))
    pasted = "workspace/uploads/image.png"
    async with state.rls() as db:
        # What offboarding leaves behind for an upload the leaver made in their conversation and then deleted.
        await register_workspace_path(db, tenant_id=state.tenant.id, agent_id=state.bot.id, path=pasted,
            owner_user_id=state.successor.id, root_session_id=state.conversation.id, source="chat_upload")
        await mark_workspace_path_deleted(db, agent_id=state.bot.id, path=pasted)
        await db.commit()
    async with state.rls() as db:
        published = await save_upload_for_agent(file=UploadFile(io.BytesIO(b"peer screenshot"), filename="image.png"),
            agent_id=state.bot.id, tenant_id=state.tenant.id, user_id=state.peer.id, db=db, skip_personal_kb=True)
        await db.commit()
    assert published["workspace_path"] == pasted
    async with state.rls() as db:
        row = (await db.scalars(select(WorkspaceResourceManifest).where(
            WorkspaceResourceManifest.agent_id == state.bot.id, WorkspaceResourceManifest.path == pasted))).one()
        assert (row.owner_user_id, row.root_session_id, row.deleted_at) == (state.peer.id, None, None)
        await authorize_workspace_path(db, state.peer, agent_id=state.bot.id, path=pasted, action="read",
            path_exists=True)
        with pytest.raises((HTTPException, WorkspaceAuthorityError)):
            await authorize_workspace_path(db, state.successor, agent_id=state.bot.id, path=pasted, action="read",
                path_exists=True)
        # Control: a live file keeps its owner when another writer's upsert reaches it without an owner check.
        await register_workspace_path(db, tenant_id=state.tenant.id, agent_id=state.bot.id, path=QUOTE,
            owner_user_id=state.peer.id, root_session_id=None, source="chat_upload")
        assert (await db.scalars(select(WorkspaceResourceManifest.owner_user_id).where(
            WorkspaceResourceManifest.agent_id == state.bot.id, WorkspaceResourceManifest.path == QUOTE))).one() == (
            state.successor.id)
        await db.rollback()


@pytest.mark.parametrize("handed_over_files", ["rls"], indirect=True)
async def test_successor_reads_files_when_offboarding_runs_under_row_level_security(handed_over_files):
    state = handed_over_files
    assert state.receipt.transferred_agent_ids == [state.bot.id]
    assert await _read(state, state.successor, QUOTE) == "Quote for ACME: 42 units"
    assert await _read(state, state.successor, OUTPUT) == "Draft produced in L's conversation"
    await _denied(state, state.successor, PEER_NOTES)
    await _denied(state, state.successor, ELSEWHERE, agent=state.other_bot)
