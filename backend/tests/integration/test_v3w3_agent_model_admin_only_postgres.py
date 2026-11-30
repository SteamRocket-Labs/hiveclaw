"""V3W3 Item 3: only a company admin changes a colleague's model in PATCH /agents/{id}."""

from __future__ import annotations

from types import SimpleNamespace
from uuid import uuid4

import httpx
import pytest
from fastapi import FastAPI

from app.api import agents
from app.core.security import get_current_user
from app.database import get_db
from app.models.agent import Agent
from app.models.llm import LLMModel
from app.models.tenant import Tenant
from app.models.user import User


@pytest.fixture
async def model_guard_stack(owner_sessionmaker):
    async with owner_sessionmaker() as db:
        tenant = Tenant(id=uuid4(), name="Model guard company", slug=f"mg-{uuid4().hex}")
        db.add(tenant)
        await db.flush()

        def make_user(role: str, *, tenant_id=tenant.id) -> User:
            key = uuid4().hex
            return User(
                id=uuid4(),
                tenant_id=tenant_id,
                username=key,
                email=f"{key}@modelguard.test",
                password_hash="unused",
                display_name=role,
                role=role,
                is_active=True,
            )

        org_admin = make_user("org_admin")
        platform_admin = make_user("platform_admin")
        owner = make_user("member")
        db.add_all([org_admin, platform_admin, owner])
        await db.flush()

        model_a = LLMModel(
            id=uuid4(),
            tenant_id=tenant.id,
            provider="openai",
            model="gpt-a",
            api_key_encrypted="enc-a",
            label="Model A",
            enabled=True,
        )
        model_b = LLMModel(
            id=uuid4(),
            tenant_id=tenant.id,
            provider="openai",
            model="gpt-b",
            api_key_encrypted="enc-b",
            label="Model B",
            enabled=True,
        )
        db.add_all([model_a, model_b])
        await db.flush()

        bot = Agent(
            id=uuid4(),
            tenant_id=tenant.id,
            name="Weekly helper",
            role_description="Summarizes weekly metrics",
            creator_id=owner.id,
            owner_user_id=owner.id,
            sponsor_user_id=owner.id,
            status="idle",
            primary_model_id=model_a.id,
            fallback_model_id=None,
        )
        db.add(bot)
        await db.commit()

        state = SimpleNamespace(
            db=db,
            tenant=tenant,
            org_admin=org_admin,
            platform_admin=platform_admin,
            owner=owner,
            model_a=model_a,
            model_b=model_b,
            bot=bot,
            actor=owner,
        )
        app = FastAPI()
        app.include_router(agents.router)

        async def database():
            yield db

        app.dependency_overrides[get_db] = database
        app.dependency_overrides[get_current_user] = lambda: state.actor
        async with httpx.AsyncClient(
            transport=httpx.ASGITransport(app=app),
            base_url="http://test",
        ) as client:
            state.client = client
            yield state
        await db.rollback()


@pytest.mark.asyncio
async def test_non_admin_owner_cannot_change_primary_model(model_guard_stack):
    s = model_guard_stack
    s.actor = s.owner

    # Switch primary model A -> B: refused with 403, DB untouched.
    resp = await s.client.patch(f"/agents/{s.bot.id}", json={"primary_model_id": str(s.model_b.id)})
    assert resp.status_code == 403, resp.text
    await s.db.refresh(s.bot)
    assert s.bot.primary_model_id == s.model_a.id

    # Clear primary model A -> None: refused with 403, DB untouched.
    resp = await s.client.patch(f"/agents/{s.bot.id}", json={"primary_model_id": None})
    assert resp.status_code == 403, resp.text
    await s.db.refresh(s.bot)
    assert s.bot.primary_model_id == s.model_a.id

    # Mixed payload with another field must fail atomically with 403 (neither field saved).
    resp = await s.client.patch(
        f"/agents/{s.bot.id}",
        json={"name": "Sneaky Rename", "primary_model_id": str(s.model_b.id)},
    )
    assert resp.status_code == 403, resp.text
    await s.db.refresh(s.bot)
    assert s.bot.name == "Weekly helper"
    assert s.bot.primary_model_id == s.model_a.id

    # Unknown UUID still returns 403 (never probes model existence before role check).
    resp = await s.client.patch(f"/agents/{s.bot.id}", json={"primary_model_id": str(uuid4())})
    assert resp.status_code == 403, resp.text

    # Setting primary model None -> A is also refused with 403.
    s.bot.primary_model_id = None
    await s.db.commit()
    resp = await s.client.patch(f"/agents/{s.bot.id}", json={"primary_model_id": str(s.model_a.id)})
    assert resp.status_code == 403, resp.text
    await s.db.refresh(s.bot)
    assert s.bot.primary_model_id is None


@pytest.mark.asyncio
async def test_non_admin_owner_cannot_change_fallback_model(model_guard_stack):
    s = model_guard_stack
    s.actor = s.owner

    # Set fallback model None -> B: refused with 403.
    resp = await s.client.patch(f"/agents/{s.bot.id}", json={"fallback_model_id": str(s.model_b.id)})
    assert resp.status_code == 403, resp.text
    await s.db.refresh(s.bot)
    assert s.bot.fallback_model_id is None

    # Even when a fallback model is already set by an admin, the owner cannot swap or clear it.
    s.bot.fallback_model_id = s.model_b.id
    await s.db.commit()

    resp = await s.client.patch(f"/agents/{s.bot.id}", json={"fallback_model_id": str(s.model_a.id)})
    assert resp.status_code == 403, resp.text
    resp = await s.client.patch(f"/agents/{s.bot.id}", json={"fallback_model_id": None})
    assert resp.status_code == 403, resp.text
    await s.db.refresh(s.bot)
    assert s.bot.fallback_model_id == s.model_b.id


@pytest.mark.asyncio
async def test_non_admin_owner_can_save_other_fields_and_unchanged_models(model_guard_stack):
    s = model_guard_stack
    s.actor = s.owner

    # Saving unrelated fields succeeds.
    resp = await s.client.patch(
        f"/agents/{s.bot.id}",
        json={"name": "Sales weekly helper", "welcome_message": "Ready for Monday."},
    )
    assert resp.status_code == 200, resp.text
    await s.db.refresh(s.bot)
    assert s.bot.name == "Sales weekly helper"
    assert s.bot.welcome_message == "Ready for Monday."
    assert s.bot.primary_model_id == s.model_a.id

    # Sending the whole settings form with unchanged primary/fallback model values succeeds.
    resp = await s.client.patch(
        f"/agents/{s.bot.id}",
        json={
            "primary_model_id": str(s.model_a.id),
            "fallback_model_id": None,
            "max_triggers": 15,
        },
    )
    assert resp.status_code == 200, resp.text
    await s.db.refresh(s.bot)
    assert s.bot.max_triggers == 15
    assert s.bot.primary_model_id == s.model_a.id
    assert s.bot.fallback_model_id is None


@pytest.mark.asyncio
async def test_org_admin_and_platform_admin_can_change_models(model_guard_stack):
    s = model_guard_stack

    # org_admin changes primary and fallback models and can clear primary to company default.
    s.actor = s.org_admin
    resp = await s.client.patch(
        f"/agents/{s.bot.id}",
        json={"primary_model_id": str(s.model_b.id), "fallback_model_id": str(s.model_a.id)},
    )
    assert resp.status_code == 200, resp.text
    await s.db.refresh(s.bot)
    assert s.bot.primary_model_id == s.model_b.id
    assert s.bot.fallback_model_id == s.model_a.id

    resp = await s.client.patch(f"/agents/{s.bot.id}", json={"primary_model_id": None})
    assert resp.status_code == 200, resp.text
    await s.db.refresh(s.bot)
    assert s.bot.primary_model_id is None

    # Scoped platform_admin can also set the model.
    s.actor = s.platform_admin
    resp = await s.client.patch(
        f"/agents/{s.bot.id}",
        json={"primary_model_id": str(s.model_a.id), "fallback_model_id": None},
    )
    assert resp.status_code == 200, resp.text
    await s.db.refresh(s.bot)
    assert s.bot.primary_model_id == s.model_a.id
    assert s.bot.fallback_model_id is None
