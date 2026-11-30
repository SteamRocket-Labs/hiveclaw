import json
from uuid import uuid4

from app.models.agent import Agent
from app.scripts import storage_lifecycle as cli
from app.services.agent_asset_transaction import AgentAssetTransaction
from tests.integration.test_ai_asset_control_plane import _seed_principals


async def test_operator_cli_binds_finalized_journal_to_database_owner(tmp_path, owner_sessionmaker):
    tenant, user = await _seed_principals(owner_sessionmaker)
    agent_id = uuid4()
    async with owner_sessionmaker() as db:
        db.add(
            Agent(
                id=agent_id,
                tenant_id=tenant,
                creator_id=user,
                owner_user_id=user,
                name="Storage test",
                role_description="Storage test",
                status="idle",
            )
        )
        await db.commit()
    root = tmp_path / "agents"
    for identity in (agent_id, uuid4()):
        with AgentAssetTransaction(root / str(identity), operation="memory_update", rollback_window_seconds=0) as tx:
            tx.stage_text("memory/facts.md", "original")
            tx.commit()

    async def run(*args):
        return await cli._run(cli.build_parser().parse_args(["--data-root", str(root), *args]))

    async def apply(command, mark, *extra):
        return await run(
            command,
            "--apply",
            "--manifest",
            mark["artifact_path"],
            "--manifest-sha256",
            mark["manifest_sha256"],
            "--confirm",
            *extra,
        )

    mark = await run("backfill", "--dry-run")
    assert [r["agent_id"] for r in mark["candidates"]] == [str(agent_id)]
    assert [r["reason"] for r in mark["holds"]] == ["agent_tenant_authority_missing"]
    assert (await apply("backfill", mark))["processed_count"] == 1
    gc = await run("gc", "--dry-run")
    assert [r["tenant_id"] for r in gc["candidates"]] == [str(tenant)]
    assert (await apply("gc", gc))["processed_count"] == 1
    assert (await run("sweep", "--dry-run"))["candidate_count"] == 0
    assert (await run("restore", "--apply", "--run-id", gc["run_id"], "--confirm"))["processed_count"] == 1
    gc = await run("gc", "--dry-run")
    assert (await apply("gc", gc, "--grace-hours", "0"))["processed_count"] == 1
    sweep = await run("sweep", "--dry-run")
    assert (await apply("sweep", sweep))["processed_count"] == 1
    journal = json.loads((root / gc["candidates"][0]["journal_path"]).read_bytes())
    assert journal["payload_state"] == "deleted" and journal["tenant_authority_receipt"]["tenant_id"] == str(tenant)
    assert (root / str(agent_id) / "memory/facts.md").read_text() == "original"
