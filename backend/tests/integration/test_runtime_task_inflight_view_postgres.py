"""The in-flight bar's read: one conversation's delegated tasks still in hand, as the member who asked."""

from datetime import datetime, timedelta, timezone
from uuid import uuid4

import httpx
import pytest
from fastapi import FastAPI

from app.api.autonomy import router
from app.core.security import create_access_token
from app.database import get_db, tenant_scoped_session
from app.models.agent import Agent, AgentPermission
from app.models.runtime_task import RuntimeTask
from app.models.tenant import Tenant
from app.models.user import User

IN_HAND = "pending,running,suspended,resumable"
NOW = datetime(2026, 12, 1, 10, 0, tzinfo=timezone.utc)


@pytest.fixture
async def world(owner_sessionmaker):
    tenant, member, colleague_member = uuid4(), uuid4(), uuid4()
    async with owner_sessionmaker() as db:
        db.add(Tenant(id=tenant, name="In-hand company", slug=f"inhand-{tenant.hex}"))
        await db.flush()
        for user in (member, colleague_member):
            db.add(User(id=user, tenant_id=tenant, username=user.hex, email=f"{user.hex}@example.test",
                password_hash="fixture", display_name="Member", role="member"))
        await db.flush()
        # One assistant both members may use, and one colleague it hands work to.
        assistant = Agent(id=uuid4(), tenant_id=tenant, owner_user_id=member, creator_id=member, name="Assistant")
        child = Agent(id=uuid4(), tenant_id=tenant, owner_user_id=member, creator_id=member, name="周报助手")
        db.add_all([assistant, child])
        await db.flush()
        db.add(AgentPermission(agent_id=assistant.id, tenant_id=tenant, scope_type="user", scope_id=colleague_member))
        await db.commit()
    return tenant, member, colleague_member, assistant.id, child.id


def _client(user, tenant, app_user_sessionmaker):
    app = FastAPI()
    app.include_router(router, prefix="/api")

    async def request_db():
        async with tenant_scoped_session(tenant, session_factory=app_user_sessionmaker) as db:
            yield db

    app.dependency_overrides[get_db] = request_db
    token = create_access_token(str(user), "member", str(tenant))
    return httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://inhand.test",
        headers={"Authorization": f"Bearer {token}"})


def _task(world, *, status, root_user, session, prompt="", task_type="delegation", minutes=0):
    tenant, _member, _other, assistant, child = world
    return RuntimeTask(
        tenant_id=tenant, task_type=task_type, status=status, parent_agent_id=assistant, child_agent_id=child,
        child_agent_name="周报助手", prompt=prompt, root_user_id=root_user, root_session_id=str(session),
        delegation_chain_json=[str(assistant)], created_at=NOW + timedelta(minutes=minutes),
    )


async def _read(client, agent, session, **params):
    response = await client.get(f"/api/agents/{agent}/runtime-tasks", params={
        "task_type": "delegation", "root_session_id": str(session), "status": IN_HAND, **params})
    assert response.status_code == 200, response.text
    return response.json()


async def test_requester_reads_each_task_in_hand_with_colleague_and_label(owner_sessionmaker, app_user_sessionmaker, world):
    tenant, member, _other, assistant, child = world
    session, other_session, child_session = uuid4(), uuid4(), uuid4()
    long_line = "整理第三季度所有客户的回款情况并按区域汇总成一张表，" * 4 + "再标出逾期客户"
    handed = _task(world, status="suspended", root_user=member, session=session, prompt="\n  写本周销售周报  \n第二行不显示", minutes=1)
    handed.child_session_id = child_session.hex  # stored compact; the view gives the canonical id the sidebar uses
    async with owner_sessionmaker() as db:
        db.add_all([
            handed,
            _task(world, status="running", root_user=member, session=session, prompt=long_line, minutes=2),
            _task(world, status="pending", root_user=member, session=session, prompt="", minutes=3),
            _task(world, status="resumable", root_user=member, session=session, prompt="复核合同付款条款", minutes=4),
            # Not in hand: settled work, and a task of another conversation of the same member.
            _task(world, status="completed", root_user=member, session=session, prompt="已完成的一件"),
            _task(world, status="failed", root_user=member, session=session, prompt="失败的一件"),
            _task(world, status="killed", root_user=member, session=session, prompt="停掉的一件"),
            _task(world, status="running", root_user=member, session=other_session, prompt="另一场对话里的一件"),
            # Not a delegation: never listed under task_type=delegation.
            _task(world, status="running", root_user=member, session=session, prompt="心跳", task_type="heartbeat"),
        ])
        await db.commit()

    async with _client(member, tenant, app_user_sessionmaker) as client:
        views = await _read(client, assistant, session)
        assert sorted(view["status"] for view in views) == ["pending", "resumable", "running", "suspended"]
        by_status = {view["status"]: view for view in views}
        assert all(view["child_agent_id"] == str(child) and view["child_agent_name"] == "周报助手" for view in views)
        assert by_status["suspended"]["label"] == "写本周销售周报"
        assert by_status["suspended"]["child_session_id"] == str(child_session)
        assert by_status["running"]["child_session_id"] is None
        assert by_status["resumable"]["label"] == "复核合同付款条款"
        assert by_status["pending"]["label"] is None
        assert len(by_status["running"]["label"]) == 60 and by_status["running"]["label"].endswith("…")
        assert long_line.startswith(by_status["running"]["label"][:-1])

        # A single status still works as before.
        assert [view["status"] for view in await _read(client, assistant, session, status="running")] == ["running"]


async def test_another_member_with_access_to_the_agent_gets_none_of_the_tasks(owner_sessionmaker, app_user_sessionmaker, world):
    tenant, member, colleague_member, assistant, _child = world
    session = uuid4()
    async with owner_sessionmaker() as db:
        # Same agent, and even the very same root session id: the root user is what separates the two members.
        db.add_all([
            _task(world, status="running", root_user=member, session=session, prompt="成员甲交代的一件"),
            _task(world, status="running", root_user=colleague_member, session=session, prompt="成员乙交代的一件", minutes=1),
        ])
        await db.commit()

    async with _client(colleague_member, tenant, app_user_sessionmaker) as client:
        views = await _read(client, assistant, session)
        assert [view["label"] for view in views] == ["成员乙交代的一件"]
        everything = (await client.get(f"/api/agents/{assistant}/runtime-tasks", params={"task_type": "delegation"})).json()
        assert [view["label"] for view in everything] == ["成员乙交代的一件"]

    async with _client(member, tenant, app_user_sessionmaker) as client:
        assert [view["label"] for view in await _read(client, assistant, session)] == ["成员甲交代的一件"]


async def test_newer_tasks_of_other_conversations_do_not_push_this_conversations_tasks_out(
        owner_sessionmaker, app_user_sessionmaker, world):
    """The bar asks for 50. A member's other conversations can hold more, newer tasks in hand (a stuck suspended task
    stays in hand for weeks); the conversation's own older tasks must still be listed."""
    tenant, member, _other, assistant, _child = world
    session, busy_session = uuid4(), uuid4()
    async with owner_sessionmaker() as db:
        db.add_all([_task(world, status="suspended", root_user=member, session=session, prompt="这场对话的一件")]
            + [_task(world, status="suspended", root_user=member, session=busy_session, prompt=f"别处第 {index} 件",
                minutes=index + 1) for index in range(60)])
        await db.commit()

    async with _client(member, tenant, app_user_sessionmaker) as client:
        assert [view["label"] for view in await _read(client, assistant, session, limit=50)] == ["这场对话的一件"]
        assert len(await _read(client, assistant, busy_session, limit=50)) == 50
