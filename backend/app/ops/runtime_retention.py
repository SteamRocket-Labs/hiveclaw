"""Preview or prune acknowledged, historical session-event transport copies."""

import argparse
import asyncio
import json

from sqlalchemy import delete, text

from app.database import async_session, enter_rls_bypass
from app.models.session_v2 import SessionEventOutbox


CUTOFF_SQL = "SELECT CURRENT_TIMESTAMP - make_interval(days => :days) AS cutoff"

# Live broadcasts may look up an envelope again while its run is unfinished.
# Workflow replay and HR provisioning retries reuse the original run ID.
# History replays the transcript itself, including events with no associated run.
CANDIDATES_FROM_SQL = """FROM public.session_event_outbox AS o
    JOIN public.chat_transcript_events AS e ON e.id = o.event_id
    LEFT JOIN public.runtime_tasks AS t ON t.id = e.run_id
    CROSS JOIN bounds
    WHERE o.status = 'published'
      AND o.created_at < bounds.cutoff
      AND o.published_at < bounds.cutoff
      AND (e.run_id IS NULL OR (
          t.task_type NOT IN ('workflow', 'hr_provisioning')
          AND t.status IN ('completed', 'failed', 'killed', 'skipped')
          AND t.completed_at < bounds.cutoff
      ))"""

PREVIEW_SQL = f"""WITH bounds AS ({CUTOFF_SQL}), eligible AS (
    SELECT o.created_at
    {CANDIDATES_FROM_SQL}
), summary AS (
    SELECT count(*) AS eligible_rows, min(created_at) AS oldest_created_at,
           max(created_at) AS newest_created_at FROM eligible
)
SELECT 'session_event_outbox' AS table_name, 'prune_published' AS policy, summary.*,
       CASE WHEN eligible_rows = 0 THEN 0
            WHEN c.reltuples > 0 THEN
                round(eligible_rows * pg_total_relation_size(c.oid)::numeric / c.reltuples::numeric)::bigint
       END AS estimated_bytes
FROM summary, pg_catalog.pg_class AS c
WHERE c.oid = 'public.session_event_outbox'::regclass
UNION ALL
SELECT table_name, 'retain', 0, NULL, NULL, 0
FROM (VALUES ('runtime_tasks'), ('runtime_budget_runs'), ('runtime_terminal_boundary_outbox'),
             ('invocation_spans'), ('agent_activity_logs')) AS retained(table_name)
ORDER BY table_name"""


async def run_retention(*, older_than_days: int, batch_size: int, execute: bool) -> None:
    async with async_session() as db, enter_rls_bypass(db, reason="operator runtime retention") as scoped:
        if not execute:
            await scoped.execute(text("SET TRANSACTION READ ONLY"))
            rows = await scoped.execute(text(PREVIEW_SQL), {"days": older_than_days})
            for row in rows.mappings():
                print(json.dumps(dict(row), default=str))
            return

        cutoff = await scoped.scalar(text(CUTOFF_SQL), {"days": older_than_days})
        after_id = None
        total = 0
        while True:
            seek = "AND o.id > :after_id" if after_id is not None else ""
            batch = (
                text(f"""WITH bounds AS (SELECT CAST(:cutoff AS timestamptz) AS cutoff)
                SELECT o.id
                {CANDIDATES_FROM_SQL}
                {seek}
                ORDER BY o.id LIMIT :batch_size FOR UPDATE OF o""")
                .columns(SessionEventOutbox.id)
                .cte("batch")
            )
            statement = (
                delete(SessionEventOutbox).where(SessionEventOutbox.id == batch.c.id).returning(SessionEventOutbox.id)
            )
            params = {"cutoff": cutoff, "after_id": after_id, "batch_size": batch_size}
            ids = (await scoped.scalars(statement, params)).all()
            await scoped.commit()
            total += len(ids)
            print(
                json.dumps({"table_name": "session_event_outbox", "deleted": len(ids), "total_deleted": total}),
                flush=True,
            )
            if len(ids) < batch_size:
                return
            after_id = max(ids)


def _positive_int(value: str) -> int:
    number = int(value)
    if number < 1:
        raise argparse.ArgumentTypeError("must be a positive integer")
    return number


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__, allow_abbrev=False)
    parser.add_argument(
        "--older-than-days",
        type=_positive_int,
        required=True,
        help="minimum age in days for creation, acknowledgement and run completion",
    )
    parser.add_argument("--batch-size", type=_positive_int, default=5000, help="rows per transaction (default 5000)")
    parser.add_argument("--execute", action="store_true", help="delete the eligible rows in committed batches")
    asyncio.run(run_retention(**vars(parser.parse_args())))


if __name__ == "__main__":
    main()
