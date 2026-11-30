"""An owner's older version of their own file still opens after its source is gone (UI v3 wave 3, RL1 group 3 A).

The report is written in the owner's private session from one source and saved twice (v1, v2). The source then
disappears the way a person can make it disappear: withdrawing the uploaded original, or the source owner revoking the
read grant. The owner's read of v1 must behave like the newest version's read; every other reader and every outward
path keeps today's answer for the same version.
"""

import hashlib
import uuid
from datetime import datetime, timezone
from types import SimpleNamespace

import pytest

from app.database import pin_rls_tenant_context
from tests.integration.test_m1g24_workspace_artifact_authority_postgres import native_workspace  # noqa: F401

pytestmark = pytest.mark.usefixtures("migrated_pg_url")

PATH = "workspace/sales-report.md"
BODIES = ("# Weekly report v1\nnorth 100, south 250\n", "# Weekly report v2\nedited by the owner\n")
CSV = b"region,amount\nnorth,100\nsouth,250\n"


def _digest(value):
    return hashlib.sha256(value if isinstance(value, bytes) else value.encode()).hexdigest()


async def _member(n, owner_sessionmaker, *, role="member"):
    from app.models.user import User

    user = uuid.uuid4()
    async with owner_sessionmaker() as db:
        db.add(User(id=user, tenant_id=n.tenant, username=f"reader-{user.hex}", email=f"{user.hex}@fixture.test",
            password_hash="fixture", display_name="Reader", role=role))
        await db.commit()
    return user


def _act_as(n, user_id):
    from app.core.security import get_current_user
    from app.models.user import User

    async def current_user():
        async with n.app_user_sessionmaker() as db:
            await pin_rls_tenant_context(db, n.tenant)
            return await db.get(User, user_id)

    n.client._transport.app.dependency_overrides[get_current_user] = current_user


async def _seed_source(n, owner_sessionmaker, tmp_path, scenario):
    """Return the dependency the product records, how the source goes away, and how it becomes unusable for everyone."""
    if scenario == "withdrawn_upload":
        from app.models.storage_blob import StorageBlob, StorageBlobRef
        from app.services.original_source_lifecycle import withdraw_original_source
        from app.services.upload_originals import REF_SCHEMA

        digest, blob_id, ref_id = _digest(CSV), uuid.uuid4(), uuid.uuid4()
        async with owner_sessionmaker() as db:
            db.add(StorageBlob(id=blob_id, tenant_id=n.tenant, scope_type="tenant", kind="chat_upload",
                retention_class="original", state="available", provider="durable", bucket="durable",
                object_key=f"fixture/{blob_id}", content_sha256=digest, size_bytes=len(CSV), metadata_json={}))
            await db.flush()
            db.add(StorageBlobRef(id=ref_id, tenant_id=n.tenant, blob_id=blob_id, owner_type="chat_upload",
                owner_id=str(ref_id), purpose="original_attachment", metadata_json={"schema": REF_SCHEMA,
                    "owner_user_id": str(n.user), "agent_id": str(n.agent), "filename": "sales-run51.csv",
                    "content_sha256": digest, "size_bytes": len(CSV), "draft_state": "bound"}))
            await db.commit()

        async def remove():
            from app.models.user import User

            async with n.app_user_sessionmaker() as db:
                await pin_rls_tenant_context(db, n.tenant)
                owner = await db.get(User, n.user)
                await withdraw_original_source(db, user=owner, ref_id=ref_id, expected_content_sha256=digest)
                await db.commit()

        async def tamper():
            async with owner_sessionmaker() as db:
                (await db.get(StorageBlob, blob_id)).content_sha256 = "e" * 64
                await db.commit()

        return {"source_kind": "original_attachment", "source_id": str(ref_id), "source_version": digest}, remove, tamper

    if scenario == "deleted_workspace_source":
        from app.services.content_input_receipts import record_workspace_receipt
        from app.services.workspace_resource_authority import mark_workspace_path_deleted, register_workspace_path

        source_path, digest = "workspace/uploads/sales-run51.csv", _digest(CSV)
        (n.root / source_path).parent.mkdir(parents=True, exist_ok=True)
        (n.root / source_path).write_bytes(CSV)
        async with owner_sessionmaker() as db:
            await register_workspace_path(db, tenant_id=n.tenant, agent_id=n.agent, path=source_path,
                owner_user_id=n.user, root_session_id=n.session, source="fixture", content_hash=digest)
            receipt = record_workspace_receipt(db, n.tenant, n.agent, source_path, digest, None)
            await db.commit()

        async def remove():
            async with owner_sessionmaker() as db:
                await mark_workspace_path_deleted(db, agent_id=n.agent, path=source_path)
                await db.commit()

        async def tamper():
            """A deleted source is already unusable for every reader."""

        return {"source_kind": "workspace_artifact", "source_id": str(receipt.id), "source_version": digest}, remove, tamper

    if scenario == "archived_own_document":
        from app.models.knowledge import KnowledgeDocument
        from app.services.personal_knowledge_service import PersonalKnowledgeService

        canonical = tmp_path / "source.md"
        canonical.write_text("The member's own uploaded material")
        digest = _digest(canonical.read_bytes())
        document_id = uuid.uuid4()
        async with owner_sessionmaker() as db:
            db.add(KnowledgeDocument(id=document_id, tenant_id=n.tenant, scope_type="person", scope_id=n.user,
                owner_user_id=n.user, source_kind="text", source_sha256="f" * 64, title="Sales", status="ready",
                canonical_md_path="source.md", canonical_md_sha256=digest))
            await db.commit()

        async def remove():
            """The owner removes the material from 资料: the product archives the personal document."""
            async with owner_sessionmaker() as db:
                archived = await PersonalKnowledgeService().patch_personal_document(db, tenant_id=n.tenant,
                    owner_user_id=n.user, document_id=document_id, current_user_id=n.user, agent_id=n.agent,
                    status="archived")
                assert archived is not None
                await db.commit()

        async def tamper():
            canonical.write_text("The source was rewritten after the report used it")

        return {"source_kind": "knowledge_document", "source_id": str(document_id), "source_version": digest}, remove, tamper

    from app.models.knowledge import KnowledgeDocument, KnowledgeGrant

    canonical = tmp_path / "source.md"
    canonical.write_text("A colleague's private source")
    digest = _digest(canonical.read_bytes())
    document = KnowledgeDocument(id=uuid.uuid4(), tenant_id=n.tenant, scope_type="person", scope_id=n.foreign,
        owner_user_id=n.foreign, source_kind="text", source_sha256="f" * 64, title="Source", status="ready",
        canonical_md_path="source.md", canonical_md_sha256=digest)
    grant = KnowledgeGrant(id=uuid.uuid4(), tenant_id=n.tenant, scope_id=n.foreign, resource_type="document",
        resource_id=document.id, document_id=document.id, grantee_type="user", grantee_id=n.user, permission="read")
    async with owner_sessionmaker() as db:
        db.add(document)
        await db.flush()
        db.add(grant)
        await db.commit()

    async def remove():
        async with owner_sessionmaker() as db:
            (await db.get(KnowledgeGrant, grant.id)).revoked_at = datetime.now(timezone.utc)
            await db.commit()

    async def tamper():
        canonical.write_text("The source was rewritten after the report used it")

    return {"source_kind": "knowledge_document", "source_id": str(document.id), "source_version": digest}, remove, tamper


SCENARIOS = ["withdrawn_upload", "revoked_grant", "deleted_workspace_source"]


async def _derive(scenario, n, owner_sessionmaker, tmp_path, *, root):
    """The owner's report, saved as v1 and v2, both pinned to one recorded source.

    root=True is a report made in the owner's private session. root=False is a file the owner brought in outside any
    conversation (upload, PUT files/content, /office/create: the manifest has no root session) that the owner's private
    session then edits with the upload as input; that edit does not give the file a root (allow_owner_rebind=False).
    """
    from app.models.organization_identity import ContentInputReceipt
    from app.services.content_input_receipts import record_workspace_receipt
    from app.services.workspace_receipt_versions import capture_receipt_version
    from app.services.workspace_resource_authority import register_workspace_path

    dependency, remove, tamper = await _seed_source(n, owner_sessionmaker, tmp_path, scenario)
    target = n.root / PATH
    receipts, previous = [], None
    for body in BODIES:
        target.write_text(body)
        async with owner_sessionmaker() as db:
            await register_workspace_path(db, tenant_id=n.tenant, agent_id=n.agent, path=PATH, owner_user_id=n.user,
                root_session_id=n.session if root or previous is not None else None, source="fixture",
                content_hash=_digest(body))
            if previous is not None:
                previous = await db.get(ContentInputReceipt, previous.id)
            receipt = record_workspace_receipt(db, n.tenant, n.agent, PATH, _digest(body), previous,
                additional_dependencies=[dependency] if previous is None else [])
            await db.commit()
        capture_receipt_version(n.agent, PATH, receipt)
        receipts.append(receipt)
        previous = receipt
    if not root:
        from app.models.workspace_resource import WorkspaceResourceManifest
        from sqlalchemy import select

        async with owner_sessionmaker() as db:
            manifest = (await db.execute(select(WorkspaceResourceManifest).where(
                WorkspaceResourceManifest.agent_id == n.agent, WorkspaceResourceManifest.path == PATH))).scalar_one()
            assert manifest.root_session_id is None and manifest.owner_user_id == n.user
    history = await n.client.get(f"/agents/{n.agent}/files/versions", params={"path": PATH})
    assert history.status_code == 200, history.text
    by_hash = {item["content_hash"]: item["version_id"] for item in history.json()["versions"]}
    return SimpleNamespace(n=n, scenario=scenario, dependency=dependency, remove=remove, tamper=tamper,
        receipts=receipts,
        v1=by_hash[_digest(BODIES[0])], v2=by_hash[_digest(BODIES[1])], owner_sessionmaker=owner_sessionmaker)


@pytest.fixture(params=SCENARIOS)
async def derived(request, native_workspace, owner_sessionmaker, tmp_path):  # noqa: F811
    """The owner's private-session report, saved as v1 and v2, both pinned to one recorded source."""
    return await _derive(request.param, native_workspace, owner_sessionmaker, tmp_path, root=True)


@pytest.fixture(params=SCENARIOS)
async def derived_no_root(request, native_workspace, owner_sessionmaker, tmp_path):  # noqa: F811
    """The owner's own file with no root conversation, edited later in their private session from the upload."""
    return await _derive(request.param, native_workspace, owner_sessionmaker, tmp_path, root=False)


async def _version(n, version, action, **params):
    return await n.client.get(f"/agents/{n.agent}/files/versions/{version}/{action}", params={"path": PATH, **params})


async def test_owner_opens_an_older_version_after_its_source_is_gone(derived):
    n = derived.n
    for version, body in ((derived.v1, BODIES[0]), (derived.v2, BODIES[1])):
        opened = await _version(n, version, "content")
        assert opened.status_code == 200 and opened.json()["content"] == body, opened.text
    await derived.remove()
    for version, body in ((derived.v1, BODIES[0]), (derived.v2, BODIES[1])):
        opened = await _version(n, version, "content")
        assert opened.status_code == 200, opened.text
        assert opened.json()["content"] == body and opened.json()["content_hash"] == _digest(body)
        downloaded = await _version(n, version, "download")
        assert downloaded.status_code == 200 and downloaded.content == body.encode(), downloaded.text
    current = await n.client.get(f"/agents/{n.agent}/files/content", params={"path": PATH})
    assert current.status_code == 200 and current.json()["content"] == BODIES[1], current.text


@pytest.mark.parametrize("change", ["bytes", "missing"])
async def test_owner_read_still_needs_the_version_s_own_stored_bytes(derived, change):
    n = derived.n
    await derived.remove()
    cached = n.root / f"runtime_artifacts/workspace_content_versions/{derived.receipts[0].id}/files/{PATH.removeprefix('workspace/')}"
    if change == "bytes":
        cached.write_text("Rewritten history")
    else:
        cached.unlink()
    for action in ("content", "download"):
        refused = await _version(n, derived.v1, action)
        assert refused.status_code == 503, refused.text
        assert refused.json()["detail"]["code"] == "workspace_version_unavailable"
        assert "Rewritten history" not in refused.text and BODIES[0] not in refused.text
    # The untouched sibling version of the same file keeps opening for its owner.
    assert (await _version(n, derived.v2, "content")).json()["content"] == BODIES[1]


async def test_restore_of_an_older_version_stays_closed_to_its_owner(derived):
    n = derived.n
    await derived.remove()
    restore = await n.client.post(f"/agents/{n.agent}/files/versions/{derived.v1}/restore", params={"path": PATH},
        json={"expected_current_exists": True, "expected_current_hash": _digest(BODIES[1])})
    assert restore.status_code == 403 and BODIES[0] not in restore.text, restore.text
    assert (n.root / PATH).read_text() == BODIES[1]


async def test_outward_readers_of_the_older_version_still_need_the_source(derived):
    from app.models.user import User
    from app.services.content_input_receipts import ContentInputReceiptError, validate_published_workspace_receipt
    from app.services.workspace_receipt_versions import read_receipt_version, resolve_receipt_version

    n = derived.n
    await derived.remove()
    async with n.app_user_sessionmaker() as db:
        await pin_rls_tenant_context(db, n.tenant)
        owner = await db.get(User, n.user)
        # Publishing or sharing the version re-reads its source chain for the audience; nothing here is owner-only.
        with pytest.raises(ContentInputReceiptError) as published:
            await validate_published_workspace_receipt(db, n.tenant, owner, derived.receipts[0],
                derived.receipts[0].content_sha256)
        assert published.value.status_code == 403
        # The service's default is the closed one: only an endpoint that proved the owner decision opens it.
        for read in (resolve_receipt_version, read_receipt_version):
            with pytest.raises(ContentInputReceiptError) as refused:
                await read(db, n.tenant, n.agent, PATH, derived.v1, owner)
            assert refused.value.status_code == 403


READERS = ["stranger", "granted_reader", "operator", "org_admin"]
# The answers the same older version gave on 22e133755 (see the red run in the slice report).
TODAY = {
    ("withdrawn_upload", "stranger"): (403, None),
    ("withdrawn_upload", "granted_reader"): (403, "original_source_access_denied"),
    ("withdrawn_upload", "operator"): (403, "original_source_access_denied"),
    ("withdrawn_upload", "org_admin"): (200, None),
    ("revoked_grant", "stranger"): (403, None),
    ("revoked_grant", "granted_reader"): (403, "content_source_access_denied"),
    ("revoked_grant", "operator"): (403, "content_source_access_denied"),
    ("revoked_grant", "org_admin"): (200, None),
    ("deleted_workspace_source", "stranger"): (403, None),
    ("deleted_workspace_source", "granted_reader"): (403, "content_source_access_denied"),
    ("deleted_workspace_source", "operator"): (403, "content_source_access_denied"),
    ("deleted_workspace_source", "org_admin"): (403, "content_source_access_denied"),
}


@pytest.mark.parametrize("reader", READERS)
async def test_other_readers_keep_the_answer_the_older_version_gave_before(derived, owner_sessionmaker, reader):
    from app.core.resource_authority import workspace_resource_id
    from app.models.security_audit import ResourcePermission
    from app.models.agent import AgentPermission

    n = derived.n
    await derived.remove()
    user = await _member(n, owner_sessionmaker, role="org_admin" if reader == "org_admin" else "member")
    params = {}
    async with owner_sessionmaker() as db:
        if reader in {"granted_reader", "operator"}:
            db.add(AgentPermission(agent_id=n.agent, tenant_id=n.tenant, scope_type="user", scope_id=user,
                access_level="use"))
        if reader == "granted_reader":
            db.add(ResourcePermission(tenant_id=n.tenant, principal_type="user", principal_id=user,
                resource_type="workspace_file", resource_id=workspace_resource_id(n.agent, PATH), actions=["read"],
                conditions={}))
        if reader == "operator":
            db.add(ResourcePermission(tenant_id=n.tenant, principal_type="user", principal_id=user,
                resource_type="agent", resource_id=n.agent, actions=["operator.inspect"],
                conditions={"operator_inspection": {"schema": "hive.agent.operator_inspection.v1"}}))
            params = {"operator_view": "true", "operator_reason": "Checking the older version"}
        await db.commit()
    _act_as(n, user)
    status, code = TODAY[(derived.scenario, reader)]
    for action in ("content", "download"):
        answer = await _version(n, derived.v1, action, **params)
        assert answer.status_code == status, answer.text
        if code is not None:
            assert answer.json()["detail"]["code"] == code, answer.text
        if status != 200:
            assert BODIES[0] not in answer.text


ADMIN_WHEN_SOURCE_CHANGED = {"withdrawn_upload": (503, "original_source_changed"), "revoked_grant": (403, "content_source_changed"),
    "deleted_workspace_source": (403, "content_source_access_denied")}


async def test_admin_inspection_still_walks_the_source_chain(derived, owner_sessionmaker):
    """An administrator is not the owner: when the source itself is unusable for everyone, the admin's read fails."""
    n = derived.n
    await derived.remove()
    await derived.tamper()
    admin = await _member(n, owner_sessionmaker, role="org_admin")
    _act_as(n, admin)
    status, code = ADMIN_WHEN_SOURCE_CHANGED[derived.scenario]
    for action in ("content", "download"):
        refused = await _version(n, derived.v1, action)
        assert refused.status_code == status and refused.json()["detail"]["code"] == code, refused.text
        assert BODIES[0] not in refused.text
    # The owner's read does not depend on the source (the rule), so the same version opens for them.
    _act_as(n, n.user)
    opened = await _version(n, derived.v1, "content")
    assert opened.status_code == 200 and opened.json()["content"] == BODIES[0], opened.text


async def test_a_file_made_in_a_shared_group_session_is_not_an_owner_read(derived, owner_sessionmaker):
    """The owner rule is for the member's own private work; a group audience reads the source chain as before."""
    from app.models.chat_session import ChatSession

    n = derived.n
    await derived.remove()
    async with owner_sessionmaker() as db:
        (await db.get(ChatSession, n.session)).audience_kind = "group"
        await db.commit()
    expected = {"withdrawn_upload": "original_source_access_denied"}.get(derived.scenario, "content_source_access_denied")
    for action in ("content", "download"):
        refused = await _version(n, derived.v1, action)
        assert refused.status_code == 403 and refused.json()["detail"]["code"] == expected, refused.text
        assert BODIES[0] not in refused.text


@pytest.mark.parametrize("derived", ["archived_own_document"], indirect=True)
async def test_archiving_the_owners_own_material_leaves_the_older_version_open(derived):
    """What 移除 in 资料 does (archive the personal document) keeps the owner's own document readable to them.

    Characterization, not a fix: this passes on 22e133755 as well. It records that this one removal does not by itself
    produce the run-51 403, so the production refusal came from another recorded input (see the slice report).
    """
    n = derived.n
    await derived.remove()
    for version, body in ((derived.v1, BODIES[0]), (derived.v2, BODIES[1])):
        opened = await _version(n, version, "content")
        assert opened.status_code == 200 and opened.json()["content"] == body, opened.text


# --- Round 2: who gets the owner read -------------------------------------------------------------------------------

SOURCE_CODE = {"withdrawn_upload": "original_source_access_denied"}


async def _assert_source_chain_refuses_the_owner(derived):
    """The owner is not trusted here: the older version answers as it did on 22e133755 (the source walk refuses)."""
    expected = SOURCE_CODE.get(derived.scenario, "content_source_access_denied")
    for action in ("content", "download"):
        refused = await _version(derived.n, derived.v1, action)
        assert refused.status_code == 403 and refused.json()["detail"]["code"] == expected, refused.text
        assert BODIES[0] not in refused.text


async def test_owner_opens_an_older_version_of_a_file_that_has_no_root_conversation(derived_no_root):
    """Upload, PUT files/content, /upload and /office/create bind no conversation; the owner still owns the file."""
    derived = derived_no_root
    n = derived.n
    for version, body in ((derived.v1, BODIES[0]), (derived.v2, BODIES[1])):
        opened = await _version(n, version, "content")
        assert opened.status_code == 200 and opened.json()["content"] == body, opened.text
    await derived.remove()
    for version, body in ((derived.v1, BODIES[0]), (derived.v2, BODIES[1])):
        opened = await _version(n, version, "content")
        assert opened.status_code == 200, opened.text
        assert opened.json()["content"] == body and opened.json()["content_hash"] == _digest(body)
        downloaded = await _version(n, version, "download")
        assert downloaded.status_code == 200 and downloaded.content == body.encode(), downloaded.text
    current = await n.client.get(f"/agents/{n.agent}/files/content", params={"path": PATH})
    assert current.status_code == 200 and current.json()["content"] == BODIES[1], current.text


async def test_owner_read_of_a_file_with_no_root_conversation_still_needs_the_version_s_own_bytes(derived_no_root):
    derived = derived_no_root
    await derived.remove()
    cached = derived.n.root / f"runtime_artifacts/workspace_content_versions/{derived.receipts[0].id}/files/{PATH.removeprefix('workspace/')}"
    cached.write_text("Rewritten history")
    for action in ("content", "download"):
        refused = await _version(derived.n, derived.v1, action)
        assert refused.status_code == 503 and refused.json()["detail"]["code"] == "workspace_version_unavailable"


async def test_a_scoped_admin_reading_a_members_file_with_no_root_conversation_is_not_the_owner(
    derived_no_root, owner_sessionmaker,
):
    """S5: the administrator reads the source chain; with the source unusable for everyone the read fails."""
    derived = derived_no_root
    n = derived.n
    await derived.remove()
    await derived.tamper()
    admin = await _member(n, owner_sessionmaker, role="org_admin")
    _act_as(n, admin)
    status, code = ADMIN_WHEN_SOURCE_CHANGED[derived.scenario]
    for action in ("content", "download"):
        refused = await _version(n, derived.v1, action)
        assert refused.status_code == status and refused.json()["detail"]["code"] == code, refused.text
        assert BODIES[0] not in refused.text
    _act_as(n, n.user)
    opened = await _version(n, derived.v1, "content")
    assert opened.status_code == 200 and opened.json()["content"] == BODIES[0], opened.text


async def test_a_business_team_root_conversation_is_not_an_owner_read(derived, owner_sessionmaker):
    from app.models.chat_session import ChatSession
    from app.models.organization_identity import BusinessTeam

    n = derived.n
    await derived.remove()
    team = uuid.uuid4()
    async with owner_sessionmaker() as db:
        db.add(BusinessTeam(id=team, tenant_id=n.tenant, name="Sales team", created_by_user_id=n.user, status="active"))
        await db.flush()
        session = await db.get(ChatSession, n.session)
        session.audience_kind, session.audience_ref = "business_team", team
        await db.commit()
    await _assert_source_chain_refuses_the_owner(derived)


async def test_a_group_manifest_is_not_an_owner_read_even_when_its_root_session_is_private(derived, owner_sessionmaker):
    from app.models.workspace_resource import WorkspaceResourceManifest
    from sqlalchemy import select

    n = derived.n
    await derived.remove()
    async with owner_sessionmaker() as db:
        manifest = (await db.execute(select(WorkspaceResourceManifest).where(
            WorkspaceResourceManifest.agent_id == n.agent, WorkspaceResourceManifest.path == PATH))).scalar_one()
        manifest.audience_kind = "group"
        await db.commit()
    await _assert_source_chain_refuses_the_owner(derived)


@pytest.mark.parametrize("parent", ["group_root", "own_private_root"])
async def test_a_child_conversation_is_refused_and_not_walked_up_to_its_root(derived, owner_sessionmaker, parent):
    """A file whose root is a sub-conversation is not the owner's private work, whatever its own root turns out to be."""
    from app.models.chat_session import ChatSession
    from app.models.workspace_resource import WorkspaceResourceManifest
    from sqlalchemy import select

    n = derived.n
    await derived.remove()
    child = uuid.uuid4()
    async with owner_sessionmaker() as db:
        if parent == "group_root":
            root = uuid.uuid4()
            db.add(ChatSession(id=root, agent_id=n.agent, tenant_id=n.tenant, user_id=None, audience_kind="group"))
            await db.flush()
        else:
            root = n.session
        db.add(ChatSession(id=child, agent_id=n.agent, tenant_id=n.tenant, user_id=n.user, root_session_id=root,
            parent_session_id=root))
        await db.flush()
        manifest = (await db.execute(select(WorkspaceResourceManifest).where(
            WorkspaceResourceManifest.agent_id == n.agent, WorkspaceResourceManifest.path == PATH))).scalar_one()
        manifest.root_session_id = child
        await db.commit()
    await _assert_source_chain_refuses_the_owner(derived)


# A runtime reader never reads a colleague's person-to-person grant, even before it is revoked, so the control read
# below could not pass for revoked_grant; the two scenarios where the owner's own runtime reader can use the source run.
@pytest.mark.parametrize("derived", ["withdrawn_upload", "deleted_workspace_source"], indirect=True)
async def test_a_delegated_colleague_s_runtime_reader_still_refuses_the_removed_source(derived, owner_sessionmaker):
    """The owner rule is for the browser read of the owner's own file; the runtime reader of a delegation is outward."""
    from app.database import tenant_scoped_session
    from app.models.agent import AgentPermission
    from app.models.chat_session import ChatSession
    from app.services.content_input_receipts import ContentInputReceiptError, validate_runtime_workspace_receipt
    from app.services.personal_knowledge_access import AgentRuntimePrincipal

    n = derived.n
    colleague, colleague_session = await _member(n, owner_sessionmaker), uuid.uuid4()
    async with owner_sessionmaker() as db:
        db.add(AgentPermission(agent_id=n.agent, tenant_id=n.tenant, scope_type="user", scope_id=colleague,
            access_level="use"))
        db.add(ChatSession(id=colleague_session, agent_id=n.agent, tenant_id=n.tenant, user_id=colleague))
        await db.commit()
    receipt = derived.receipts[0]
    readers = {
        "owner_interactive": AgentRuntimePrincipal(agent_id=n.agent, requester_user_id=n.user,
            session_id=str(n.session), purpose="interactive_session"),
        "delegation_for_owner": AgentRuntimePrincipal(agent_id=n.agent, requester_user_id=n.user,
            session_id=str(n.session), purpose="a2a_delegation", delegation_id="delegation-v3w3"),
        "delegated_colleague": AgentRuntimePrincipal(agent_id=n.agent, requester_user_id=colleague,
            session_id=str(colleague_session), purpose="a2a_delegation", delegation_id="delegation-v3w3"),
    }

    async def read(name):
        async with tenant_scoped_session(n.tenant, session_factory=n.app_user_sessionmaker) as db:
            await validate_runtime_workspace_receipt(db, n.tenant, readers[name], receipt, receipt.content_sha256)

    # Positive control: before the source goes, which of these readers can use it at all. The owner's two readers can; the
    # colleague cannot even now (it is the owner's own material), so its later refusal only shows that the owner rule gives
    # a delegated colleague nothing, not that removal is what refuses it.
    usable = []
    for name in readers:
        try:
            await read(name)
            usable.append(name)
        except ContentInputReceiptError:
            pass
    assert usable == ["owner_interactive", "delegation_for_owner"], usable
    await derived.remove()
    for name in readers:
        with pytest.raises(ContentInputReceiptError) as refused:
            await read(name)
        assert refused.value.status_code == 403, (name, refused.value.code)
        assert refused.value.code.endswith(("_source_access_denied", "_source_changed")), (name, refused.value.code)
