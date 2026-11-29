from datetime import UTC, datetime, timedelta
from decimal import Decimal
import json
import os
from pathlib import Path
import subprocess
import sys
from uuid import uuid4

import pytest
from sqlalchemy import event, insert, select, text

from app.api.chat_sessions import get_session_transcript
from app.models.activity_log import AgentActivityLog
from app.models.audit import ApprovalRequest, AuditLog, ChatMessage
from app.models.chat_session import ChatSession
from app.models.chat_transcript_event import ChatTranscriptEvent
from app.models.invocation_span import InvocationSpan
from app.models.runtime_budget import RuntimeBudgetEvent, RuntimeBudgetRun
from app.models.runtime_task import RuntimeTask
from app.models.runtime_terminal_boundary_outbox import RuntimeTerminalBoundaryOutbox
from app.models.session_v2 import SessionEventOutbox
from app.models.user import User
from app.services.execution_receipts import canonical_payload_hash
from app.services.session_event_contract import serialize_session_event
from tests.services.test_runtime_terminal_boundary_outbox import _seed_terminal_task


BACKEND = Path(__file__).resolve().parents[2]
TABLES = (
    RuntimeTask,
    RuntimeBudgetRun,
    RuntimeTerminalBoundaryOutbox,
    InvocationSpan,
    SessionEventOutbox,
    AgentActivityLog,
)
PROTECTED = (ChatSession, ChatMessage, ChatTranscriptEvent, ApprovalRequest, RuntimeBudgetEvent, AuditLog)
OLD = datetime(2001, 1, 1, tzinfo=UTC)
DAYS = 3650  # Leave contemporary rows from other integration fixtures outside this test's window.


async def _seed(factory, terminal_status):
    who = await _seed_terminal_task(factory, tenant_name="Retention")
    now = datetime.now(UTC)
    eligible = {}
    async with factory() as db:
        finished = await db.get(RuntimeTask, who.task_id)
        active = RuntimeTask(task_type="heartbeat", status="running", created_at=OLD)
        recent = RuntimeTask(task_type="heartbeat", status="completed", completed_at=now, created_at=now)
        workflow = RuntimeTask(task_type="workflow", status="completed", completed_at=OLD, created_at=OLD)
        provision = RuntimeTask(task_type="hr_provisioning", status="failed", completed_at=OLD, created_at=OLD)
        for task in (active, recent, workflow, provision):
            task.tenant_id, task.parent_agent_id, task.parent_session_id = (
                who.tenant_id,
                who.agent_id,
                str(who.session_id),
            )
        finished.status, finished.created_at, finished.completed_at = terminal_status, OLD, OLD
        db.add_all([active, recent, workflow, provision])
        await db.flush()
        for task, day, budget_status, delivery in (
            (finished, OLD, "completed", "delivered"),
            (active, OLD, "active", "pending"),
            (recent, now, "completed", "delivered"),
        ):
            budget = RuntimeBudgetRun(
                tenant_id=who.tenant_id,
                root_run_kind="runtime_task",
                root_run_key=str(task.id),
                root_runtime_task_id=task.id,
                status=budget_status,
                created_at=day,
            )
            db.add(budget)
            await db.flush()
            task.budget_run_id = budget.id
            db.add_all(
                [
                    RuntimeBudgetEvent(
                        tenant_id=who.tenant_id,
                        budget_run_id=budget.id,
                        runtime_task_id=task.id,
                        event_type="usage",
                        amounts_json={"tokens": 11},
                    ),
                    RuntimeTerminalBoundaryOutbox(
                        id=uuid4(),
                        tenant_id=who.tenant_id,
                        runtime_task_id=task.id,
                        agent_id=who.agent_id,
                        session_id=str(who.session_id),
                        event_kind="turn_stop",
                        terminal_status="completed",
                        authority_ref="runtime_task",
                        authority_id=str(task.id),
                        binding_json={},
                        binding_sha256="a" * 64,
                        idempotency_key=task.id.hex * 2,
                        status=delivery,
                        created_at=day,
                        delivered_at=day if delivery == "delivered" else None,
                    ),
                    InvocationSpan(
                        tenant_id=who.tenant_id,
                        agent_id=who.agent_id,
                        runtime_task_id=task.id,
                        trace_id=str(task.id),
                        span_id="generation",
                        span_type="generation",
                        name="model",
                        status="running" if task is active else "ok",
                        started_at=day,
                        ended_at=None if task is active else day,
                        created_at=day,
                    ),
                    AgentActivityLog(
                        tenant_id=who.tenant_id,
                        agent_id=who.agent_id,
                        owner_user_id=who.user_id,
                        authority_state="owned",
                        action_type="heartbeat",
                        summary="Heartbeat check",
                        created_at=day,
                    ),
                ]
            )
        db.add_all(
            [
                ApprovalRequest(
                    tenant_id=who.tenant_id,
                    agent_id=who.agent_id,
                    execution_task_id=finished.id,
                    action_type="test",
                    status="pending",
                    created_at=OLD,
                ),
                AuditLog(tenant_id=who.tenant_id, user_id=who.user_id, action="test", created_at=OLD),
                ChatMessage(
                    tenant_id=who.tenant_id,
                    agent_id=who.agent_id,
                    user_id=who.user_id,
                    conversation_id=str(who.session_id),
                    role="assistant",
                    content="Saved reply",
                    created_at=OLD,
                ),
            ]
        )
        for seq, (run, status, created, ack, remove) in enumerate(
            (
                (finished, "published", OLD, OLD, True),
                (None, "published", OLD + timedelta(days=1), OLD + timedelta(days=1), True),
                (active, "published", OLD, OLD, False),
                (workflow, "published", OLD, OLD, False),
                (provision, "published", OLD, OLD, False),
                (recent, "published", OLD, OLD, False),
                (finished, "published", now, now, False),
                (finished, "published", OLD, now, False),
                (finished, "published", OLD, None, False),
                (finished, "pending", OLD, None, False),
                (finished, "publishing", OLD, None, False),
                (finished, "failed", OLD, None, False),
            ),
            1,
        ):
            row = ChatTranscriptEvent(
                tenant_id=who.tenant_id,
                agent_id=who.agent_id,
                session_id=who.session_id,
                run_id=run.id if run else None,
                sequence=seq,
                actor_type="assistant",
                event_type="assistant_message",
                content=f"Historical reply {seq}",
                created_at=created,
            )
            db.add(row)
            await db.flush()
            envelope = serialize_session_event(row, audience="user")
            outbox_id = uuid4()
            # Seed transport state directly, without waking the Redis publisher.
            await db.execute(
                insert(SessionEventOutbox.__table__).values(
                    id=outbox_id,
                    tenant_id=who.tenant_id,
                    session_id=who.session_id,
                    event_id=row.id,
                    sequence=seq,
                    envelope_json=envelope,
                    envelope_sha256=canonical_payload_hash(envelope),
                    status=status,
                    created_at=created,
                    published_at=ack,
                )
            )
            if remove:
                eligible[outbox_id] = created
        await db.commit()
    return who, eligible


async def _snapshot(factory, tenants):
    async with factory() as db:
        result = {}
        for model in (*TABLES, *PROTECTED):
            table = model.__table__
            rows = (await db.execute(select(table).where(table.c.tenant_id.in_(tenants)))).mappings()
            result[table.name] = {row["id"]: dict(row) for row in rows}
        return result


async def _history(factory, who):
    async with factory() as db:
        return await get_session_transcript(
            agent_id=who.agent_id,
            session_id=who.session_id,
            schema_version=2,
            operator_view=False,
            current_user=await db.get(User, who.user_id),
            db=db,
        )


def _cli(engine, *args):
    result = subprocess.run(
        [sys.executable, "-B", "-m", "app.ops.runtime_retention", "--older-than-days", str(DAYS), *args],
        cwd=BACKEND,
        text=True,
        capture_output=True,
        env={**os.environ, "DATABASE_URL": engine.url.render_as_string(hide_password=False)},
    )
    assert result.returncode == 0, result.stderr
    return [json.loads(line) for line in result.stdout.splitlines()]


async def test_retention_command_and_operator_sql(owner_sessionmaker, app_user_engine):
    first, eligible = await _seed(owner_sessionmaker, "completed")
    second, more = await _seed(owner_sessionmaker, "failed")
    eligible.update(more)
    tenants = (first.tenant_id, second.tenant_id)
    before = await _snapshot(owner_sessionmaker, tenants)
    history = await _history(owner_sessionmaker, first)
    assert len(history) == 12
    async with owner_sessionmaker() as db:
        await db.execute(text("ANALYZE public.session_event_outbox"))
        unit_size = await db.scalar(
            text(
                "SELECT pg_total_relation_size(oid)::numeric / reltuples::numeric "
                "FROM pg_class WHERE oid = 'public.session_event_outbox'::regclass"
            )
        )
        await db.commit()

    preview = _cli(app_user_engine)
    assert {r["table_name"] for r in preview} == {model.__tablename__ for model in TABLES}
    for row in preview:
        if row["table_name"] == "session_event_outbox":
            assert row["eligible_rows"] == len(eligible)
            assert datetime.fromisoformat(row["oldest_created_at"]) == min(eligible.values())
            assert datetime.fromisoformat(row["newest_created_at"]) == max(eligible.values())
            assert row["estimated_bytes"] == int(unit_size * len(eligible) + Decimal("0.5"))
        else:
            assert row["eligible_rows"] == row["estimated_bytes"] == 0
            assert row["oldest_created_at"] is row["newest_created_at"] is None

    sql = (BACKEND / "app/ops/runtime_retention_dry_run.sql").read_text()
    async with app_user_engine.connect() as conn:
        await conn.execute(text("SET TRANSACTION READ ONLY"))
        for statement in sql.replace(":'days'", ":days").split(";"):
            if statement.strip():
                rows = await conn.execute(text(statement), {"days": DAYS})
        standalone = [dict(r) for r in rows.mappings()]
        await conn.rollback()
    assert json.loads(json.dumps(standalone, default=str)) == preview
    assert await _snapshot(owner_sessionmaker, tenants) == before

    progress = _cli(app_user_engine, "--batch-size", "2", "--execute")
    assert [r["deleted"] for r in progress if r["deleted"]] == [2, 2]
    for row_id in eligible:
        del before["session_event_outbox"][row_id]
    assert await _snapshot(owner_sessionmaker, tenants) == before
    assert await _history(owner_sessionmaker, first) == history
    assert all(r["eligible_rows"] == 0 for r in _cli(app_user_engine))
    assert sum(r["deleted"] for r in _cli(app_user_engine, "--execute")) == 0


async def test_preview_runs_in_read_only_maintenance_transaction(app_user_engine, app_user_sessionmaker, monkeypatch):
    from app.ops import runtime_retention

    observed = []

    @event.listens_for(app_user_engine.sync_engine, "after_cursor_execute")
    def inspect_preview(conn, _cursor, statement, *_):
        if "pg_total_relation_size" in statement:
            probe = conn.connection.dbapi_connection.cursor()
            try:
                probe.execute(
                    "SELECT current_setting('transaction_read_only'), current_setting('app.current_tenant_id')"
                )
                observed.append(tuple(probe.fetchone()))
            finally:
                probe.close()

    monkeypatch.setattr(runtime_retention, "async_session", app_user_sessionmaker)
    await runtime_retention.run_retention(older_than_days=DAYS, batch_size=2, execute=False)
    assert observed == [("on", "BYPASS")]


async def test_committed_batch_survives_an_interruption(
    owner_sessionmaker, app_user_engine, app_user_sessionmaker, monkeypatch
):
    from app.ops import runtime_retention

    who, eligible = await _seed(owner_sessionmaker, "completed")
    attempts = 0

    @event.listens_for(app_user_engine.sync_engine, "before_cursor_execute")
    def interrupt_second_batch(_conn, _cursor, statement, *_):
        nonlocal attempts
        if "DELETE FROM" in statement and "session_event_outbox" in statement:
            attempts += 1
            if attempts == 2:
                raise InterruptedError("second batch interrupted")

    monkeypatch.setattr(runtime_retention, "async_session", app_user_sessionmaker)
    with pytest.raises(InterruptedError, match="second batch interrupted"):
        await runtime_retention.run_retention(older_than_days=DAYS, batch_size=1, execute=True)
    async with owner_sessionmaker() as db:
        surviving = (
            await db.scalars(
                select(SessionEventOutbox.id).where(
                    SessionEventOutbox.tenant_id == who.tenant_id, SessionEventOutbox.id.in_(eligible)
                )
            )
        ).all()
    assert surviving == [max(eligible)]
    assert sum(r["deleted"] for r in _cli(app_user_engine, "--execute")) == 1
