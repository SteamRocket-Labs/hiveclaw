"""Navigation counts follow pending work in the signed-in administrator's tenant."""

from datetime import datetime, timedelta, timezone
from uuid import uuid4

from fastapi import FastAPI
from httpx import ASGITransport, AsyncClient

from app.api import admin
from app.core.security import create_access_token
from app.core.tenant_middleware import TenantMiddleware
from app.models.agent import Agent
from app.models.audit import ApprovalRequest
from app.models.company_knowledge import CompanyKnowledgeProposal
from app.models.external_capability import (
    ExternalCapabilityReview, ExternalCapabilitySnapshot, ExternalExtensionHookRegistration,
)
from app.models.invitation_code import InvitationCode
from app.models import knowledge as _knowledge  # noqa: F401  (proposal foreign key target when run alone)
from app.models.user import User
from tests.services.test_session_input_control_v2 import _seed_session


async def test_admin_counts_only_current_company_work(owner_sessionmaker, app_user_sessionmaker, monkeypatch):
    tenant, user, agent, _, _ = await _seed_session(owner_sessionmaker)
    foreign, foreign_user, foreign_agent, _, _ = await _seed_session(owner_sessionmaker)
    member = uuid4()
    async with owner_sessionmaker() as db:
        (await db.get(User, user)).role = "org_admin"
        (await db.get(User, foreign_user)).role = "org_admin"
        db.add(User(id=member, tenant_id=tenant, role="member", username=member.hex,
                    email=f"{member.hex}@test.invalid", password_hash="fixture", display_name="Member"))
        for company, actor, bot in [(tenant, user, agent), (foreign, foreign_user, foreign_agent)]:
            for used, active, role in [(1, True, "member"), (3, True, "member"), (0, False, "member"),
                                       (0, True, "org_admin")]:
                db.add(InvitationCode(tenant_id=company, code=uuid4().hex, used_count=used,
                                      max_uses=3, is_active=active, granted_role=role))
            for status in ("submitted", "in_review", "draft", "changes_requested", "approved"):
                db.add(CompanyKnowledgeProposal(tenant_id=company, idempotency_key=uuid4().hex,
                    proposal_kind="personal_promotion", status=status, proposed_content_hash="a" * 64,
                    proposed_namespace="company", proposed_sensitivity="PL1_public", created_by_type="user",
                    created_by_id=actor, accountable_user_id=actor))
            for status in ("review_required", "approved", "rejected", "blocked"):
                review = ExternalCapabilityReview(id=uuid4(), tenant_id=company, normalized_name="Skill",
                    source_format="skill", source_uri="fixture", source_hash=uuid4().hex, status=status)
                db.add(review)
                if status == "approved":
                    await db.flush()
                    for snapshot_status in ("approved", "revoked"):
                        snapshot = ExternalCapabilitySnapshot(tenant_id=company, review_id=review.id,
                            snapshot_key=uuid4().hex, source_format=review.source_format, source_uri=review.source_uri,
                            source_hash=review.source_hash, normalized_name=review.normalized_name,
                            admission_class="admin_scoped", status=snapshot_status)
                        db.add(snapshot)
                        await db.flush()
                        # The 规则 page lists company declarative rules only; a managed rule stays uncounted.
                        for layer in ("company", "managed"):
                            db.add(ExternalExtensionHookRegistration(tenant_id=company, snapshot_id=snapshot.id,
                                qualified_name=f"check-{layer}", event="PreToolUse", handler="declarative:policy",
                                mode="deny", matcher_json={"matcher": "write_file", "layer": layer, "reason": "r"}))
            # A deactivated member who still owns a colleague needs a handover; one owning nothing does not.
            leaver, idle = uuid4(), uuid4()
            for person in (leaver, idle):
                db.add(User(id=person, tenant_id=company, role="member", username=person.hex, is_active=False,
                            email=f"{person.hex}@test.invalid", password_hash="fixture", display_name="Former"))
            await db.flush()
            colleague = await db.get(Agent, bot)
            colleague.owner_user_id = leaver
            colleague.deactivated_at = datetime.now(timezone.utc)
            colleague.deactivation_reason = "retirement_pending"
            expired = datetime.now(timezone.utc) - timedelta(seconds=1)
            for status, details, deadline in [
                ("pending", {}, None), ("approved", {}, None), ("pending", {}, expired),
                ("pending", {"tool": "send", "origin": {"type": "agent_session"}}, None),
            ]:
                db.add(ApprovalRequest(tenant_id=company, agent_id=bot, action_type="review",
                                       status=status, details=details, expires_at=deadline))
        # A second live review makes the two tenants distinguishable.
        db.add(ExternalCapabilityReview(tenant_id=foreign, normalized_name="Another skill", source_format="skill",
                                        source_uri="another", source_hash=uuid4().hex, status="review_required"))
        await db.commit()

    monkeypatch.setattr("app.database.async_session", app_user_sessionmaker)
    app = FastAPI()
    app.add_middleware(TenantMiddleware)
    app.include_router(admin.router, prefix="/api")
    path = "/api/admin/pending-counts"
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://fixture.local") as http:
        def headers(actor, role, company):
            return {"Authorization": "Bearer " + create_access_token(str(actor), role, str(company))}

        own = await http.get(path, headers=headers(user, "org_admin", tenant))
        assert own.status_code == 200, own.text
        # Open invitation codes are seeded above and must not count as waiting work (design §12).
        # v3 review 11-29: each count equals what its console page lists; members is the handover,
        # digital_employees the retirement recovery list, knowledge adds approved (awaiting publish).
        assert own.json() == {"members": 1, "digital_employees": 1, "connections": 1, "knowledge": 3, "rules": 2}
        other = await http.get(path, headers=headers(foreign_user, "org_admin", foreign))
        assert other.status_code == 200 and other.json() == {**own.json(), "connections": 2}
        denied = await http.get(path, headers=headers(member, "member", tenant))
        assert denied.status_code == 403, denied.text
        cross = await http.get(path, params={"tenant_id": str(foreign)}, headers=headers(user, "org_admin", tenant))
        assert cross.status_code == 403, cross.text
