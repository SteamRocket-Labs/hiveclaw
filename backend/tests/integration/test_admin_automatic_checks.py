from datetime import datetime

from app.api import external_capabilities, hooks
from app.tools.governance import ToolGovernanceContext, _run_tenant_governance_hooks
from app.tools.governance_resolver import ToolGovernanceResolver
from tests.integration.admin_console import client_for, console_roles, headers  # noqa: F401


async def test_imported_rule_approval_controls_the_tool_boundary(console_roles):  # noqa: F811
    roles = console_roles
    admin, member, other = map(headers, (roles.admin, roles.member, roles.other))
    reviews = "/api/enterprise/external-capabilities/reviews"
    checks = "/api/enterprise/automatic-checks"
    components = []
    for name, handler, layer in [
        ("Approval for reports", "declarative:policy", "company"),
        ("External script", "command", "company"),
        ("Managed policy", "declarative:policy", "managed"),
    ]:
        components.append({
            "component_type": "hook", "local_name": name, "qualified_name": f"reports:{name}",
            "source_path": "checks.json", "content_sha256": "a" * 64,
            "runtime_projection": {"event": "PreToolUse", "handler": handler, "mode": "deny",
                                   "matcher": {"matcher": "write_file", "layer": layer,
                                               "reason": "Only reviewed reports may be saved."}},
        })
    async with client_for(external_capabilities.router, hooks.router) as api:
        review = await api.post(reviews, headers=admin, json={
            "source_format": "cc_plugin", "source_uri": "fixture:reports", "plugin_name": "reports",
            "components": components})
        assert review.status_code == 200, review.text
        snapshot = await api.post(f"{reviews}/{review.json()['id']}/approve", headers=admin)
        assert snapshot.status_code == 200, snapshot.text
        registrations = snapshot.json()["hook_registrations"]
        rule_id, command_id, managed_id = [r["id"] for r in registrations]
        assert all(r["status"] == "pending_approval" for r in registrations)
        listing = await api.get(checks, headers=admin)
        assert listing.status_code == 200, listing.text
        [rule] = listing.json()
        assert rule["id"] == rule_id and rule["name"] == "Approval for reports"
        assert rule["event"] == "PreToolUse" and rule["status"] == "pending_approval"
        assert rule["created_by"] == {"id": str(roles.admin.id), "name": roles.admin.display_name}
        assert datetime.fromisoformat(rule["created_at"]).utcoffset() is not None
        assert "Only reviewed reports may be saved." in rule["description"]
        assert len(rule["description"].splitlines()) == 1
        assert (await api.get(checks, headers=member)).status_code == 403
        assert (await api.get(checks, headers=other)).json() == []
        for action in ("approve", "disable"):
            assert (await api.post(f"{checks}/{rule_id}/{action}", headers=member)).status_code == 403
            assert (await api.post(f"{checks}/{rule_id}/{action}", headers=other)).status_code == 404
            for excluded in (command_id, managed_id):
                assert (await api.post(f"{checks}/{excluded}/{action}", headers=admin)).status_code == 404

        # Production caches hook rules for 15 s per worker; TTL 0 shows each change on the next call.
        deps = ToolGovernanceResolver(lookup_cache_ttl_seconds=0).build_dependencies()
        context = ToolGovernanceContext(agent_id=roles.agent, user_id=roles.member.id,
            tenant_id=str(roles.admin.tenant_id), tool_name="write_file", arguments={})
        assert await _run_tenant_governance_hooks(context, deps) is None
        for action, status in (("approve", "approved"), ("disable", "disabled"), ("approve", "approved")):
            response = await api.post(f"{checks}/{rule_id}/{action}", headers=admin)
            assert response.status_code == 200 and response.json() == {**rule, "status": status}, response.text
            verdict = await _run_tenant_governance_hooks(context, deps)
            if status == "approved":
                assert verdict and "Only reviewed reports may be saved." in verdict, verdict
            else:
                assert verdict is None
        revoked = await api.post(f"/api/enterprise/external-capabilities/snapshots/{snapshot.json()['id']}/revoke",
                                 headers=admin, json={"reason": "Withdraw this report extension"})
        assert revoked.status_code == 200, revoked.text
        assert (await api.get(checks, headers=admin)).json() == []
        assert (await api.post(f"{checks}/{rule_id}/approve", headers=admin)).status_code == 404
        assert await _run_tenant_governance_hooks(context, deps) is None
