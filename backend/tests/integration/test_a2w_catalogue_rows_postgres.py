"""The G0 query shape must preserve every row, including malformed ID cases."""

from pathlib import Path
from datetime import datetime, timezone
import uuid

import pytest
from sqlalchemy import text

from app.database import tenant_scoped_session
from app.models.invocation_span import InvocationSpan
from tests.integration.test_r12a_source_graph_work_postgres import (
    _graph, _source, native_workspace,  # noqa: F401
)

pytestmark = pytest.mark.usefixtures("migrated_pg_url")
LEGACY_SQL = Path(__file__).with_name("fixtures") / "a2w_catalogue_0c902.sql"


async def assert_catalogue_rows(db, tenant, dependencies, monkeypatch, *, fixture):
    import json
    import time
    from sqlalchemy import text
    from tests.integration._a2w_volume import catalogue_sql

    current, parameters = await catalogue_sql(db, tenant, dependencies, monkeypatch)
    legacy = LEGACY_SQL.read_text()
    # One PostgreSQL snapshot, JSONB equality and EXCEPT ALL preserve both
    # complete payloads and duplicates without hashing large model snapshots.
    # P3 item 1 (2026-12-03): sealed model requests are not re-hashed on every read. A sealed model result now
    # travels as its input_bindings, never as the whole request snapshot, so both sides compare every column of a
    # model result and its input_bindings, and leave the request snapshot itself out. Where the bindings record
    # incomplete dependency coverage (recovery) the whole snapshot still travels, and both sides compare it too.
    statement = f"""WITH old_rows AS MATERIALIZED (SELECT kind, id, CASE WHEN kind = 'session_model_result'
            THEN (CASE WHEN fields #> '{{model_request_snapshot_json,input_bindings,dependency_coverage}}'
                = jsonb_build_object('complete', false) THEN fields ELSE fields - 'model_request_snapshot_json' END)
                || jsonb_build_object('input_bindings', fields #> '{{model_request_snapshot_json,input_bindings}}')
            ELSE fields END AS fields FROM ({legacy}) legacy),
        new_rows AS MATERIALIZED (SELECT kind, id, CASE WHEN kind = 'session_model_result'
            THEN (CASE WHEN fields #> '{{input_bindings,dependency_coverage}}' = jsonb_build_object('complete', false)
                THEN fields ELSE fields - 'model_request_snapshot_json' END)
            ELSE fields END AS fields FROM ({current}) current_rows),
        difference AS (
            (SELECT * FROM old_rows EXCEPT ALL SELECT * FROM new_rows)
            UNION ALL (SELECT * FROM new_rows EXCEPT ALL SELECT * FROM old_rows)
        ) SELECT (SELECT count(*) FROM old_rows) AS old_count,
            (SELECT count(*) FROM new_rows) AS new_count, (SELECT count(*) FROM difference) AS differences,
            (SELECT count(*) FROM new_rows WHERE kind = 'session_model_result'
                AND fields ? 'model_request_snapshot_json') AS recovery_rows"""
    started = time.perf_counter()
    row = dict((await db.execute(text(statement), parameters)).one()._mapping)
    print("A2W_ROWSET", json.dumps({"fixture": fixture, **row,
        "seconds": round(time.perf_counter() - started, 4)}), flush=True)
    assert row["old_count"] > 0
    assert row["old_count"] == row["new_count"]
    assert row["differences"] == 0
    return row


async def test_r12a_catalogue_rows_and_text_uuid_semantics(
    native_workspace, owner_sessionmaker, app_user_sessionmaker, monkeypatch,  # noqa: F811
):
    n = native_workspace
    await _graph(n, 10, owner_sessionmaker, app_user_sessionmaker, monkeypatch)
    witness = uuid.uuid4()
    async with tenant_scoped_session(n.tenant, session_factory=owner_sessionmaker) as db:
        db.add(InvocationSpan(id=witness, tenant_id=n.tenant, agent_id=n.agent, user_id=n.user,
            runtime_task_id=n.run, session_id=str(n.session), trace_id=f"rowset-{witness}",
            span_id="unselected", span_type="rowset_witness", name="Unselected row-set witness",
            status="captured", started_at=datetime.now(timezone.utc),
            metadata_json={"purpose": "query row-set comparison"}))
        await db.commit()
    # Some sealed requests record incomplete dependency coverage, so the oracle compares recovery rows too.
    async with tenant_scoped_session(n.tenant, session_factory=owner_sessionmaker) as db:
        await db.execute(text("""UPDATE session_model_results SET model_request_snapshot_json = jsonb_set(
            model_request_snapshot_json, '{input_bindings,dependency_coverage}', jsonb_build_object('complete', false))
            WHERE id IN (SELECT id FROM session_model_results WHERE tenant_id = :tenant
                AND state IN ('sealed', 'round_committed') ORDER BY id LIMIT 3)"""), {"tenant": n.tenant})
        await db.commit()
    root = _source(n.receipts[-1])
    cases = [("r12a", None), ("kind-agnostic-canonical", ("unknown_kind", str(witness))),
        ("uppercase", ("unknown_kind", str(witness).upper())),
        ("compact", ("unknown_kind", witness.hex)), ("braced", ("unknown_kind", "{" + str(witness) + "}")),
        ("invalid", ("unknown_kind", "not-a-uuid")),
        ("team-composite", ("runtime_team_context", f"{n.agent}\n{n.session}\n{witness}")),
        ("team-uppercase", ("runtime_team_context", f"{n.agent}\n{n.session}\n{str(witness).upper()}")),
        ("team-extra-component", ("runtime_team_context", f"{n.agent}\n{n.session}\n{witness}\nextra"))]
    async with tenant_scoped_session(n.tenant, session_factory=app_user_sessionmaker) as db:
        for name, extra in cases:
            sources = [root] + ([{"source_kind": extra[0], "source_id": extra[1], "source_version": "unused"}]
                if extra else [])
            row = await assert_catalogue_rows(db, n.tenant, sources, monkeypatch, fixture=name)
            assert row["recovery_rows"] > 0, row
