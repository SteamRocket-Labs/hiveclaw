from uuid import uuid4

from sqlalchemy import select

from app.api import enterprise, tenants
from app.models.invitation_code import InvitationCode
from app.models.user import User
from tests.integration.admin_console import client_for, console_roles, headers  # noqa: F401


async def test_admin_controls_invitation_join_for_own_company(console_roles, owner_sessionmaker):  # noqa: F811
    roles = console_roles
    admin, other, member = map(headers, (roles.admin, roles.other, roles.member))
    path = "/api/enterprise/login-settings"
    enabled = {"invite_code_join_enabled": True}
    paused = {"invite_code_join_enabled": False}
    async with client_for(enterprise.router, tenants.router) as api:
        default = await api.get(path, headers=admin)
        assert default.status_code == 200 and default.json() == enabled, default.text
        for auth, target in ((member, {}), (other, {"tenant_id": str(roles.admin.tenant_id)})):
            assert (await api.get(path, headers=auth, params=target)).status_code == 403
            assert (await api.put(path, headers=auth, params=target, json=paused)).status_code == 403
        issued = await api.post("/api/enterprise/invitation-codes", headers=admin, json={"count": 1, "max_uses": 1})
        assert issued.status_code == 200, issued.text
        code = issued.json()["codes"][0]
        async with owner_sessionmaker() as db:
            newcomer = User(username=uuid4().hex, email=f"{uuid4()}@example.test", display_name="New member",
                            password_hash="local", role="member")
            db.add(newcomer)
            await db.commit()
        tenantless = headers(newcomer)
        assert (await api.put(path, headers=admin, json=paused)).json() == paused
        assert (await api.get(path, headers=admin)).json() == paused
        assert (await api.get(path, headers=other)).json() == enabled
        join = "/api/tenants/join"
        invitation = {"invitation_code": code}
        denied = await api.post(join, headers=tenantless, json=invitation)
        assert denied.status_code == 403, denied.text
        async with owner_sessionmaker() as db:
            assert await db.scalar(select(InvitationCode.used_count).where(InvitationCode.code == code)) == 0
            assert (await db.get(User, newcomer.id)).tenant_id is None
        assert (await api.put(path, headers=admin, json=enabled)).json() == enabled
        joined = await api.post(join, headers=tenantless, json=invitation)
        assert joined.status_code == 200 and joined.json()["role"] == "member", joined.text
        assert joined.json()["tenant"]["id"] == str(roles.admin.tenant_id)
