"""A colleague's own approval list flags a pending row nobody can decide any more, as the company console's list does.

v3 w4 (wait, item 3): 我的助理 › 设置 › 规则 showed 「待处理审批 (1)」 while the company console's number was 0. The page counted every
`status == "pending"` row of GET /agents/{id}/approvals, which returned no `expired` flag (GET /enterprise/approvals has one), so
run 51's leftover rows (22 and 84 days old, past their deadline) counted as work waiting for the member.
"""

from datetime import datetime, timedelta, timezone
from uuid import uuid4

from fastapi import FastAPI
from httpx import ASGITransport, AsyncClient

from app.api import admin, agents
from app.core.security import create_access_token
from app.core.tenant_middleware import TenantMiddleware
from app.models.agent import AgentPermission
from app.models.audit import ApprovalRequest
from app.models.user import User
from tests.services.test_session_input_control_v2 import _seed_session


def _app(app_user_sessionmaker, monkeypatch):
    monkeypatch.setattr("app.database.async_session", app_user_sessionmaker)
    app = FastAPI()
    app.add_middleware(TenantMiddleware)
    app.include_router(admin.router, prefix="/api")
    app.include_router(agents.router, prefix="/api")
    return app


async def _seed_rows(owner_sessionmaker, tenant, agent):
    now = datetime.now(timezone.utc)
    deadline = timedelta(minutes=30)  # request_approval gives every new row this deadline
    waiting, stale, decided = set(), set(), set()

    def row(db, bucket, *, status="pending", action="review", created=None, expires=None, tool=None):
        approval = ApprovalRequest(
            id=uuid4(), tenant_id=tenant, agent_id=agent, action_type=action, status=status, details={},
            created_at=created or now, expires_at=expires, tool_name=tool,
        )
        db.add(approval)
        bucket.add(str(approval.id))

    async with owner_sessionmaker() as db:
        # Waiting: a fresh row, and a tool row past its 30-minute deadline but inside the 7-day cap (a decision on it is still
        # honoured: 拒绝 tells the conversation, 确认 makes the assistant ask again).
        row(db, waiting)
        row(db, waiting, action="run_command", tool="run_command", created=now - timedelta(minutes=45), expires=now - timedelta(minutes=15))
        # Run 51's leftovers: pending, but past the deadline and far past the 7-day cap; a plain row only past its deadline;
        # a row only past the age cap.
        row(db, stale, action="workspace.command.escalation", created=now - timedelta(days=22), expires=now - timedelta(days=22) + deadline)
        row(db, stale, action="local_agent.execute", created=now - timedelta(days=84), expires=now - timedelta(days=84) + deadline)
        row(db, stale, created=now - timedelta(minutes=45), expires=now - timedelta(minutes=15))
        row(db, stale, created=now - timedelta(days=8))
        # Decided rows are history, not expired.
        row(db, decided, status="approved")
        row(db, decided, status="rejected")
        await db.commit()
    return waiting, stale, decided


async def test_the_colleague_list_flags_the_pending_rows_nobody_can_decide(owner_sessionmaker, app_user_sessionmaker, monkeypatch):
    # The seeded user created the colleague, so they are its owner (a plain member), as 我的助理's owner is in the lab.
    tenant, user, agent, _, _ = await _seed_session(owner_sessionmaker)
    waiting, stale, decided = await _seed_rows(owner_sessionmaker, tenant, agent)
    headers = {"Authorization": "Bearer " + create_access_token(str(user), "member", str(tenant))}
    async with AsyncClient(transport=ASGITransport(app=_app(app_user_sessionmaker, monkeypatch)), base_url="http://fixture.local") as http:
        listed = await http.get(f"/api/agents/{agent}/approvals", headers=headers)
    assert listed.status_code == 200, listed.text
    rows = listed.json()

    assert {r["id"] for r in rows} == waiting | stale | decided
    # What the page asks the person to decide: pending and not flagged expired.
    assert {r["id"] for r in rows if r["status"] == "pending" and not r["expired"]} == waiting
    # Every stale row stays listed as history, flagged, so nobody is invited to decide it.
    assert {r["id"] for r in rows if r["expired"]} == stale
    assert all(r["status"] == "pending" for r in rows if r["expired"])
    assert not any(r["expired"] for r in rows if r["status"] != "pending")


async def test_the_colleague_list_agrees_with_the_company_console_number(owner_sessionmaker, app_user_sessionmaker, monkeypatch):
    tenant, user, agent, _, _ = await _seed_session(owner_sessionmaker)
    waiting, _stale, _decided = await _seed_rows(owner_sessionmaker, tenant, agent)
    async with owner_sessionmaker() as db:
        (await db.get(User, user)).role = "org_admin"
        await db.commit()
    headers = {"Authorization": "Bearer " + create_access_token(str(user), "org_admin", str(tenant))}
    async with AsyncClient(transport=ASGITransport(app=_app(app_user_sessionmaker, monkeypatch)), base_url="http://fixture.local") as http:
        counts = await http.get("/api/admin/pending-counts", headers=headers)
        listed = await http.get(f"/api/agents/{agent}/approvals", headers=headers)
    assert counts.status_code == 200 and listed.status_code == 200, (counts.text, listed.text)
    offered = {r["id"] for r in listed.json() if r["status"] == "pending" and not r["expired"]}
    assert offered == waiting
    assert counts.json()["rules"] == len(offered) == 2


async def _grant_manage(owner_sessionmaker, tenant, agent):
    """A plain member with a delegated `manage` grant on the agent: not its owner, not an administrator."""
    manager = uuid4()
    async with owner_sessionmaker() as db:
        db.add(User(id=manager, tenant_id=tenant, username=f"manager-{manager.hex[:8]}", email=f"{manager.hex[:8]}@manager.test",
                    display_name="Delegated manager", role="member", password_hash="x"))
        await db.flush()
        db.add(AgentPermission(agent_id=agent, tenant_id=tenant, scope_type="user", scope_id=manager, access_level="manage"))
        await db.commit()
    return manager


async def test_the_colleague_list_says_which_rows_this_caller_can_decide(owner_sessionmaker, app_user_sessionmaker, monkeypatch):
    # v3 w4 round 2: a delegated manage grant lets a member read this list, but resolve_approval answers 400 to anyone who is not the
    # owner or an administrator (can_resolve_approval). Each row says whether this caller can decide it, by that same function.
    tenant, owner, agent, _, _ = await _seed_session(owner_sessionmaker)
    waiting, stale, decided = await _seed_rows(owner_sessionmaker, tenant, agent)
    manager = await _grant_manage(owner_sessionmaker, tenant, agent)
    owner_headers = {"Authorization": "Bearer " + create_access_token(str(owner), "member", str(tenant))}
    manager_headers = {"Authorization": "Bearer " + create_access_token(str(manager), "member", str(tenant))}
    async with AsyncClient(transport=ASGITransport(app=_app(app_user_sessionmaker, monkeypatch)), base_url="http://fixture.local") as http:
        as_owner = await http.get(f"/api/agents/{agent}/approvals", headers=owner_headers)
        as_manager = await http.get(f"/api/agents/{agent}/approvals", headers=manager_headers)
    assert as_owner.status_code == 200 and as_manager.status_code == 200, (as_owner.text, as_manager.text)

    # The owner can decide exactly the rows that still wait; a row nobody can decide any more, or one already decided, is not theirs to decide.
    assert {r["id"] for r in as_owner.json() if r["can_decide"]} == waiting
    assert {r["id"] for r in as_owner.json()} == waiting | stale | decided
    # The delegated manager sees the same rows, flagged not decidable by them: nothing to count, no 批准 / 拒绝 to offer.
    assert {r["id"] for r in as_manager.json()} == waiting | stale | decided
    assert not any(r["can_decide"] for r in as_manager.json())
    assert {r["id"] for r in as_manager.json() if r["status"] == "pending" and not r["expired"]} == waiting
