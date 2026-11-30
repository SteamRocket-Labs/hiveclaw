"""The 规则 page and the nav number agree: 确认 / 拒绝 are offered exactly on the rows the number counts."""

from datetime import datetime, timedelta, timezone
from types import SimpleNamespace
from uuid import uuid4

from fastapi import FastAPI
from httpx import ASGITransport, AsyncClient

from app.api import admin, enterprise
from app.core.security import create_access_token
from app.core.tenant_middleware import TenantMiddleware
from app.models.agent import Agent
from app.models.audit import ApprovalRequest
from app.models.organization_identity import BusinessTeam, BusinessTeamMembership
from app.models.security_audit import ResourcePermission
from app.models.user import User
from app.services.command_escalation_service import build_command_escalation_request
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


def _page_app(app_user_sessionmaker, monkeypatch):
    monkeypatch.setattr("app.database.async_session", app_user_sessionmaker)
    app = FastAPI()
    app.add_middleware(TenantMiddleware)
    app.include_router(admin.router, prefix="/api")
    app.include_router(enterprise.router, prefix="/api")
    return app


def _escalation_row(company, bot, requester, **kwargs):
    """A command escalation exactly as request_command_escalation stores it: tool run_command, the builder's details."""
    action_type, details = build_command_escalation_request("ls -la", "list the folder", requested_by=requester, session_id="s1")
    return ApprovalRequest(id=uuid4(), tenant_id=company, agent_id=bot, action_type=action_type, details=details,
        tool_name="run_command", status="pending", **kwargs)


async def test_a_tool_row_past_its_deadline_is_still_waiting(owner_sessionmaker, app_user_sessionmaker, monkeypatch):
    # v3 w3: resolve_approval keeps a tool row under 7 days out of auto-rejection (拒绝 tells the conversation, 确认 makes the
    # assistant ask again), so a decision on it is still honoured: it is counted and offered like a fresh row.
    tenant, user, agent, _, _ = await _seed_session(owner_sessionmaker)
    now = datetime.now(timezone.utc)
    async with owner_sessionmaker() as db:
        (await db.get(User, user)).role = "org_admin"
        late_tool = _escalation_row(tenant, agent, user, created_at=now - timedelta(minutes=45), expires_at=now - timedelta(minutes=15))
        old_tool = _escalation_row(tenant, agent, user, created_at=now - timedelta(days=8), expires_at=now - timedelta(days=8) + timedelta(minutes=30))
        late_plain = ApprovalRequest(id=uuid4(), tenant_id=tenant, agent_id=agent, action_type="review", status="pending", details={},
            created_at=now - timedelta(minutes=45), expires_at=now - timedelta(minutes=15))
        db.add_all([late_tool, old_tool, late_plain])
        await db.commit()
        late_tool_id, old_tool_id, late_plain_id = str(late_tool.id), str(old_tool.id), str(late_plain.id)

    app = _page_app(app_user_sessionmaker, monkeypatch)
    headers = {"Authorization": "Bearer " + create_access_token(str(user), "org_admin", str(tenant))}
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://fixture.local") as http:
        counts = await http.get("/api/admin/pending-counts", headers=headers)
        page = await http.get("/api/enterprise/approvals", headers=headers)
    assert counts.status_code == 200 and page.status_code == 200, (counts.text, page.text)
    rows = {r["id"]: r for r in page.json()}

    assert rows[late_tool_id]["expired"] is False
    assert rows[late_tool_id]["tool_name"] == "run_command"
    # The page needs the deadline to tell the person that confirming now makes the assistant ask again.
    assert rows[late_tool_id]["expires_at"] is not None
    # A tool row past the 7-day cap, and a row with no tool past its deadline, are still history.
    assert rows[old_tool_id]["expired"] is True
    assert rows[late_plain_id]["expired"] is True
    offered = {i for i, r in rows.items() if r["status"] == "pending" and not r["expired"]}
    assert offered == {late_tool_id}
    assert counts.json()["rules"] == len(offered) == 1


async def _team_lead_page(owner_sessionmaker, tenant, owner, agent, rows):
    """A team lead with a live grant on each given row, shaped as grant_approval_reviewer writes it (same actions and conditions).

    The expiry differs on purpose: the endpoint sets expires_at to the approval's own deadline and refuses a row already past it,
    and permission_effect_applies rejects an expired grant, so a real lead stops seeing a row once its deadline passes. These
    grants last a day so the lead's list can be compared with the admin's on rows that are already past their deadline.
    """
    lead, team = uuid4(), uuid4()
    async with owner_sessionmaker() as db:
        db.add(User(id=lead, tenant_id=tenant, username=f"lead-{lead.hex}", email=f"{lead.hex}@lead.test",
            display_name="Team Lead", password_hash="synthetic", role="member"))
        db.add(BusinessTeam(id=team, tenant_id=tenant, name="Delivery", status="active", created_by_user_id=owner))
        await db.flush()
        db.add(BusinessTeamMembership(id=uuid4(), tenant_id=tenant, business_team_id=team, user_id=lead, role="lead", status="active"))
        (await db.get(Agent, agent)).home_business_team_id = team
        for row in rows:
            db.add(row)
        await db.flush()
        for row in rows:
            db.add(ResourcePermission(id=uuid4(), tenant_id=tenant, principal_type="user", principal_id=lead,
                resource_type="agent", resource_id=agent, actions=[row.action_type], effect="allow",
                conditions={"approval_id": str(row.id), "approval_owner_scope": f"{owner}:0"},
                expires_at=datetime.now(timezone.utc) + timedelta(days=1), created_by_user_id=owner))
        await db.commit()
    return lead, team


async def test_a_team_lead_sees_what_the_admin_sees(owner_sessionmaker, app_user_sessionmaker, monkeypatch):
    # v3 w3: the team-lead list computed the flag on a projection that carries neither expires_at nor consumed_at, so a
    # team lead was offered 确认 on a row the admin sees as expired; pressing it auto-rejected the row.
    tenant, user, agent, _, _ = await _seed_session(owner_sessionmaker)
    now = datetime.now(timezone.utc)

    def plain(**kwargs):
        return ApprovalRequest(id=uuid4(), tenant_id=tenant, agent_id=agent, status="pending", details=dict(LOCAL_AGENT_DETAILS),
            action_type="local_agent.execute", **kwargs)

    fresh = plain(created_at=now, expires_at=now + timedelta(minutes=30))
    late = plain(created_at=now - timedelta(minutes=45), expires_at=now - timedelta(minutes=15))
    consumed = plain(created_at=now, expires_at=now + timedelta(minutes=30), consumed_at=now)
    late_tool = _escalation_row(tenant, agent, user, created_at=now - timedelta(minutes=45), expires_at=now - timedelta(minutes=15))
    lead, _ = await _team_lead_page(owner_sessionmaker, tenant, user, agent, [fresh, late, consumed, late_tool])
    async with owner_sessionmaker() as db:
        (await db.get(User, user)).role = "org_admin"
        await db.commit()

    app = _page_app(app_user_sessionmaker, monkeypatch)
    admin_headers = {"Authorization": "Bearer " + create_access_token(str(user), "org_admin", str(tenant))}
    lead_headers = {"Authorization": "Bearer " + create_access_token(str(lead), "member", str(tenant))}
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://fixture.local") as http:
        admin_page = await http.get("/api/enterprise/approvals", headers=admin_headers)
        lead_page = await http.get("/api/enterprise/approvals", headers=lead_headers)
    assert admin_page.status_code == 200 and lead_page.status_code == 200, (admin_page.text, lead_page.text)
    by_admin = {r["id"]: r for r in admin_page.json()}
    by_lead = {r["id"]: r for r in lead_page.json()}

    ids = {str(row.id) for row in (fresh, late, consumed, late_tool)}
    assert set(by_lead) == set(by_admin) == ids
    # The same rows are flagged for both, and the flagged ones are exactly the past-deadline non-tool row and the consumed one.
    assert {i: r["expired"] for i, r in by_lead.items()} == {i: r["expired"] for i, r in by_admin.items()}
    assert {i for i, r in by_lead.items() if r["expired"]} == {str(late.id), str(consumed.id)}
    # The lead gets the deadline of a tool row too, which the page turns into the "will ask again" line.
    assert by_lead[str(late_tool.id)]["expires_at"] is not None


async def test_a_team_lead_gets_the_code_for_the_paired_computer_sentence(owner_sessionmaker, app_user_sessionmaker, monkeypatch):
    # v3 w3: the projection kept only a few detail keys, dropped reason_code, and left the English audit sentence on the card.
    tenant, user, agent, _, _ = await _seed_session(owner_sessionmaker)
    now = datetime.now(timezone.utc)
    row = ApprovalRequest(id=uuid4(), tenant_id=tenant, agent_id=agent, status="pending", action_type="local_agent.execute",
        details={**LOCAL_AGENT_DETAILS, "content_length": 12}, created_at=now, expires_at=now + timedelta(minutes=30))
    lead, _ = await _team_lead_page(owner_sessionmaker, tenant, user, agent, [row])

    app = _page_app(app_user_sessionmaker, monkeypatch)
    headers = {"Authorization": "Bearer " + create_access_token(str(lead), "member", str(tenant))}
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://fixture.local") as http:
        page = await http.get("/api/enterprise/approvals", headers=headers)
    assert page.status_code == 200, page.text
    [listed] = page.json()
    assert listed["id"] == str(row.id)
    assert listed["details"]["reason_code"] == "local_agent_owner_approval"
    # Nothing else about the request leaks through the projection.
    assert "content_length" not in listed["details"] and "origin" not in listed["details"]


async def test_the_paired_computer_approval_row_carries_reason_code(owner_sessionmaker, monkeypatch):
    # v3 w3: the tests above seed reason_code by hand; this one goes through the writer, so reverting its reason_code line fails.
    from app.services.local_agent_channel_service import _request_message_approval

    async def no_notify(*args, **kwargs):
        return None

    monkeypatch.setattr("app.services.notification_service.send_notification", no_notify)
    tenant, user, agent, session_id, _ = await _seed_session(owner_sessionmaker)
    message = SimpleNamespace(id=uuid4(), tenant_id=tenant, source_agent_id=agent, sender_user_id=user, owner_user_id=user,
        session_id=session_id, request_hash="hash", replay_key="key", attachments_json=[], content="do the work",
        approval_id=None, status="queued")
    policy = SimpleNamespace(capability="local_agent.execute", conditions={}, source_policies=())
    async with owner_sessionmaker() as db:
        await _request_message_approval(db, message=message, source="web", policy=policy, snapshot_hash="snapshot")
        await db.commit()

    assert message.status == "waiting_approval"
    async with owner_sessionmaker() as db:
        stored = await db.get(ApprovalRequest, message.approval_id)
    assert stored.action_type == "local_agent.execute"
    assert stored.details["reason_code"] == "local_agent_owner_approval"
    # The audit sentence stays beside the code.
    assert stored.details["reason"] == "Owner approval is required before dispatch to the trusted local runtime."
