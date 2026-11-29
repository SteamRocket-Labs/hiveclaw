"""A verified memory write appears once in its own conversation."""

from fastapi import FastAPI
from httpx import ASGITransport, AsyncClient

from app.api import chat_sessions, memory
from app.core.security import create_access_token
from app.core.tenant_middleware import TenantMiddleware
from app.memory.write_gate import MemoryWriteDecision
from tests.integration.test_m1g24_workspace_artifact_authority_postgres import native_workspace  # noqa: F401
from tests.integration.test_m4c_explicit_memory_scope_postgres import memory_call, shared_memory  # noqa: F401


async def test_saved_memory_notice_follows_the_private_tool_result(shared_memory, app_user_sessionmaker, monkeypatch):  # noqa: F811
    n = shared_memory.n
    # The fixture has already saved a real entry on this shared employee.
    # A later held write completes the tool call without creating another entry.
    async def hold(content, *, category, **kwargs):
        return MemoryWriteDecision(content, content, category, "PL3_sensitive", held=True, reason="review required")

    monkeypatch.setattr("app.memory.explicit_overlay.prepare_memory_write_with_llm", hold)
    held, _ = await memory_call(n, app_user_sessionmaker, "save_memory",
                                {"category": "user", "content": "Hold this preference."})
    assert "[Held]" in held

    app = FastAPI()
    app.add_middleware(TenantMiddleware)
    app.include_router(chat_sessions.router, prefix="/api")
    app.include_router(memory.router, prefix="/api")
    path = f"/api/agents/{n.agent}/sessions/{n.session}/transcript?schema_version=2"
    owner = create_access_token(str(n.user), "member", str(n.tenant))
    other = create_access_token(str(n.foreign), "member", str(n.tenant))
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://fixture.local") as http:
        denied = await http.get(path, headers={"Authorization": f"Bearer {other}"})
        assert denied.status_code in {403, 404}, denied.text
        http.headers["Authorization"] = f"Bearer {owner}"
        memories = await http.get(f"/api/enterprise/memory/agents/{n.agent}/my-entries")
        assert memories.status_code == 200, memories.text
        entry, = memories.json()
        response = await http.get(path)
    assert response.status_code == 200, response.text
    results = [event["payload"] for event in response.json()
               if event["kind"] == "tool_result.completed" and event["payload"]["tool_name"] == "save_memory"]
    assert len(results) == 2
    assert [p["remembered"] for p in results if "remembered" in p] == [
        {"memory_id": entry["id"], "text": entry["content"][:60], "agent_id": str(n.agent)}
    ]
