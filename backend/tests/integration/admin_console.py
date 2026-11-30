"""Authenticated ASGI requests with the application role of the test database."""

from types import SimpleNamespace
from uuid import uuid4

import pytest
from fastapi import FastAPI
from httpx import ASGITransport, AsyncClient

from app.core.security import create_access_token
from app.core.tenant_middleware import TenantMiddleware
from app.models.user import User
from tests.services.test_session_input_control_v2 import _seed_session


def client_for(*routers):
    app = FastAPI()
    for router in routers:
        app.include_router(router, prefix="/api")
    app.add_middleware(TenantMiddleware)
    return AsyncClient(transport=ASGITransport(app=app), base_url="http://admin.test")


def headers(user):
    return {"Authorization": "Bearer " + create_access_token(
        str(user.id), user.role, str(user.tenant_id) if user.tenant_id else None)}


@pytest.fixture
async def console_roles(owner_sessionmaker, app_user_sessionmaker, monkeypatch):
    tenant, admin_id, agent, _, _ = await _seed_session(owner_sessionmaker)
    _, other_id, _, _, _ = await _seed_session(owner_sessionmaker)
    async with owner_sessionmaker() as db:
        admin, other = await db.get(User, admin_id), await db.get(User, other_id)
        admin.role = other.role = "org_admin"
        member = User(tenant_id=tenant, username=uuid4().hex, email=f"{uuid4()}@example.test",
                      display_name="Member", password_hash="local", role="member")
        db.add(member)
        await db.commit()
    monkeypatch.setattr("app.database.async_session", app_user_sessionmaker)
    return SimpleNamespace(admin=admin, member=member, other=other, agent=agent)
