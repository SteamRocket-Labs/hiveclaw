from uuid import uuid5

from app.api import knowledge_company
from app.models.organization_identity import ContentInputReceipt
from app.models.user import User
from app.services.memory_service import build_memory_context
from tests.integration.admin_console import client_for, headers
from tests.integration.test_artifact_publication_transactions import publish_company_source
from tests.integration.test_m1g24_workspace_artifact_authority_postgres import native_workspace  # noqa: F401
from tests.integration.test_m4c_explicit_memory_scope_postgres import memory_call, new_owner_work, shared_memory  # noqa: F401


async def test_retirement_withholds_derived_memory_on_next_turn(
    shared_memory, owner_sessionmaker, app_user_sessionmaker,  # noqa: F811
):
    n = shared_memory.n
    publication, version = await publish_company_source(
        owner_sessionmaker, tenant=n.tenant, user=n.user, root=n.root.parent)
    read, _ = await memory_call(n, app_user_sessionmaker, "read_company_kb", {"publication_id": str(publication)})
    assert "COMPANY_SOURCE_MARKER" in read, read
    saved, invocation = await memory_call(n, app_user_sessionmaker, "save_memory",
        {"category": "project", "content": "The sales release uses MARIGOLD as its review name."},
        command="Remember the review name from the published sales document", include_history=True)
    assert "Saved memory" in saved, saved
    async with owner_sessionmaker() as db:
        receipt = await db.get(ContentInputReceipt, uuid5(invocation.id, "explicit-memory-source"))
        assert {"source_kind": "company_knowledge_publication", "source_id": str(publication),
                "source_version": version} in receipt.dependencies_json, receipt.dependencies_json
        member = await db.get(User, n.user)
        admin = await db.get(User, n.foreign)
        admin.role = "org_admin"
        await db.commit()

    async def recall():
        session, run = await new_owner_work(n, owner_sessionmaker)
        resident = await build_memory_context(n.agent, n.tenant, session_id=str(session), runtime_task_id=str(run),
                                              current_user_id=n.user, return_result=True)
        assert resident.status == "ready", resident
        found, _ = await memory_call(n, app_user_sessionmaker, "search_memory", {"query": "release", "scope": "facts"},
                                     session=session, run=run)
        for surface in (resident.content, found):
            assert "ORCHID_PRIVATE_MARKER" in surface, surface  # Independent memory stays usable.
        return resident.content, found

    assert all("MARIGOLD" in surface for surface in await recall())
    async with client_for(knowledge_company.router) as api:
        path = f"/api/knowledge/company/publications/{publication}/retire"
        body = {"reason": "The sales policy has expired", "trace_id": "retire-sales-policy"}
        assert (await api.post(path, json=body, headers=headers(member))).status_code == 403
        retired = await api.post(path, json=body, headers=headers(admin))
        assert retired.status_code == 200 and retired.json()["status"] == "retired", retired.text
    assert all("MARIGOLD" not in surface for surface in await recall())
