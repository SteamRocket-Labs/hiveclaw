from uuid import uuid4

from app.api import skills
from app.models.skill import Skill
from tests.integration.admin_console import client_for, console_roles, headers  # noqa: F401


async def test_admin_manages_only_own_skill_registry_and_files(console_roles, owner_sessionmaker):  # noqa: F811
    admin, member, other = map(headers, (console_roles.admin, console_roles.member, console_roles.other))
    folder = "release-" + uuid4().hex[:8]
    body = {"folder_name": folder, "name": "Release notes"}
    builtin = Skill(tenant_id=None, name=folder + "-builtin", folder_name=folder + "-builtin", is_builtin=True)
    async with owner_sessionmaker() as db:
        db.add(builtin)
        await db.commit()
    async with client_for(skills.router) as api:
        base = "/api/skills"
        assert (await api.post(base + "/", json=body, headers=member)).status_code == 403
        created = await api.post(base + "/", json=body, headers=admin)
        assert created.status_code == 200, created.text
        skill = base + "/" + created.json()["id"]
        assert (await api.put(skill, json={"description": "Company notes"}, headers=admin)).status_code == 200
        for method, kwargs in (("PUT", {"json": {"description": "Edited"}}), ("DELETE", {})):
            assert (await api.request(method, skill, headers=member, **kwargs)).status_code == 403
            assert (await api.request(method, skill, headers=other, **kwargs)).status_code == 404
            assert (await api.request(method, f"{base}/{builtin.id}", headers=admin, **kwargs)).status_code == 400
        path = folder + "/reference.md"
        write = {"path": path, "content": "Own company reference"}
        assert (await api.put(base + "/browse/write", json=write, headers=member)).status_code == 403
        assert (await api.put(base + "/browse/write", json=write, headers=admin)).json() == {"ok": True}
        assert (await api.get(base + "/browse/read", params={"path": path}, headers=other)).status_code == 404
        assert (await api.delete(base + "/browse/delete", params={"path": path}, headers=other)).status_code == 404
        assert (await api.put(base + "/browse/write", json={**write, "path": builtin.folder_name + "/SKILL.md"},
                              headers=admin)).status_code == 400
        assert (await api.get(base + "/browse/read", params={"path": path}, headers=admin)).json() == {
            "content": "Own company reference"}
        assert (await api.delete(base + "/browse/delete", params={"path": path}, headers=admin)).json() == {"ok": True}
        assert (await api.delete(skill, headers=admin)).json() == {"ok": True}


async def test_skill_page_credential_settings_are_tenant_scoped(console_roles, monkeypatch):  # noqa: F811
    admin, member, other = map(headers, (console_roles.admin, console_roles.member, console_roles.other))
    monkeypatch.setattr(skills, "_GITHUB_TOKEN_ENV", "platform-fixture-only")
    monkeypatch.setenv("CLAWHUB_API_KEY", "platform-fixture-only")
    path = "/api/skills/settings/token"
    async with client_for(skills.router) as api:
        assert (await api.get(path, headers=member)).status_code == 403
        data = {"github_token": "tenant-fixture-only", "clawhub_key": "catalog-fixture-only"}
        assert (await api.put(path, json=data, headers=member)).status_code == 403
        empty = await api.get(path, headers=other)
        assert empty.status_code == 200, empty.text
        assert not empty.json()["configured"] and not empty.json()["clawhub_configured"], empty.text
        assert (await api.put(path, json=data, headers=admin)).json() == {"ok": True}
        configured = await api.get(path, headers=admin)
        assert configured.json()["configured"] and configured.json()["clawhub_configured"]
        assert all(value not in configured.text for value in data.values())
        assert (await api.get(path, headers=other)).json() == empty.json()
