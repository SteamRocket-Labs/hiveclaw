"""Real PostgreSQL + RLS proof for MCP server employee chips and OAuth authorized agents."""

from __future__ import annotations

import uuid

import pytest

from app.database import pin_rls_tenant_context
from app.models.agent import Agent
from app.models.mcp_server import AgentMCPServerAssignment, MCPAccountGrant, MCPServer
from app.models.tenant import Tenant
from app.models.user import User
from app.services.mcp_server_service import get_mcp_oauth_status, list_tenant_servers

pytestmark = pytest.mark.usefixtures("migrated_pg_url")


@pytest.mark.asyncio
async def test_mcp_server_and_oauth_employee_lists_return_owner_name_and_exclude_local_agent(
    owner_sessionmaker,
    app_user_sessionmaker,
):
    suffix = uuid.uuid4().hex[:8]
    tenant_id = uuid.uuid4()
    alice_id = uuid.uuid4()
    bob_id = uuid.uuid4()
    own_assistant_id = uuid.uuid4()
    handed_over_id = uuid.uuid4()
    local_computer_id = uuid.uuid4()
    company_server_id = uuid.uuid4()
    personal_account_id = uuid.uuid4()

    async with owner_sessionmaker() as db:
        tenant = Tenant(id=tenant_id, name=f"MCP Names {suffix}", slug=f"mcp-names-{suffix}")
        db.add(tenant)
        await db.flush()

        alice = User(
            id=alice_id,
            tenant_id=tenant_id,
            username=f"alice-{suffix}",
            email=f"alice-{suffix}@mcpnames.test",
            display_name="张三",
            password_hash="synthetic",
            role="org_admin",
        )
        bob = User(
            id=bob_id,
            tenant_id=tenant_id,
            username=f"bob-{suffix}",
            email=f"bob-{suffix}@mcpnames.test",
            display_name="李四",
            password_hash="synthetic",
            role="member",
        )
        db.add_all([alice, bob])
        await db.flush()

        own_assistant = Agent(
            id=own_assistant_id,
            tenant_id=tenant_id,
            creator_id=alice_id,
            sponsor_user_id=alice_id,
            owner_user_id=alice_id,
            name="My Assistant",
            agent_type="native",
        )
        handed_over = Agent(
            id=handed_over_id,
            tenant_id=tenant_id,
            creator_id=alice_id,
            sponsor_user_id=alice_id,
            owner_user_id=bob_id,
            name="My Assistant",
            agent_type="native",
        )
        local_computer = Agent(
            id=local_computer_id,
            tenant_id=tenant_id,
            creator_id=alice_id,
            sponsor_user_id=alice_id,
            owner_user_id=alice_id,
            name="rocky243deMacBook-Pro.local",
            agent_type="local_agent",
        )
        company_server = MCPServer(
            id=company_server_id,
            tenant_id=tenant_id,
            server_key=f"deepwiki-{suffix}",
            name="DeepWiki",
            transport="sse",
            status="connected",
            auth_status="configured",
            config_json={"oauth": {"client_id": "cid"}},
        )
        db.add_all([own_assistant, handed_over, local_computer, company_server])
        await db.flush()

        personal_account = MCPServer(
            id=personal_account_id,
            tenant_id=tenant_id,
            parent_server_id=company_server_id,
            owner_user_id=alice_id,
            server_key=f"deepwiki-acct-{suffix}",
            name="DeepWiki Personal",
            transport="sse",
            status="connected",
            auth_status="configured",
            config_json={},
        )
        db.add(personal_account)
        await db.flush()

        db.add_all(
            [
                AgentMCPServerAssignment(
                    tenant_id=tenant_id,
                    agent_id=own_assistant_id,
                    mcp_server_id=company_server_id,
                    enabled=True,
                ),
                AgentMCPServerAssignment(
                    tenant_id=tenant_id,
                    agent_id=handed_over_id,
                    mcp_server_id=company_server_id,
                    enabled=True,
                ),
                AgentMCPServerAssignment(
                    tenant_id=tenant_id,
                    agent_id=local_computer_id,
                    mcp_server_id=company_server_id,
                    enabled=True,
                ),
                MCPAccountGrant(
                    tenant_id=tenant_id,
                    account_id=personal_account_id,
                    agent_id=own_assistant_id,
                    requester_user_id=alice_id,
                    granted_by_user_id=alice_id,
                    enabled=True,
                ),
                MCPAccountGrant(
                    tenant_id=tenant_id,
                    account_id=personal_account_id,
                    agent_id=local_computer_id,
                    requester_user_id=alice_id,
                    granted_by_user_id=alice_id,
                    enabled=True,
                ),
            ]
        )
        await db.commit()

    async with app_user_sessionmaker() as db:
        await pin_rls_tenant_context(db, tenant_id)

        servers = await list_tenant_servers(db, tenant_id)
        assert len(servers) == 1
        row = servers[0]
        assert row["agent_count"] == 2
        by_id = {agent["id"]: agent for agent in row["agents"]}
        assert set(by_id) == {str(own_assistant_id), str(handed_over_id)}
        assert str(local_computer_id) not in by_id
        assert by_id[str(own_assistant_id)]["owner_name"] == "张三"
        assert by_id[str(handed_over_id)]["owner_name"] == "李四"

        company_oauth = await get_mcp_oauth_status(db, tenant_id, company_server_id)
        company_by_id = {agent["id"]: agent for agent in company_oauth["authorized_agents"]}
        assert set(company_by_id) == {str(own_assistant_id), str(handed_over_id)}
        assert str(local_computer_id) not in company_by_id
        assert company_by_id[str(own_assistant_id)]["owner_name"] == "张三"
        assert company_by_id[str(handed_over_id)]["owner_name"] == "李四"

        personal_oauth = await get_mcp_oauth_status(db, tenant_id, personal_account_id)
        assert personal_oauth["authorized_agents"] == [
            {"id": str(own_assistant_id), "name": "My Assistant", "owner_name": "张三"}
        ]
