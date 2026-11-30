"""The 规则 page and the nav number agree: 确认 / 拒绝 are offered exactly on the rows the number counts."""

from datetime import datetime, timedelta, timezone
from uuid import uuid4

from fastapi import FastAPI
from httpx import ASGITransport, AsyncClient

from app.api import admin, enterprise
from app.core.security import create_access_token
from app.core.tenant_middleware import TenantMiddleware
from app.models.audit import ApprovalRequest
from app.models.user import User
from tests.services.test_session_input_control_v2 import _seed_session

# What _request_message_approval (local_agent_channel_service.py) writes for a paired computer's work.
LOCAL_AGENT_DETAILS = {
    "requested_by": "user",
    "reason": "Owner approval is required before dispatch to the trusted local runtime.",
    "reason_code": "local_agent_owner_approval",
    "origin": {"type": "local_agent_channel", "session_id": "session", "source": "web"},
    "attachment_count": 0,
}


async def test_nav_number_equals_the_rows_the_page_offers_buttons_for(
    owner_sessionmaker, app_user_sessionmaker, monkeypatch
):
    tenant, user, agent, _, _ = await _seed_session(owner_sessionmaker)
    foreign, foreign_user, foreign_agent, _, _ = await _seed_session(owner_sessionmaker)
    now = datetime.now(timezone.utc)
    deadline = timedelta(minutes=30)  # request_approval gives every new row this deadline
    waiting_ids, stale_ids = set(), set()
    async with owner_sessionmaker() as db:
        (await db.get(User, user)).role = "org_admin"
        (await db.get(User, foreign_user)).role = "org_admin"

        def row(company, bot, *, status="pending", action="review", details=None, created=None, expires=None, bucket=None):
            approval = ApprovalRequest(
                id=uuid4(), tenant_id=company, agent_id=bot, action_type=action, status=status, details=details or {},
                created_at=created or now, expires_at=expires,
            )
            db.add(approval)
            if bucket is not None:
                bucket.add(str(approval.id))

        # Waiting: a fresh row, and a paired computer's work inside its 30-minute deadline.
        row(tenant, agent, bucket=waiting_ids)
        row(tenant, agent, action="local_agent.execute", details=LOCAL_AGENT_DETAILS, expires=now + deadline, bucket=waiting_ids)
        # Run 51's two rows: pending, but past the deadline and far past the 7-day cap. A third one only past the deadline,
        # a fourth only past the age cap with no deadline.
        row(tenant, agent, action="workspace.command.escalation", created=now - timedelta(days=22),
            expires=now - timedelta(days=22) + deadline, bucket=stale_ids)
        row(tenant, agent, action="local_agent.execute", details=LOCAL_AGENT_DETAILS, created=now - timedelta(days=84),
            expires=now - timedelta(days=84) + deadline, bucket=stale_ids)
        row(tenant, agent, created=now - timedelta(minutes=45), expires=now - timedelta(minutes=15), bucket=stale_ids)
        row(tenant, agent, created=now - timedelta(days=8), bucket=stale_ids)
        # Not waiting for anyone: decided, a session tool permission (decided inside the session), another company.
        row(tenant, agent, status="approved")
        row(tenant, agent, details={"tool": "send", "origin": {"type": "agent_session"}})
        row(foreign, foreign_agent)
        await db.commit()

    monkeypatch.setattr("app.database.async_session", app_user_sessionmaker)
    app = FastAPI()
    app.add_middleware(TenantMiddleware)
    app.include_router(admin.router, prefix="/api")
    app.include_router(enterprise.router, prefix="/api")
    headers = {"Authorization": "Bearer " + create_access_token(str(user), "org_admin", str(tenant))}
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://fixture.local") as http:
        counts = await http.get("/api/admin/pending-counts", headers=headers)
        page = await http.get("/api/enterprise/approvals", headers=headers)
    assert counts.status_code == 200, counts.text
    assert page.status_code == 200, page.text
    rows = page.json()

    # The page offers 确认 / 拒绝 on a pending row that is not flagged expired.
    offered = {r["id"] for r in rows if r["status"] == "pending" and not r.get("expired")}
    assert offered == waiting_ids
    assert counts.json()["rules"] == len(offered) == 2
    # Every stale row stays listed as history, flagged, so nobody is invited to decide it.
    assert {r["id"] for r in rows if r.get("expired")} == stale_ids
    assert all(r["status"] == "pending" for r in rows if r.get("expired"))
    assert not any(r.get("expired") for r in rows if r["status"] != "pending")
    # The paired computer row carries the code the page turns into a Chinese sentence.
    local = next(r for r in rows if r["id"] in waiting_ids and r["action_type"] == "local_agent.execute")
    assert local["details"]["reason_code"] == "local_agent_owner_approval"
