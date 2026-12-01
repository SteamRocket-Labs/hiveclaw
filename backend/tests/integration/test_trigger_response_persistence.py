"""Trigger acknowledgements must be visible before request dependency cleanup."""

from __future__ import annotations

import json
import uuid

import pytest
from fastapi import FastAPI

import app.database as database
from app.api import triggers
from app.core.security import get_current_user
from app.database import tenant_scoped_session
from app.models.agent import Agent
from app.models.tenant import Tenant
from app.models.user import User


@pytest.mark.parametrize("operation", ["create", "update", "delete"])
async def test_trigger_response_is_visible_to_an_independent_consumer(
    operation, owner_sessionmaker, app_user_sessionmaker, monkeypatch
):
    suffix = uuid.uuid4().hex[:10]
    async with owner_sessionmaker() as db:
        tenant = Tenant(name="Trigger persistence", slug=f"trigger-persistence-{suffix}")
        db.add(tenant)
        await db.flush()
        user = User(
            username=f"trigger-{suffix}",
            email=f"trigger-{suffix}@example.test",
            password_hash="x",
            display_name="Trigger owner",
            tenant_id=tenant.id,
        )
        db.add(user)
        await db.flush()
        agent = Agent(name="Trigger employee", tenant_id=tenant.id, creator_id=user.id, owner_user_id=user.id)
        db.add(agent)
        await db.commit()

    create = {
        "name": "Original routine",
        "type": "cron",
        "config": {"expr": "0 9 * * *"},
        "reason": "Prepare report",
        "is_enabled": False,
    }
    path = f"/api/agents/{agent.id}/triggers"
    method, payload, expected_status = "POST", create, 201
    if operation != "create":
        async with tenant_scoped_session(tenant.id, session_factory=app_user_sessionmaker) as db:
            original = await triggers.create_trigger(agent.id, triggers.TriggerCreate(**create), user, db)
        path += "/" + original.id
        if operation == "update":
            method, payload, expected_status = "PATCH", {"reason": "Revised report"}, 200
        else:
            method, payload, expected_status = "DELETE", None, 200

    monkeypatch.setattr(database, "async_session", app_user_sessionmaker)
    app = FastAPI()
    app.include_router(triggers.router, prefix="/api")
    app.dependency_overrides[get_current_user] = lambda: user
    observed = {}

    async def receive():
        return {"type": "http.request", "body": json.dumps(payload).encode() if payload else b"", "more_body": False}

    async def send(message):
        if message["type"] == "http.response.start":
            observed["status"] = message["status"]
        elif message["type"] == "http.response.body":
            observed["response"] = json.loads(message["body"]) if message["body"] else None
            # ASGI send runs before get_db's request-scoped teardown commit.
            # Use the real list consumer and a separate non-owner connection.
            async with tenant_scoped_session(tenant.id, session_factory=app_user_sessionmaker) as reader:
                observed["triggers"] = await triggers.list_agent_triggers(
                    agent.id,
                    diagnostics=False,
                    operator_view=False,
                    operator_reason=None,
                    current_user=user,
                    db=reader,
                )

    token = database.set_current_tenant(str(tenant.id))
    try:
        await app(
            {
                "type": "http",
                "asgi": {"version": "3.0"},
                "http_version": "1.1",
                "method": method,
                "scheme": "http",
                "path": path,
                "raw_path": path.encode(),
                "query_string": b"",
                "headers": [(b"content-type", b"application/json")],
                "server": ("test", 80),
                "client": ("test", 1234),
            },
            receive,
            send,
        )
    finally:
        database.reset_current_tenant(token)

    assert observed["status"] == expected_status, observed["response"]
    visible = observed["triggers"]
    if operation == "delete":
        assert visible == []
    else:
        assert len(visible) == 1
        # Create echoes the new row; update acknowledges with ok and keeps the id.
        assert visible[0].id == (observed["response"]["id"] if operation == "create" else original.id)
        assert visible[0].name == create["name"]
        assert visible[0].reason == (payload["reason"] if operation == "update" else create["reason"])
        assert visible[0].is_enabled is False
