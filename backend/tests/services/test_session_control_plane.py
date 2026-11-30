from __future__ import annotations

from datetime import datetime, timezone
from types import SimpleNamespace
from uuid import uuid4

import pytest


def test_context_window_payload_extracts_latest_status_and_skipped_reason():
    import app.services.session_control_plane as service

    events = [
        SimpleNamespace(
            id=uuid4(),
            event_id=uuid4(),
            sequence=10,
            event_type="context_window_status",
            actor_type="system",
            role="system",
            content="",
            metadata_json={
                "active_context_tokens": 50,
                "auto_compact_scope_limit": 223000,
                "tokens_until_compaction": 222950,
                "cumulative_run_tokens": 1200000,
            },
            created_at=datetime(2026, 6, 24, tzinfo=timezone.utc),
        ),
        SimpleNamespace(
            id=uuid4(),
            event_id=uuid4(),
            sequence=11,
            event_type="compaction_skipped",
            actor_type="system",
            role="system",
            content="",
            metadata_json={
                "reason": "below_autocompact_threshold",
                "active_context_tokens": 50,
                "cumulative_run_tokens": 1200000,
            },
            created_at=datetime(2026, 6, 24, tzinfo=timezone.utc),
        ),
    ]

    payload = service._context_window_payload(events)

    assert payload["schema"] == "hive.ccplus.context_window.v1"
    assert payload["latest_status"]["active_context_tokens"] == 50
    assert payload["latest_skipped"]["reason"] == "below_autocompact_threshold"
    assert payload["latest_skipped"]["cumulative_run_tokens"] == 1200000
    assert payload["decision_count"] == 2


def test_provider_call_ledger_payload_extracts_latest_tokens_and_cache_metrics():
    import app.services.session_control_plane as service

    events = [
        SimpleNamespace(
            id=uuid4(),
            event_id=uuid4(),
            sequence=21,
            event_type="provider_call_ledger",
            actor_type="system",
            role="system",
            content="",
            metadata_json={
                "provider_prompt_ledger": {
                    "schema": "hive.ccplus.provider_prompt_ledger.v1",
                    "provider_call_id": "provider-call-1",
                    "projected_input_tokens": 81_000,
                    "projected_uncached_input_tokens": 80_000,
                    "tool_schema_tokens": 2_100,
                    "categories": [{"name": "tool_schemas", "tokens": 2_100}],
                },
                "cache_metrics": {
                    "cache_read_tokens": 0,
                    "cache_write_tokens": 400,
                    "uncached_input_tokens": 80_000,
                    "total_input_tokens": 81_000,
                    "cache_hit": False,
                    "cache_hit_rate": 0.0,
                },
                "tool_count": 147,
                "tool_call_count": 0,
            },
            created_at=datetime(2026, 7, 9, tzinfo=timezone.utc),
        )
    ]

    payload = service._provider_call_ledger_payload(events)

    assert payload["schema"] == "hive.ccplus.provider_call_ledger.v1"
    assert payload["call_count"] == 1
    assert payload["latest"]["provider_call_id"] == "provider-call-1"
    assert payload["latest"]["projected_input_tokens"] == 81_000
    assert payload["latest"]["projected_uncached_input_tokens"] == 80_000
    assert payload["latest"]["tool_schema_tokens"] == 2_100
    assert payload["latest"]["cache_read_tokens"] == 0
    assert payload["latest"]["cache_write_tokens"] == 400
    assert payload["latest"]["cache_hit_rate"] == 0.0
    assert payload["latest"]["tool_count"] == 147


def test_user_workbench_projection_removes_operator_only_ledgers_and_raw_task_evidence():
    from app.services.session_control_plane import project_session_workbench_for_audience

    payload = {
        "schema": "hive.ccplus.session_workbench.v1",
        "agent_id": "agent-1",
        "session": {"id": "session-1", "title": "Report"},
        "timeline": {
            "schema": "hive.ccplus.session_timeline.v1",
            "truth_source": "chat_transcript_events",
            "events": [
                {
                    "id": "event-1",
                    "sequence": 1,
                    "event_type": "tool_call",
                    "content": '{"arguments":{"api_token":"secret"}}',
                    "metadata": {"tool_call_id": "call-1", "arguments": {"api_token": "secret"}},
                }
            ],
        },
        "tool_calls": [{"tool_call_id": "call-1"}],
        "hooks": [{"span_id": "span-1"}],
        "provider_call_ledger": {"provider": "openai", "request_id": "request-1"},
        "prompt_manifest": {"system_prompt_hash": "hash-1"},
        "codex_optimization_ledger": {"compactions": 2},
        "agent_cycle_decision_matrix": {"raw": True},
        "runtime_reminder_candidates": [{"raw": True}],
        "runtime_tasks": [
            {
                "id": "task-1",
                "task_type": "subagent",
                "status": "running",
                "result_summary": "Researching",
                "trace_id": "trace-1",
                "token_usage": {"input": 100},
                "metadata": {"provider_request_id": "request-1", "api_token": "secret"},
            }
        ],
        "controls": {},
        "goals": [],
        "teams": [],
        "runtime_sections": {},
        "turn": {"truth_source": "chat_transcript_events", "event_count": 1},
    }

    user = project_session_workbench_for_audience(payload, audience="user")
    encoded = str(user)

    assert user["audience"] == "user"
    assert user["operator_details_available"] is True
    assert "tool_calls" not in user
    assert "hooks" not in user
    assert "provider_call_ledger" not in user
    assert "prompt_manifest" not in user
    assert "codex_optimization_ledger" not in user
    assert user["runtime_tasks"] == [
        {
            "id": "task-1",
            "task_type": "subagent",
            "status": "running",
            "user_status": "运行中",
            "result_summary": "Researching",
        }
    ]
    assert user["timeline"]["events"][0] == {
        "id": "event-1",
        "sequence": 1,
        "event_type": "tool_call",
        "user_summary": "Agent 正在执行一个步骤。",
    }
    assert "secret" not in encoded
    assert "request-1" not in encoded

    operator = project_session_workbench_for_audience(payload, audience="operator")
    assert operator["audience"] == "operator"
    assert operator["provider_call_ledger"]["request_id"] == "request-1"


def test_compaction_payloads_ignore_context_window_decision_events():
    import app.services.session_control_plane as service

    events = [
        SimpleNamespace(
            id=uuid4(),
            event_id=uuid4(),
            sequence=10,
            event_type="compaction_skipped",
            actor_type="system",
            role="system",
            content="",
            metadata_json={"reason": "below_autocompact_threshold"},
            created_at=datetime(2026, 6, 24, tzinfo=timezone.utc),
        ),
        SimpleNamespace(
            id=uuid4(),
            event_id=uuid4(),
            sequence=11,
            event_type="session_compact",
            actor_type="system",
            role="system",
            content="summary",
            metadata_json={"kind": "compaction"},
            created_at=datetime(2026, 6, 24, tzinfo=timezone.utc),
        ),
    ]

    payloads = service._compaction_payloads(events)

    assert len(payloads) == 1
    assert payloads[0]["event_type"] == "session_compact"


def test_active_run_event_refs_project_skill_and_mcp_calls_into_turn_envelope():
    import app.services.session_control_plane as service

    now = datetime(2026, 6, 24, tzinfo=timezone.utc)
    events = [
        SimpleNamespace(
            id=uuid4(),
            event_id=uuid4(),
            sequence=1,
            event_type="tool_call",
            actor_type="assistant",
            role="tool_call",
            content="",
            metadata_json={"tool_name": "load_skill", "args": {"name": "Incident Response"}},
            created_at=now,
        ),
        SimpleNamespace(
            id=uuid4(),
            event_id=uuid4(),
            sequence=2,
            event_type="tool_call",
            actor_type="assistant",
            role="tool_call",
            content="",
            metadata_json={"tool_name": "call_mcp_tool", "args": {"server": "docs", "tool_name": "search"}},
            created_at=now,
        ),
    ]
    active_run = {"id": "run-1", "metadata": {"skill_catalog_refs": ["skill:existing"]}}

    enriched = service._active_run_with_event_refs(active_run, events)

    assert enriched["metadata"]["skill_catalog_refs"] == ["skill:existing", "skill:Incident Response"]
    assert enriched["metadata"]["mcp_server_refs"] == ["mcp_server:docs"]
    assert enriched["metadata"]["active_tool_names"] == ["load_skill", "call_mcp_tool"]
    assert active_run["metadata"] == {"skill_catalog_refs": ["skill:existing"]}


@pytest.mark.asyncio
async def test_session_workbench_aggregates_turn_runtime_goal_and_team_state(monkeypatch):
    import app.services.session_control_plane as service

    agent_id = uuid4()
    session_id = uuid4()
    tenant_id = uuid4()
    user_id = uuid4()
    now = datetime(2026, 6, 24, tzinfo=timezone.utc)
    agent = SimpleNamespace(id=agent_id, tenant_id=tenant_id)
    session = SimpleNamespace(
        id=session_id,
        agent_id=agent_id,
        tenant_id=tenant_id,
        user_id=user_id,
        title="Launch sync",
        source_channel="web",
        session_kind="human_chat",
        actor_type="user",
        runtime_source="web_chat",
        visibility_scope="direct_user",
        listed_surface="chat",
        parent_session_id=None,
        root_session_id=session_id,
        runtime_task_id=None,
        created_at=now,
        last_message_at=now,
    )
    event = SimpleNamespace(
        id=uuid4(),
        event_id=uuid4(),
        sequence=1,
        event_type="user_message",
        actor_type="user",
        role="user",
        content="Ship it",
        metadata_json={"role": "user"},
        created_at=now,
    )
    task = SimpleNamespace(
        id=uuid4(),
        task_type="goal_continuation",
        status="completed",
        parent_agent_id=agent_id,
        child_agent_id=None,
        parent_session_id=str(session_id),
        child_session_id=None,
        trace_id="trace-1",
        created_at=now,
        started_at=now,
        completed_at=now,
        result_summary="done",
        token_usage={"total": 12},
        metadata_json={"source": "goal"},
    )
    goal = SimpleNamespace(
        id=uuid4(),
        agent_id=agent_id,
        chat_session_id=session_id,
        objective="Finish",
        status="active",
        token_budget=100,
        tokens_used=12,
        time_budget_seconds=None,
        continuation_count=1,
        max_continuation_turns=3,
        blocked_count=0,
        completion_summary=None,
        metadata_json={},
        created_at=now,
        updated_at=now,
        completed_at=None,
    )

    async def fake_load_events(db, *, agent, session, limit):
        assert limit == 50, "default workbench window is the slim 50-event tail"
        return [event], "t0_events_jsonl"

    async def fake_active_run(**_kwargs):
        return {
            "id": "run-1",
            "status": "running",
            "metadata": {
                "turn_id": "turn-1",
                "pending_user_messages": [{"content": "steer"}],
                "permission_profile": {
                    "mode": "default",
                    "approval_policy": "granular",
                    "sandbox": "workspace_write",
                    "default_decision": "escalate",
                },
                "context_policy": {
                    "schema": "hive.ccplus.context_policy.v1",
                    "model_window": 128000,
                    "tool_result_inline_limit": 50000,
                },
                "runtime_assembly_state": {
                    "schema": "hive.ccplus.runtime_assembly_state.v1",
                    "prompt_assembly_manifest": {
                        "schema": "hive.ccplus.prompt_assembly_manifest.v1",
                        "source_of_truth": "runtime_prompt_assembly",
                        "turn_id": "turn-1",
                        "session_id": str(session_id),
                        "context_budget": {"model_window": 128000},
                        "dynamic_sections": ["runtime_metadata_context"],
                        "actual_system_prompt_chars": 123,
                        "actual_dynamic_notice_chars": 45,
                    },
                },
            },
        }

    async def fake_session_index(*_args, **_kwargs):
        return {"schema": "hive.session_index.v1", "checkpoints": [{"turn_index": 1}]}

    async def fake_runtime_tasks(*_args, **_kwargs):
        return [task]

    async def fake_goals(*_args, **_kwargs):
        return [goal]

    async def fake_teams(*_args, **_kwargs):
        return [{"id": "team-1", "member_count": 2}]

    async def fake_approvals(*_args, **_kwargs):
        return []

    async def fake_branches(*_args, **_kwargs):
        return []

    async def fake_workflow_journals(*_args, **_kwargs):
        return {}

    monkeypatch.setattr(service, "_load_events", fake_load_events)
    monkeypatch.setattr(service, "get_active_web_chat_run", fake_active_run)
    monkeypatch.setattr(service, "read_session_index", fake_session_index)
    monkeypatch.setattr(service, "_list_runtime_tasks", fake_runtime_tasks)
    monkeypatch.setattr(service, "_list_goals", fake_goals)
    monkeypatch.setattr(service, "_list_teams", fake_teams)
    monkeypatch.setattr(service, "_list_pending_approvals", fake_approvals)
    monkeypatch.setattr(service, "_list_branches", fake_branches)
    monkeypatch.setattr(service, "_list_workflow_journals", fake_workflow_journals)

    result = await service.build_session_workbench(object(), agent=agent, session=session, include={"timeline"})

    assert result["schema"] == "hive.ccplus.session_workbench.v1"
    assert result["session"]["id"] == str(session_id)
    assert result["active_turn"] == {
        "session_id": str(session_id),
        "runtime_task_id": "run-1",
        "turn_id": "turn-1",
        "status": "running",
        "expected_turn_id": "turn-1",
        "pending_steer_count": 1,
    }
    assert result["timeline"]["truth_source"] == "t0_events_jsonl"
    assert result["timeline"]["events"][0]["content"] == "Ship it"
    assert result["turn"]["truth_source"] == "t0_events_jsonl"
    assert result["turn"]["event_count"] == 1
    assert result["turn"]["checkpoint_count"] == 1
    assert result["tool_calls"] == []
    assert result["approvals"] == []
    assert result["hooks"] == []
    assert result["compactions"] == []
    assert result["branches"] == []
    assert result["permission_profile"]["default_decision"] == "escalate"
    assert result["context_policy"]["model_window"] == 128000
    assert result["turn_envelope"]["schema"] == "hive.ccplus.turn_envelope.v1"
    assert result["turn_envelope"]["turn_id"] == "turn-1"
    assert result["turn_envelope"]["runtime_task_id"] == "run-1"
    assert result["turn_envelope"]["permission_profile"]["approval_policy"] == "granular"
    assert result["prompt_manifest"]["schema"] == "hive.ccplus.prompt_assembly_manifest.v1"
    assert result["prompt_manifest"]["source_of_truth"] == "runtime_prompt_assembly"
    assert result["prompt_manifest"]["turn_id"] == "turn-1"
    assert result["prompt_manifest"]["context_budget"]["model_window"] == 128000
    assert result["prompt_manifest"]["actual_system_prompt_chars"] == 123
    assert result["codex_optimization_ledger"]["schema"] == "hive.ccplus.codex_optimization_ledger.v1"
    assert result["codex_optimization_ledger"]["semantic_baseline"] == "freecode_cc"
    assert result["codex_optimization_ledger"]["codex_role"] == "additive_control_plane"
    assert result["agent_cycle_decision_matrix"]["schema"] == "hive.ccplus.agent_cycle_decision_matrix.v1"
    assert {item["subsystem"] for item in result["agent_cycle_decision_matrix"]["subsystems"]} >= {
        "compaction",
        "goal",
        "workflow",
        "subagent",
    }
    assert result["controls"]["can_start_turn"] is False
    assert result["controls"]["can_stop_active_run"] is True
    assert result["controls"]["expected_turn_id"] == "turn-1"
    assert result["runtime_tasks"][0]["task_type"] == "goal_continuation"
    assert result["goals"][0]["objective"] == "Finish"
    assert result["teams"][0]["id"] == "team-1"


@pytest.mark.asyncio
async def test_session_workbench_projects_background_completion_wake_state(monkeypatch):
    import app.services.session_control_plane as service

    agent_id = uuid4()
    session_id = uuid4()
    tenant_id = uuid4()
    now = datetime(2026, 6, 27, tzinfo=timezone.utc)
    team_task_id = uuid4()
    agent = SimpleNamespace(id=agent_id, tenant_id=tenant_id)
    session = SimpleNamespace(
        id=session_id,
        agent_id=agent_id,
        tenant_id=tenant_id,
        user_id=uuid4(),
        title="Background wake review",
        source_channel="web",
        session_kind="human_chat",
        actor_type="user",
        runtime_source="web_chat",
        visibility_scope="direct_user",
        listed_surface="chat",
        parent_session_id=None,
        root_session_id=session_id,
        runtime_task_id=None,
        created_at=now,
        last_message_at=now,
    )
    subagent_task = SimpleNamespace(
        id=uuid4(),
        task_type="subagent",
        status="completed",
        parent_agent_id=agent_id,
        child_agent_id=None,
        parent_session_id=str(session_id),
        child_session_id=str(uuid4()),
        trace_id="trace-subagent",
        created_at=now,
        started_at=now,
        completed_at=now,
        result_summary="critic finished review",
        token_usage={"total": 42},
        metadata_json={
            "subagent_name": "critic",
            "subagent_type": "critic",
            "return_contract": "background_completion_wake",
            "subagent_return_contract": {
                "schema": "hive.ccplus.subagent_return_contract.v1",
                "return_contract": "background_completion_wake",
                "normal_wait_path": "completion_wake",
                "fallback_tool": "check_subagent",
                "busy_poll_allowed": False,
            },
        },
    )
    workflow_task = SimpleNamespace(
        id=uuid4(),
        task_type="workflow",
        status="running",
        parent_agent_id=agent_id,
        child_agent_id=None,
        parent_session_id=str(session_id),
        child_session_id=str(uuid4()),
        trace_id="trace-workflow",
        created_at=now,
        started_at=now,
        completed_at=None,
        result_summary=None,
        token_usage={},
        metadata_json={"workflow_name": "Release checks"},
    )
    team_task = SimpleNamespace(
        id=team_task_id,
        task_type="team_member",
        status="completed",
        parent_agent_id=agent_id,
        child_agent_id=None,
        parent_session_id=str(session_id),
        child_session_id=str(uuid4()),
        trace_id="trace-team",
        created_at=now,
        started_at=now,
        completed_at=now,
        result_summary="team member raw runtime summary",
        token_usage={},
        metadata_json={},
    )
    foreground_turn = SimpleNamespace(
        id=uuid4(),
        task_type="web_chat_turn",
        status="completed",
        parent_agent_id=agent_id,
        child_agent_id=None,
        parent_session_id=str(session_id),
        child_session_id=None,
        trace_id="trace-turn",
        created_at=now,
        started_at=now,
        completed_at=now,
        result_summary="normal assistant turn",
        token_usage={},
        metadata_json={},
    )

    async def fake_load_events(db, *, agent, session, limit):
        return [], "t0_events_jsonl"

    async def fake_active_run(**_kwargs):
        return None

    async def fake_session_index(*_args, **_kwargs):
        return {"schema": "hive.session_index.v1", "checkpoints": []}

    async def fake_runtime_tasks(*_args, **_kwargs):
        return [subagent_task, workflow_task, team_task, foreground_turn]

    async def fake_goals(*_args, **_kwargs):
        return []

    async def fake_teams(*_args, **_kwargs):
        return [
            {
                "id": "team-1",
                "name": "Review Team",
                "status": "active",
                "members": [
                    {
                        "id": "member-1",
                        "member_name": "release critic",
                        "member_role": "Review release risk",
                        "chat_session_id": str(team_task.child_session_id),
                        "runtime_task_id": str(team_task_id),
                        "runtime_task_type": "team_member",
                        "status": "completed",
                        "summary": "team read model summary",
                        "t0_refs": ["session#event-1"],
                        "artifacts": [{"path": "workspace/release-review.md"}],
                    }
                ],
            }
        ]

    async def fake_approvals(*_args, **_kwargs):
        return []

    async def fake_branches(*_args, **_kwargs):
        return []

    async def fake_workflow_journals(*_args, **_kwargs):
        return {}

    monkeypatch.setattr(service, "_load_events", fake_load_events)
    monkeypatch.setattr(service, "get_active_web_chat_run", fake_active_run)
    monkeypatch.setattr(service, "read_session_index", fake_session_index)
    monkeypatch.setattr(service, "_list_runtime_tasks", fake_runtime_tasks)
    monkeypatch.setattr(service, "_list_goals", fake_goals)
    monkeypatch.setattr(service, "_list_teams", fake_teams)
    monkeypatch.setattr(service, "_list_pending_approvals", fake_approvals)
    monkeypatch.setattr(service, "_list_branches", fake_branches)
    monkeypatch.setattr(service, "_list_workflow_journals", fake_workflow_journals)

    result = await service.build_session_workbench(object(), agent=agent, session=session)

    assert result["completion_wake_policy"]["schema"] == "hive.ccplus.completion_wake_policy.v1"
    assert result["completion_wake_policy"]["truth_source"] == "runtime_tasks+agent_team_read_model+session_timeline"
    assert result["completion_wake_policy"]["delivery_order"] == [
        "session_event",
        "parent_agent_wake",
        "session_workbench",
        "notification",
    ]
    assert result["completion_wake_summary"] == {
        "total": 3,
        "pending": 0,
        "running": 1,
        "completed": 2,
        "failed": 0,
        "terminal": 2,
        "needs_parent_observation": 2,
    }
    assert [wake["kind"] for wake in result["completion_wakes"]] == ["team_member", "subagent", "workflow"]
    assert [wake["runtime_task_id"] for wake in result["completion_wakes"]].count(str(team_task_id)) == 1
    team_wake = result["completion_wakes"][0]
    assert team_wake["source"] == "agent_team_read_model"
    assert team_wake["summary"] == "team read model summary"
    assert team_wake["artifacts"] == [{"path": "workspace/release-review.md"}]
    assert team_wake["t0_refs"] == ["session#event-1"]
    assert result["completion_wakes"][1]["label"] == "critic"
    assert result["completion_wakes"][1]["return_contract"] == "background_completion_wake"
    assert result["completion_wakes"][1]["subagent_return_contract"]["normal_wait_path"] == "completion_wake"
    assert (
        result["completion_wakes"][1]["subagent_decision_entry"]["schema"] == "hive.ccplus.subagent_decision_entry.v1"
    )
    assert result["completion_wakes"][1]["required_user_action"] == "observe_result"
    assert result["completion_wakes"][2]["state"] == "running"
    reminder_candidates = result["runtime_reminder_candidates"]
    assert [candidate["kind"] for candidate in reminder_candidates] == [
        "runtime_reminder",
        "runtime_reminder",
        "runtime_reminder",
    ]
    assert {candidate["source"] for candidate in reminder_candidates} == {"completion_wake"}
    assert reminder_candidates[0]["ttl"] == "until_parent_observed"
    assert reminder_candidates[0]["priority"] == 90
    assert reminder_candidates[0]["consumed_at"] is None
    assert reminder_candidates[0]["candidate_ref"]["candidate_id"].startswith("runtime_reminder:completion_wake:")
    assert (
        result["runtime_sections"]["notifications"]["items"][0]["runtime_reminder_candidate"] == reminder_candidates[0]
    )


@pytest.mark.asyncio
async def test_runtime_sections_separate_agent_team_subagent_background_workflow(monkeypatch):
    import app.services.session_control_plane as service

    agent_id = uuid4()
    session_id = uuid4()
    tenant_id = uuid4()
    now = datetime(2026, 7, 2, tzinfo=timezone.utc)
    workflow_run_id = uuid4()
    agent = SimpleNamespace(id=agent_id, tenant_id=tenant_id)
    session = SimpleNamespace(
        id=session_id,
        agent_id=agent_id,
        tenant_id=tenant_id,
        user_id=uuid4(),
        title="Runtime taxonomy",
        source_channel="web",
        session_kind="human_chat",
        actor_type="user",
        runtime_source="web_chat",
        visibility_scope="direct_user",
        listed_surface="chat",
        parent_session_id=None,
        root_session_id=session_id,
        runtime_task_id=None,
        created_at=now,
        last_message_at=now,
    )
    subagent_task = SimpleNamespace(
        id=uuid4(),
        task_type="subagent",
        status="completed",
        parent_agent_id=agent_id,
        child_agent_id=None,
        parent_session_id=str(session_id),
        child_session_id=str(uuid4()),
        trace_id="trace-subagent",
        created_at=now,
        started_at=now,
        completed_at=now,
        result_summary="subagent done",
        token_usage={"total": 10},
        metadata_json={
            "subagent_name": "critic",
            "subagent_type": "critic",
            "return_contract": "background_completion_wake",
            "subagent_return_contract": {
                "schema": "hive.ccplus.subagent_return_contract.v1",
                "return_contract": "background_completion_wake",
                "normal_wait_path": "completion_wake",
                "fallback_tool": "check_subagent",
                "busy_poll_allowed": False,
            },
        },
    )
    peer_a2a_task = SimpleNamespace(
        id=uuid4(),
        task_type="delegation",
        status="failed",
        parent_agent_id=agent_id,
        child_agent_id=uuid4(),
        parent_session_id=str(session_id),
        child_session_id=str(uuid4()),
        trace_id="trace-peer-a2a",
        created_at=now,
        started_at=now,
        completed_at=now,
        result_summary="target provider rejected the request",
        token_usage={"total": 3},
        metadata_json={
            "interaction_type": "delegation",
            "target_agent_name": "Web3 researcher",
            "root_item_reason_code": "provider_error",
        },
    )
    background_task = SimpleNamespace(
        id=uuid4(),
        task_type="long_task",
        status="running",
        parent_agent_id=agent_id,
        child_agent_id=None,
        parent_session_id=str(session_id),
        child_session_id=None,
        trace_id="trace-background",
        created_at=now,
        started_at=now,
        completed_at=None,
        result_summary=None,
        token_usage={},
        metadata_json={"task_name": "nightly sweep"},
    )
    workflow_task = SimpleNamespace(
        id=workflow_run_id,
        task_type="workflow",
        status="running",
        parent_agent_id=agent_id,
        child_agent_id=None,
        parent_session_id=str(session_id),
        child_session_id=None,
        trace_id="trace-workflow",
        created_at=now,
        started_at=now,
        completed_at=None,
        result_summary=None,
        token_usage={"total": 77},
        metadata_json={
            "workflow_name": "ABS deep research",
            "definition_source": "dynamic_workflow",
            "dynamic_workflow": {"proposal_id": "proposal-1", "candidate_id": "candidate-1", "preview_id": "preview-1"},
            "repair_plan": {"repairable": False},
            "model_promotion_review": {},
        },
    )
    team = {
        "id": "team-1",
        "name": "ABS Team",
        "status": "active",
        "member_count": 1,
        "members": [
            {
                "id": "member-1",
                "member_name": "CLO analyst",
                "member_role": "Analyze CLO waterfall",
                "chat_session_id": str(uuid4()),
                "runtime_task_id": str(uuid4()),
                "runtime_task_type": "team_member",
                "status": "running",
                "summary": "",
            }
        ],
    }

    async def fake_load_events(db, *, agent, session, limit):
        return [], "t0_events_jsonl"

    async def fake_active_run(**_kwargs):
        return None

    async def fake_session_index(*_args, **_kwargs):
        return {"schema": "hive.session_index.v1", "checkpoints": []}

    async def fake_runtime_tasks(*_args, **_kwargs):
        return [subagent_task, peer_a2a_task, background_task, workflow_task]

    async def fake_goals(*_args, **_kwargs):
        return []

    async def fake_teams(*_args, **_kwargs):
        return [team]

    async def fake_approvals(*_args, **_kwargs):
        return []

    async def fake_branches(*_args, **_kwargs):
        return []

    async def fake_workflow_journals(*_args, **_kwargs):
        return {
            str(workflow_run_id): {
                "steps": [{"step_id": "approve", "step_type": "gate_step", "status": "suspended"}],
                "leaf_calls": [
                    {
                        "step_id": "scan",
                        "leaf_id": "case-1",
                        "status": "running",
                        "child_session_id": None,
                    }
                ],
                "checkpoints": [
                    {
                        "checkpoint_id": str(uuid4()),
                        "step_id": "approve",
                        "status": "pending",
                        "action": "workflow_gate:external send",
                    }
                ],
            }
        }

    monkeypatch.setattr(service, "_load_events", fake_load_events)
    monkeypatch.setattr(service, "get_active_web_chat_run", fake_active_run)
    monkeypatch.setattr(service, "read_session_index", fake_session_index)
    monkeypatch.setattr(service, "_list_runtime_tasks", fake_runtime_tasks)
    monkeypatch.setattr(service, "_list_goals", fake_goals)
    monkeypatch.setattr(service, "_list_teams", fake_teams)
    monkeypatch.setattr(service, "_list_pending_approvals", fake_approvals)
    monkeypatch.setattr(service, "_list_branches", fake_branches)
    monkeypatch.setattr(service, "_list_workflow_journals", fake_workflow_journals, raising=False)

    result = await service.build_session_workbench(object(), agent=agent, session=session)

    sections = result["runtime_sections"]
    assert list(sections.keys()) == [
        "agent_teams",
        "peer_a2a",
        "subagents",
        "workflows",
        "background",
        "notifications",
        "runs",
        "raw",
    ]
    assert sections["agent_teams"]["items"][0]["name"] == "ABS Team"
    assert sections["agent_teams"]["items"][0]["team_outcome"] == "running"
    assert sections["agent_teams"]["items"][0]["lead_required_actions"] == ["wait_for_members"]
    assert sections["agent_teams"]["items"][0]["members"][0]["runtime_kind"] == "team_member"
    assert sections["peer_a2a"]["items"][0]["runtime_kind"] == "peer_a2a"
    assert sections["peer_a2a"]["items"][0]["child_session_id"] == peer_a2a_task.child_session_id
    assert sections["peer_a2a"]["items"][0]["status"] == "failed"
    assert sections["peer_a2a"]["items"][0]["summary"] == "target provider rejected the request"
    assert sections["subagents"]["items"][0]["label"] == "critic"
    assert sections["subagents"]["items"][0]["return_contract"] == "background_completion_wake"
    assert sections["subagents"]["items"][0]["subagent_return_contract"]["fallback_tool"] == "check_subagent"
    assert sections["subagents"]["items"][0]["subagent_decision_entry"]["status"] == "completed"
    assert sections["subagents"]["items"][0]["safe_to_retry"] is True
    assert sections["background"]["items"][0]["label"] == "nightly sweep"
    workflow = sections["workflows"]["items"][0]
    assert workflow["label"] == "ABS deep research"
    assert workflow["definition_source"] == "dynamic_workflow"
    assert workflow["workflow_controls"]["gate_status"] == "waiting"
    assert workflow["workflow_controls"]["wait_status"] == "waiting_for_gate"
    assert workflow["workflow_controls"]["repairable"] is False
    assert workflow["workflow_controls"]["model_promotion_review"] == {}
    assert "promotion_eligible" not in workflow["workflow_controls"]
    assert "promotion_eligibility" not in workflow
    assert {action["action"]: action["enabled"] for action in workflow["workflow_controls"]["actions"]} == {
        "approve_gate": True,
        "reject_gate": True,
        "cancel": True,
    }
    assert workflow["workflow_controls"]["actions"][0]["step_id"] == "approve"
    assert workflow["workflow_controls"]["actions"][0]["run_id"] == str(workflow_run_id)
    assert workflow["workflow_controls"]["actions"][0]["preview_id"] == "preview-1"
    assert workflow["steps"][0]["step_id"] == "approve"
    assert workflow["leaf_calls"][0]["leaf_id"] == "case-1"
    assert workflow["leaf_calls"][0]["enterable"] is False
    assert sections["notifications"]["items"]
    assert sections["runs"]["items"] == []
    assert {row["id"] for row in sections["raw"]["items"][0]["runtime_tasks"]} == {
        str(subagent_task.id),
        str(peer_a2a_task.id),
        str(background_task.id),
        str(workflow_run_id),
    }


def test_needs_reconciliation_is_a_semantic_platform_blocker():
    import app.services.session_control_plane as service

    blocker = service._runtime_task_user_blocker(
        SimpleNamespace(
            status="needs_reconciliation",
            budget_admission_status=None,
            metadata_json={
                "reconciliation_reason": "non_idempotent_restart_orphan",
                "reconciliation_retry_allowed": True,
            },
        )
    )

    assert blocker == {
        "kind": "runtime_reconciliation",
        "status": "blocked",
        "title": "需要平台管理员核对后继续",
        "reason": "任务在可能产生外部副作用时中断，系统不会自动重放。",
        "next_action": "你可以继续其他工作；平台管理员核对证据后可重试、标记完成或归档。",
        "owner": "platform_admin",
        "can_continue_other_work": True,
        "auto_resume": False,
        "retry_available": True,
    }


def test_provider_send_unknown_blocker_reports_delivery_not_side_effects():
    import app.services.session_control_plane as service

    blocker = service._runtime_task_user_blocker(
        SimpleNamespace(
            status="needs_reconciliation",
            budget_admission_status=None,
            metadata_json={
                "session_v2_reconciliation": {
                    "reason": "ambiguous_provider_send",
                    "provider_request_id": "hive:run:round:1:attempt:1",
                    "error_class": "read_error",
                    "delivery_state": "unknown",
                },
            },
        )
    )

    assert blocker == {
        "kind": "runtime_reconciliation",
        "status": "blocked",
        "title": "需要平台运营核对后继续",
        "reason": "模型服务的请求投递状态未知，任务已安全停在当前进度，系统不会自动重放。",
        "next_action": "你可以继续其他工作；运营核对投递证据后会处理本任务。",
        "owner": "platform_admin",
        "can_continue_other_work": True,
        "auto_resume": False,
        "retry_available": False,
    }
    # The provider bucket never claims external side effects or suggests
    # approval / safe retry, and still identifies the accountable owner plus
    # the user's freedom to continue other work.
    combined_copy = blocker["reason"] + blocker["next_action"]
    assert "外部副作用" not in combined_copy
    assert "批准" not in combined_copy
    assert "重试" not in combined_copy
    assert blocker["owner"] == "platform_admin"
    assert blocker["can_continue_other_work"] is True


@pytest.mark.parametrize(
    "metadata",
    [
        {
            "session_permission_reconciliation": {
                "schema": "hive.session_permission_reconciliation.v1",
                "reason_code": "tool_effect_settlement",
            }
        },
        {"reconciliation_reason": "approval_execution_side_effect_unknown"},
    ],
)
def test_true_side_effect_ambiguity_keeps_original_blocker_semantics(metadata):
    import app.services.session_control_plane as service

    blocker = service._runtime_task_user_blocker(
        SimpleNamespace(
            status="needs_reconciliation",
            budget_admission_status=None,
            metadata_json=dict(metadata),
        )
    )

    assert blocker["title"] == "需要平台管理员核对后继续"
    assert blocker["reason"] == "任务在可能产生外部副作用时中断，系统不会自动重放。"
    assert blocker["next_action"] == "你可以继续其他工作；平台管理员核对证据后可重试、标记完成或归档。"
    assert blocker["kind"] == "runtime_reconciliation"
    assert blocker["status"] == "blocked"
    assert blocker["owner"] == "platform_admin"
    assert blocker["can_continue_other_work"] is True
    assert blocker["auto_resume"] is False


def test_failed_task_with_unresolved_tool_effect_uses_exact_no_replay_blocker():
    import app.services.session_control_plane as service

    blocker = service._runtime_task_user_blocker(
        SimpleNamespace(
            status="failed",
            budget_admission_status=None,
            metadata_json={"terminal_reason": "provider_error"},
            _tool_effect_reconciliation={
                "required": True,
                "reason_code": "tool_effect_outcome_unknown",
                "unsettled_count": 1,
            },
        )
    )

    assert blocker == {
        "kind": "runtime_reconciliation",
        "status": "blocked",
        "reason_code": "tool_effect_outcome_unknown",
        "title": "工具效果需要管理员核对",
        "reason": "工具可能已经产生效果，但终态回执没有落盘；系统不会自动重放这一轮。",
        "next_action": "平台管理员核对效果证据并停止旧任务后，才能继续或创建分支。",
        "owner": "platform_admin",
        "can_continue_other_work": True,
        "auto_resume": False,
        "retry_available": False,
    }


@pytest.mark.parametrize(
    "metadata",
    [
        {"session_v2_reconciliation": {"reason": "terminal_outcome_commit", "result_id": "x"}},
        {"recovery_state": "needs_reconciliation", "needs_reconciliation": True},
        # Benign natural language must never influence the typed mapping.
        {"reconciliation_reason": "benign_note_mentions_provider_and_ambiguous_words"},
    ],
)
def test_unknown_reason_uses_generic_recoverable_blocker(metadata):
    import app.services.session_control_plane as service

    blocker = service._runtime_task_user_blocker(
        SimpleNamespace(
            status="needs_reconciliation",
            budget_admission_status=None,
            result_summary="Provider stream delivery is unknown: ReadError",
            metadata_json=dict(metadata),
        )
    )

    assert blocker == {
        "kind": "runtime_reconciliation",
        "status": "blocked",
        "title": "任务中断，等待核对",
        "reason": "任务因运行异常中断，当前进度已保存。",
        "next_action": "你可以继续其他工作；核对完成后可恢复或重新发起。",
        "owner": "platform_admin",
        "can_continue_other_work": True,
        "auto_resume": False,
        "retry_available": False,
    }
    assert "外部副作用" not in blocker["reason"]


@pytest.mark.asyncio
async def test_session_index_reports_resume_health_when_index_omits_it(monkeypatch):
    import app.services.session_control_plane as service

    agent_id = uuid4()
    session_id = uuid4()
    tenant_id = uuid4()
    now = datetime(2026, 7, 2, tzinfo=timezone.utc)
    agent = SimpleNamespace(id=agent_id, tenant_id=tenant_id)
    session = SimpleNamespace(
        id=session_id,
        agent_id=agent_id,
        tenant_id=tenant_id,
        user_id=uuid4(),
        title="Resume health",
        source_channel="web",
        session_kind="human_chat",
        actor_type="user",
        runtime_source="web_chat",
        visibility_scope="direct_user",
        listed_surface="chat",
        parent_session_id=None,
        root_session_id=session_id,
        runtime_task_id=None,
        created_at=now,
        last_message_at=now,
    )

    async def fake_load_events(db, *, agent, session, limit):
        return [], "t0_events_jsonl"

    async def fake_empty(*_args, **_kwargs):
        return []

    async def fake_active_run(**_kwargs):
        return None

    async def fake_session_index(*_args, **_kwargs):
        return {"schema": "hive.session_index.v1", "checkpoints": []}

    monkeypatch.setattr(service, "_load_events", fake_load_events)
    monkeypatch.setattr(service, "get_active_web_chat_run", fake_active_run)
    monkeypatch.setattr(service, "read_session_index", fake_session_index)
    monkeypatch.setattr(service, "_list_runtime_tasks", fake_empty)
    monkeypatch.setattr(service, "_list_goals", fake_empty)
    monkeypatch.setattr(service, "_list_teams", fake_empty)
    monkeypatch.setattr(service, "_list_pending_approvals", fake_empty)
    monkeypatch.setattr(service, "_list_branches", fake_empty)
    monkeypatch.setattr(service, "_list_workflow_journals", fake_empty, raising=False)

    result = await service.build_session_workbench(object(), agent=agent, session=session)

    assert result["session_index"]["resume_health"] == {
        "status": "ok",
        "reason": "no_active_run",
        "active_run_id": None,
        "checkpoint_count": 0,
    }


@pytest.mark.asyncio
async def test_pending_approvals_without_session_binding_do_not_leak_between_sessions(monkeypatch):
    import app.services.session_control_plane as service

    current_session_id = uuid4()
    other_session_id = uuid4()
    agent_id = uuid4()
    tenant_id = uuid4()
    now = datetime(2026, 7, 2, tzinfo=timezone.utc)

    class _ScalarResult:
        def __init__(self, rows):
            self._rows = rows

        def all(self):
            return self._rows

    class _Result:
        def __init__(self, rows):
            self._rows = rows

        def scalars(self):
            return _ScalarResult(self._rows)

    class _DB:
        async def execute(self, *_args, **_kwargs):
            return _Result(
                [
                    SimpleNamespace(
                        id=uuid4(),
                        agent_id=agent_id,
                        tenant_id=tenant_id,
                        action_type="send_email",
                        status="pending",
                        details={"session_id": str(current_session_id), "reason": "current"},
                        created_at=now,
                        resolved_at=None,
                        resolved_by=None,
                    ),
                    SimpleNamespace(
                        id=uuid4(),
                        agent_id=agent_id,
                        tenant_id=tenant_id,
                        action_type="send_email",
                        status="pending",
                        details={"session_id": str(other_session_id), "reason": "other"},
                        created_at=now,
                        resolved_at=None,
                        resolved_by=None,
                    ),
                    SimpleNamespace(
                        id=uuid4(),
                        agent_id=agent_id,
                        tenant_id=tenant_id,
                        action_type="send_email",
                        status="pending",
                        details={"reason": "missing session"},
                        created_at=now,
                        resolved_at=None,
                        resolved_by=None,
                    ),
                ]
            )

    monkeypatch.setattr(service, "is_visible_enterprise_approval", lambda approval: True)

    approvals = await service._list_pending_approvals(
        _DB(),
        agent_id=agent_id,
        session_id=current_session_id,
        tenant_id=tenant_id,
    )

    assert [approval["details"]["reason"] for approval in approvals] == ["current"]


def _slim_event(sequence, event_type="user_message", role="user", metadata=None):
    return SimpleNamespace(
        id=uuid4(),
        event_id=uuid4(),
        sequence=sequence,
        event_type=event_type,
        actor_type="user",
        role=role,
        content=f"c{sequence}",
        metadata_json=metadata or {"role": role},
        created_at=datetime(2026, 7, 2, tzinfo=timezone.utc),
    )


def _slim_agent_session():
    agent_id = uuid4()
    session_id = uuid4()
    now = datetime(2026, 7, 2, tzinfo=timezone.utc)
    agent = SimpleNamespace(id=agent_id, tenant_id=uuid4())
    session = SimpleNamespace(
        id=session_id,
        agent_id=agent_id,
        tenant_id=agent.tenant_id,
        user_id=uuid4(),
        title="Slim",
        source_channel="web",
        session_kind="human_chat",
        actor_type="user",
        runtime_source="web_chat",
        visibility_scope="direct_user",
        listed_surface="chat",
        parent_session_id=None,
        root_session_id=session_id,
        runtime_task_id=None,
        created_at=now,
        last_message_at=now,
    )
    return agent, session


def _patch_slim_workbench_deps(monkeypatch, service, *, events, seen_limits):
    async def fake_load_events(db, *, agent, session, limit):
        seen_limits.append(limit)
        return list(events[-limit:]), "t0_events_jsonl"

    async def fake_active_run(**_kwargs):
        return None

    async def fake_session_index(*_args, **_kwargs):
        return {"schema": "hive.session_index.v1", "checkpoints": []}

    async def _empty(*_args, **_kwargs):
        return []

    async def fake_journals(*_args, **_kwargs):
        return {}

    monkeypatch.setattr(service, "_load_events", fake_load_events)
    monkeypatch.setattr(service, "get_active_web_chat_run", fake_active_run)
    monkeypatch.setattr(service, "read_session_index", fake_session_index)
    monkeypatch.setattr(service, "_list_runtime_tasks", _empty)
    monkeypatch.setattr(service, "_list_goals", _empty)
    monkeypatch.setattr(service, "_list_teams", _empty)
    monkeypatch.setattr(service, "_list_pending_approvals", _empty)
    monkeypatch.setattr(service, "_list_branches", _empty)
    monkeypatch.setattr(service, "_list_workflow_journals", fake_journals)


def _mixed_slim_events():
    events = [_slim_event(i) for i in range(1, 58)]
    events.append(_slim_event(58, event_type="tool_call", role="tool_call", metadata={"tool_name": "web_search"}))
    events.append(
        _slim_event(59, event_type="hook_pre_tool_use", role="system", metadata={"hook_event": "PRE_TOOL_USE"})
    )
    events.append(_slim_event(60, event_type="session_compact", role="system", metadata={"kind": "compaction"}))
    return events


@pytest.mark.asyncio
async def test_workbench_default_omits_heavy_derived_sections(monkeypatch):
    import app.services.session_control_plane as service

    agent, session = _slim_agent_session()
    seen_limits: list[int] = []
    _patch_slim_workbench_deps(monkeypatch, service, events=_mixed_slim_events(), seen_limits=seen_limits)

    result = await service.build_session_workbench(object(), agent=agent, session=session)

    assert seen_limits == [50]
    assert result["timeline"]["included"] is False
    assert result["timeline"]["events"] == []
    assert result["tool_calls"] == []
    assert result["hooks"] == []
    assert result["compactions"] == []
    # derivations still come from the newest window
    assert result["turn"]["latest_event"]["sequence"] == 60
    assert result["turn"]["event_count"] == 50


@pytest.mark.asyncio
async def test_workbench_default_bounds_turn_event_payload(monkeypatch):
    import app.services.session_control_plane as service

    agent, session = _slim_agent_session()
    seen_limits: list[int] = []
    event = _slim_event(
        61,
        event_type="assistant_message",
        role="assistant",
        metadata={
            "role": "assistant",
            "content_replacement": {"inline_content": "m" * 80_000},
            "small": "kept",
        },
    )
    event.content = "c" * 80_000
    _patch_slim_workbench_deps(monkeypatch, service, events=[event], seen_limits=seen_limits)

    result = await service.build_session_workbench(object(), agent=agent, session=session)

    latest_event = result["turn"]["latest_event"]
    assert len(latest_event["content"]) < 10_000
    assert latest_event["metadata"]["_workbench_truncated"] is True
    assert latest_event["metadata"]["small"] == "kept"
    assert "content_replacement" not in latest_event["metadata"]


@pytest.mark.asyncio
async def test_workbench_include_restores_heavy_sections(monkeypatch):
    import app.services.session_control_plane as service

    agent, session = _slim_agent_session()
    seen_limits: list[int] = []
    _patch_slim_workbench_deps(monkeypatch, service, events=_mixed_slim_events(), seen_limits=seen_limits)

    result = await service.build_session_workbench(
        object(),
        agent=agent,
        session=session,
        timeline_limit=100,
        include={"timeline", "tool_calls", "hooks", "compactions"},
    )

    assert seen_limits == [100]
    assert result["timeline"]["included"] is True
    assert len(result["timeline"]["events"]) == 60
    assert [item["sequence"] for item in result["tool_calls"]] == [58]
    assert [item["sequence"] for item in result["hooks"]] == [59]
    assert [item["sequence"] for item in result["compactions"]] == [60]


@pytest.mark.asyncio
async def test_workbench_clamps_timeline_limit(monkeypatch):
    import app.services.session_control_plane as service

    agent, session = _slim_agent_session()
    seen_limits: list[int] = []
    _patch_slim_workbench_deps(monkeypatch, service, events=_mixed_slim_events(), seen_limits=seen_limits)

    await service.build_session_workbench(object(), agent=agent, session=session, timeline_limit=999_999)
    await service.build_session_workbench(object(), agent=agent, session=session, timeline_limit=0)

    assert seen_limits == [1000, 50]


@pytest.mark.asyncio
async def test_export_keeps_full_heavy_sections(monkeypatch):
    import app.services.session_control_plane as service

    agent, session = _slim_agent_session()
    seen_limits: list[int] = []
    _patch_slim_workbench_deps(monkeypatch, service, events=_mixed_slim_events(), seen_limits=seen_limits)

    export = await service.build_session_json_export(object(), agent=agent, session=session)

    assert export["workbench"]["timeline"]["included"] is True
    assert len(export["workbench"]["timeline"]["events"]) == 60
    assert [item["sequence"] for item in export["workbench"]["tool_calls"]] == [58]
    # workbench window inside export stays at the full 1000 cap
    assert 1000 in seen_limits


@pytest.mark.asyncio
async def test_list_teams_batches_member_query(monkeypatch):
    import app.services.session_control_plane as service

    team_a = SimpleNamespace(id=uuid4(), created_at=datetime(2026, 7, 2, tzinfo=timezone.utc))
    team_b = SimpleNamespace(id=uuid4(), created_at=datetime(2026, 7, 2, tzinfo=timezone.utc))
    member_a = SimpleNamespace(team_id=team_a.id)
    member_b = SimpleNamespace(team_id=team_b.id)

    class _Result:
        def __init__(self, rows):
            self._rows = rows

        def scalars(self):
            rows = self._rows
            return SimpleNamespace(all=lambda: rows)

    class _CountingDB:
        def __init__(self):
            self.executed = 0

        async def execute(self, _stmt):
            self.executed += 1
            if self.executed == 1:
                return _Result([team_a, team_b])
            return _Result([member_a, member_b])

    payload_calls: list[tuple] = []

    def fake_team_payload(team, members):
        payload_calls.append((team.id, [m.team_id for m in members]))
        return {"id": str(team.id), "member_count": len(members)}

    monkeypatch.setattr(service, "_team_payload", fake_team_payload)

    db = _CountingDB()
    payloads = await service._list_teams(db, agent_id=uuid4(), session_id=uuid4())

    assert db.executed == 2, "expected one teams query plus ONE batched members query"
    assert [p["member_count"] for p in payloads] == [1, 1]
    assert payload_calls[0][1] == [team_a.id]
    assert payload_calls[1][1] == [team_b.id]


def test_runtime_task_payload_bounds_oversize_metadata_values():
    """B5: runtime-task metadata carries replay journals / restart contracts
    that reach hundreds of KB per task — the workbench read model must keep
    only workbench-consumed scalars and mark oversize values as omitted."""
    import app.services.session_control_plane as service

    now = datetime(2026, 7, 2, tzinfo=timezone.utc)
    task = SimpleNamespace(
        id=uuid4(),
        task_type="web_chat",
        status="running",
        parent_agent_id=uuid4(),
        child_agent_id=None,
        parent_session_id="parent",
        child_session_id=None,
        trace_id="trace",
        created_at=now,
        started_at=now,
        completed_at=None,
        result_summary=None,
        token_usage={},
        metadata_json={
            "subagent_name": "Researcher",
            "terminal_reason": None,
            "turn_id": "turn-1",
            "restart_replay_journal": [{"event": "x" * 4000} for _ in range(50)],
            "pending_user_messages": [{"content": "y" * 5000}],
            "note": "z" * 10_000,
        },
    )

    payload = service._runtime_task_payload(task)

    metadata = payload["metadata"]
    assert metadata["subagent_name"] == "Researcher"
    assert metadata["turn_id"] == "turn-1"
    assert metadata["restart_replay_journal"] == {"omitted_oversize_value": True, "workbench_projection": True}
    assert metadata["pending_user_messages"] == {"omitted_oversize_value": True, "workbench_projection": True}
    assert isinstance(metadata["note"], str) and len(metadata["note"]) < 300
    assert payload["terminal_reason"] is None
    import json as _json

    assert len(_json.dumps(metadata, default=str)) < 5_000


def test_runtime_task_runtime_row_bounds_oversize_metadata_values():
    import app.services.session_control_plane as service

    now = datetime(2026, 7, 2, tzinfo=timezone.utc)
    task = SimpleNamespace(
        id=uuid4(),
        task_type="subagent",
        status="running",
        parent_agent_id=uuid4(),
        child_agent_id=uuid4(),
        parent_session_id="parent",
        child_session_id="child",
        trace_id="trace",
        created_at=now,
        started_at=now,
        completed_at=None,
        result_summary="summary",
        token_usage={},
        metadata_json={
            "subagent_type": "research",
            "turn_id": "turn-1",
            "restart_replay_journal": [{"event": "x" * 4000} for _ in range(50)],
            "pending_user_messages": [{"content": "y" * 5000}],
        },
    )

    row = service._runtime_task_runtime_row(task, runtime_kind="subagent")

    assert row["child_session_id"] == "child"
    assert row["enterable"] is False
    assert row["continuable"] is True
    assert row["inspectable"] is True
    assert row["metadata"]["subagent_type"] == "research"
    assert row["metadata"]["turn_id"] == "turn-1"
    assert row["metadata"]["restart_replay_journal"] == {
        "omitted_oversize_value": True,
        "workbench_projection": True,
    }
    assert row["metadata"]["pending_user_messages"] == {
        "omitted_oversize_value": True,
        "workbench_projection": True,
    }


def test_runtime_task_runtime_row_carries_the_delegated_colleagues_name():
    """v3 w3: the orchestrator keeps the colleague's name on RuntimeTask.child_agent_name and leaves it out of metadata_json."""
    import app.services.session_control_plane as service

    now = datetime(2026, 11, 30, tzinfo=timezone.utc)
    task = SimpleNamespace(
        id=uuid4(),
        task_type="delegation",
        status="awaiting_approval",
        parent_agent_id=uuid4(),
        child_agent_id=uuid4(),
        child_agent_name="周报助手",
        parent_session_id="parent",
        child_session_id="child",
        trace_id="trace",
        created_at=now,
        started_at=now,
        completed_at=None,
        result_summary=None,
        token_usage={},
        # The keys orchestrator._build_runtime_task_metadata and the delegation record really write.
        metadata_json={
            "message_count": 3,
            "parent_agent_name": "我的助理",
            "target_agent_id": str(uuid4()),
            "coordination_publish_state": "pending",
            "durable_delegation_path": ["a", "b"],
            "cycle_detected": False,
        },
    )

    row = service._runtime_task_runtime_row(task, runtime_kind="peer_a2a")

    assert row["child_agent_name"] == "周报助手"
    # The label keeps falling back to the task type: it has other readers, and the name is its own field.
    assert row["label"] == "delegation"
    assert "target_agent_name" not in row["metadata"]

    task.child_agent_name = None
    assert "child_agent_name" not in service._runtime_task_runtime_row(task, runtime_kind="peer_a2a")
    task.child_agent_name = "  "
    assert "child_agent_name" not in service._runtime_task_runtime_row(task, runtime_kind="peer_a2a")


def test_runtime_task_projection_explains_budget_wait_without_raw_budget_identity():
    import app.services.session_control_plane as service

    task = SimpleNamespace(
        id=uuid4(),
        task_type="subagent",
        status="pending",
        parent_agent_id=uuid4(),
        child_agent_id=None,
        parent_session_id="parent",
        child_session_id=None,
        trace_id="trace",
        created_at=None,
        started_at=None,
        completed_at=None,
        result_summary=None,
        token_usage={},
        budget_run_id=uuid4(),
        budget_admission_status="waiting_budget_approval",
        budget_terminal_reason="runtime_budget_approval_required:subagents",
        metadata_json={"subagent_name": "researcher"},
    )

    payload = service._runtime_task_payload(task)
    row = service._runtime_task_runtime_row(task)

    for projected in (payload, row):
        assert projected["user_blocker"] == {
            "kind": "runtime_budget_approval",
            "status": "waiting",
            "title": "等待运行额度批准",
            "reason": "本任务达到公司设置的运行上限，尚未继续执行。",
            "next_action": "你可以继续其他工作；管理员批准后本任务会自动恢复。",
            "owner": "company_admin",
            "can_continue_other_work": True,
            "auto_resume": True,
        }
        assert "budget_run_id" not in projected


def test_agent_team_section_uses_last_turn_outcome_for_idle_member_counts():
    import app.services.session_control_plane as service

    item = service._agent_team_section_item(
        {
            "id": "team-1",
            "name": "Research Team",
            "status": "active",
            "members": [
                {
                    "id": "member-1",
                    "member_name": "Critic",
                    "chat_session_id": str(uuid4()),
                    "status": "idle",
                    "last_turn_status": "completed",
                }
            ],
        }
    )

    assert item["running_count"] == 0
    assert item["terminal_count"] == 1
    assert item["members"][0]["last_turn_status"] == "completed"


@pytest.mark.asyncio
async def test_list_runtime_tasks_includes_executor_side_child_agent_linkage():
    """A delegation child session must show its runtime rows under the target agent.

    The executor (target/child) agent's view of its own ``delegation_run``
    session previously matched only ``parent_agent_id == agent_id`` and found
    zero RuntimeTask rows, rendering Team/A2A/Workers/Workflow counters as 0
    despite durable runtime evidence.
    """
    import app.services.session_control_plane as service
    from app.models.runtime_task import RuntimeTask as RuntimeTaskModel

    captured: dict[str, object] = {}

    class _FakeResult:
        def scalars(self):
            return self

        def all(self):
            return []

    class _FakeDB:
        async def execute(self, statement):
            captured["statement"] = statement
            return _FakeResult()

    agent_id = uuid4()
    db = _FakeDB()
    await service._list_runtime_tasks(db, agent_id=agent_id, session_id="session-child")

    statement = captured["statement"]
    assert statement.column_descriptions[0]["entity"] is RuntimeTaskModel
    compiled = str(statement.compile(compile_kwargs={"literal_binds": False}))
    _, _, where_clause = compiled.partition("WHERE")
    assert where_clause, "workbench runtime task query must carry a WHERE clause"
    assert "child_agent_id" in where_clause, (
        "executor-side child agent linkage missing from workbench runtime task query"
    )
    assert "parent_agent_id" in where_clause


@pytest.mark.parametrize("status,label", [
    ("complete", "完成"), ("blocked", "等你决定"), ("paused", "已停止"), ("budget_limited", "已停止"), ("usage_limited", "已停止"),
    ("waiting_for_child", "运行中"), ("waiting_for_workflow", "运行中"), ("waiting_for_permission", "等你决定"),
    ("needs_reconciliation", "失败"), ("unknown", "失败"),
])
def test_written_session_statuses_use_shared_display_labels(status, label):
    from app.services.runtime_display_status import runtime_display_status
    assert runtime_display_status(status) == label
