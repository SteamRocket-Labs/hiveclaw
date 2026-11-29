-- Run inside BEGIN READ ONLY with psql -v days=N (positive whole days).
SET LOCAL app.current_tenant_id = 'BYPASS';
WITH bounds AS (SELECT CURRENT_TIMESTAMP - make_interval(days => :'days') AS cutoff), eligible AS (
    SELECT o.created_at
    FROM public.session_event_outbox AS o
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
      ))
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
ORDER BY table_name;
