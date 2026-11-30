"""Colleague settings > Rules > Company rules: what a member who may use the colleague can read."""

from app.api import external_capabilities, guard_policies, hooks
from app.models.agent import AgentPermission
from tests.integration.admin_console import client_for, console_roles, headers  # noqa: F401

REVIEWS = "/api/enterprise/external-capabilities/reviews"
CHECKS = "/api/enterprise/automatic-checks"


def _hook(name, *, handler="declarative:policy", mode="deny", layer="company", reason="", matcher="write_file"):
    return {
        "component_type": "hook", "local_name": name, "qualified_name": f"pack:{name}",
        "source_path": "checks.json", "content_sha256": "a" * 64,
        "runtime_projection": {"event": "PreToolUse", "handler": handler, "mode": mode,
                               "matcher": {"matcher": matcher, "layer": layer, "reason": reason}},
    }


async def _import_checks(api, admin, plugin, components):
    review = await api.post(REVIEWS, headers=admin, json={
        "source_format": "cc_plugin", "source_uri": f"fixture:{plugin}", "plugin_name": plugin,
        "components": components})
    assert review.status_code == 200, review.text
    snapshot = await api.post(f"{REVIEWS}/{review.json()['id']}/approve", headers=admin)
    assert snapshot.status_code == 200, snapshot.text
    return [row["id"] for row in snapshot.json()["hook_registrations"]]


async def _set_guardrails(api, admin, *, zone, egress):
    current = await api.get("/api/guard-policies", headers=admin)
    assert current.status_code == 200, current.text
    saved = await api.put("/api/guard-policies", headers=admin, json={
        "expected_version": current.json()["version"],
        "zone_guard": {"tool_rules": zone}, "egress_guard": {"tool_rules": egress}})
    assert saved.status_code == 200, saved.text


async def test_member_who_may_use_the_colleague_reads_company_rules_without_internals(
    console_roles, owner_sessionmaker,  # noqa: F811
):
    roles = console_roles
    admin, member, other = map(headers, (roles.admin, roles.member, roles.other))
    rules = f"/api/agents/{roles.agent}/company-rules"
    async with client_for(external_capabilities.router, guard_policies.router, hooks.router) as api:
        # Nothing is set: an empty list, not an error.
        assert (await api.get(rules, headers=admin)).json() == []

        await _set_guardrails(
            api, admin,
            zone=[
                {"rule_id": "control_plane_default", "tools": ["*"], "decision": "require_approval",
                 "reason": "Company approval is required for every action"},
                {"rule_id": "x-1", "tools": ["send_feishu_message"], "decision": "deny",
                 "reason": "外发内容不能有身份证号", "argument_equals": {"channel": "ops"}},
                {"rule_id": "x-2", "tools": ["read_file"], "decision": "allow", "reason": "Reading is fine"},
            ],
            egress=[{"rule_id": "control_plane_default", "tools": ["*"], "decision": "deny",
                     "reason": "Company approval is required for outbound actions"}],
        )
        pending_id, command_id, managed_id, linked_id, slug_id = await _import_checks(api, admin, "reports", [
            _hook("Approval for reports", reason="Only reviewed reports may be saved."),
            _hook("External script", handler="command", reason="Runs a script"),
            _hook("Managed policy", layer="managed", reason="Managed only"),
            _hook("Ask before sharing", mode="ask", reason="See https://wiki.example.test/sharing for details"),
            # The importer's local name can be a tool-style slug; members must never see it.
            _hook("hook:PreToolUse:Write|Edit:0"),
        ])
        # Only an approved check is in force; listing it does not need the admin to approve the others.
        for check_id in (pending_id, linked_id, slug_id):
            assert (await api.post(f"{CHECKS}/{check_id}/approve", headers=admin)).status_code == 200

        # Another company has its own rules; none of them may show up here.
        await _set_guardrails(api, other, zone=[{"rule_id": "o-1", "tools": ["*"], "decision": "deny",
                                                 "reason": "Other company secret rule"}], egress=[])
        [other_check] = await _import_checks(api, other, "elsewhere", [_hook("Other company check")])
        assert (await api.post(f"{CHECKS}/{other_check}/approve", headers=other)).status_code == 200

        # A member of the same company who may not use the colleague is refused.
        assert (await api.get(rules, headers=member)).status_code == 403
        async with owner_sessionmaker() as db:
            db.add(AgentPermission(agent_id=roles.agent, tenant_id=roles.admin.tenant_id,
                                   scope_type="user", scope_id=roles.member.id, access_level="use"))
            await db.commit()

        for who in (member, admin):
            response = await api.get(rules, headers=who)
            assert response.status_code == 200, response.text
            lines = response.json()
            # Action guardrails first, in lane order; checks imported in one go share a timestamp, so sort them.
            assert lines[:3] == [
                {"name": "所有操作", "description": "每一步都要先经过公司批准。"},
                {"name": "外发内容不能有身份证号", "description": "命中时会拦下操作。"},
                {"name": "对外发送的操作", "description": "发到公司以外的消息、文件和命令一律拦下。"},
            ]
            # v3 w2: a check is named by the admin-written reason, never by the importer's component name
            # (review finding: component names can be tool-style slugs); no reason reads 公司自动检查.
            assert sorted(lines[3:], key=lambda line: (line["name"], line["description"])) == [
                {"name": "Only reviewed reports may be saved.", "description": "命中时会拦下操作。"},
                {"name": "公司自动检查", "description": "命中时会拦下操作。"},
                {"name": "公司自动检查", "description": "命中时要先经过确认。"},
            ]
        text = (await api.get(rules, headers=member)).text
        for internal in ("write_file", "send_feishu_message", '"channel"', "wiki.example", "control_plane",
                         "Other company", "External script", "Runs a script", "Managed policy", "Managed only",
                         "Approval for reports", "Ask before sharing", "PreToolUse", "Write|Edit",
                         pending_id, linked_id, slug_id):
            assert internal not in text

        # Turning a check off removes it from the colleague's list.
        assert (await api.post(f"{CHECKS}/{pending_id}/disable", headers=admin)).status_code == 200
        assert "Only reviewed reports may be saved." not in (await api.get(rules, headers=member)).text

        # The other company's administrator cannot read this colleague's rules at all.
        assert (await api.get(rules, headers=other)).status_code in (403, 404)
