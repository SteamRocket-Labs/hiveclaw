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
        # v3 w4: remembered text over 60 normalized chars ends with an ellipsis after 59 chars.
        {"memory_id": entry["id"], "text": f"{entry['content'][:59]}…", "agent_id": str(n.agent)}
    ]


async def test_updated_memory_notice_follows_update_and_can_be_forgotten(
    shared_memory, app_user_sessionmaker, monkeypatch  # noqa: F811
):
    s = shared_memory
    n = s.n
    stored_text = "周报顺序为日期区间，再放结论。"

    # The reviewer rewrites the raw argument into the canonical stored memory text;
    # remembered.text must reflect the stored text, never the raw tool arguments.
    async def accept_rewritten(content, *, category, **kwargs):
        return MemoryWriteDecision(content, stored_text, category, "PL1_public")

    monkeypatch.setattr("app.memory.explicit_overlay.prepare_memory_write_with_llm", accept_rewritten)
    loaded, _ = await memory_call(n, app_user_sessionmaker, "load_memory", {"ids": [s.entry_id]}, include_history=True)
    assert "ORCHID_PRIVATE_MARKER" in loaded

    updated, _ = await memory_call(
        n,
        app_user_sessionmaker,
        "update_memory",
        {
            "memory_id": s.entry_id,
            "content": "[E2E] 记住：我写周报喜欢先放日期区间，再放结论（原始参数）",
            "reason": "explicit_user_correction",
        },
        include_history=True,
    )
    assert "Updated memory [project]:" in updated

    # A failed update (held by write gate) must store no `remembered` metadata.
    async def hold(content, *, category, **kwargs):
        return MemoryWriteDecision(content, content, category, "PL3_sensitive", held=True, reason="review required")

    monkeypatch.setattr("app.memory.explicit_overlay.prepare_memory_write_with_llm", hold)

    app = FastAPI()
    app.add_middleware(TenantMiddleware)
    app.include_router(chat_sessions.router, prefix="/api")
    app.include_router(memory.router, prefix="/api")
    owner = create_access_token(str(n.user), "member", str(n.tenant))
    path = f"/api/agents/{n.agent}/sessions/{n.session}/transcript?schema_version=2"

    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://fixture.local") as http:
        http.headers["Authorization"] = f"Bearer {owner}"
        memories = await http.get(f"/api/enterprise/memory/agents/{n.agent}/my-entries")
        assert memories.status_code == 200, memories.text
        entry, = memories.json()
        assert entry["id"] != s.entry_id
        assert entry["content"] == stored_text

        held, _ = await memory_call(
            n,
            app_user_sessionmaker,
            "update_memory",
            {"memory_id": entry["id"], "content": "Hold this update.", "reason": "explicit_user_correction"},
            include_history=True,
        )
        assert "[Held]" in held

        # Missing target also fails and must store no `remembered` metadata.
        missing, _ = await memory_call(
            n,
            app_user_sessionmaker,
            "update_memory",
            {"memory_id": "explicit_missing", "content": "Missing target", "reason": "explicit_user_correction"},
            include_history=True,
        )
        assert "Updated memory" not in missing

        response = await http.get(path)
        assert response.status_code == 200, response.text
        update_results = [
            event["payload"]
            for event in response.json()
            if event["kind"] == "tool_result.completed" and event["payload"]["tool_name"] == "update_memory"
        ]
        assert len(update_results) == 3
        assert [p["remembered"] for p in update_results if "remembered" in p] == [
            # v3 w4: remembered text of 60 normalized chars or fewer stays unchanged (only >60 gets 59 + ellipsis).
            {"memory_id": entry["id"], "text": stored_text, "agent_id": str(n.agent)}
        ]

        # Forgetting the updated memory through the member API removes it.
        deleted = await http.delete(f"/api/enterprise/memory/agents/{n.agent}/my-entries/{entry['id']}")
        assert deleted.status_code == 200, deleted.text
        assert deleted.json() == {"deleted": True}

        remaining = await http.get(f"/api/enterprise/memory/agents/{n.agent}/my-entries")
        assert remaining.status_code == 200, remaining.text
        assert remaining.json() == []
