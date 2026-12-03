from __future__ import annotations

from datetime import datetime, timedelta, timezone
from types import SimpleNamespace
from uuid import uuid4

import pytest


def test_trigger_view_default_hides_internal_fields_and_surfaces_backoff():
    from app.services.autonomy_overview import build_trigger_view

    future = datetime.now(timezone.utc) + timedelta(minutes=20)
    trigger = SimpleNamespace(
        id=uuid4(),
        name="daily_report",
        type="cron",
        config={
            "trigger_class": "scheduled_job",
            "backoff_until": future.isoformat(),
            "failure_count": 2,
            "model_id": str(uuid4()),
            "toolset": ["send_email"],
            "workdir": "reports",
        },
        reason="Send the daily report",
        is_enabled=True,
        fire_count=4,
        max_fires=None,
        cooldown_seconds=60,
        last_fired_at=None,
        created_at=None,
        expires_at=None,
    )

    view = build_trigger_view(
        trigger,
        attempts=[],
        include_diagnostics=False,
        now=datetime.now(timezone.utc),
    )

    assert view["display_kind"] == "scheduled_job"
    assert view["display_title"] == "Send the daily report"
    assert view["attention_state"] == "backoff_active"
    assert "retry" in view["next_action"]
    assert view["schedule"]["kind"] == "cron"
    assert "trigger_class" not in view
    assert "objective_id" not in view
    assert "metadata_json" not in view
    assert "diagnostics" not in view


def test_trigger_view_exposes_structured_schedule_for_localized_rendering():
    from app.services.autonomy_overview import build_trigger_view

    def make_trigger(trigger_type: str, config: dict):
        return SimpleNamespace(
            id=uuid4(),
            name="wake",
            type=trigger_type,
            config=config,
            reason="",
            is_enabled=True,
            fire_count=0,
            max_fires=None,
            cooldown_seconds=60,
            last_fired_at=None,
            created_at=None,
            expires_at=None,
        )

    interval = build_trigger_view(make_trigger("interval", {"minutes": 15}), attempts=[], include_diagnostics=False)
    assert interval["schedule"] == {"kind": "interval", "minutes": 15}
    assert interval["display_schedule"] == "Every 15 minutes"

    once = build_trigger_view(
        make_trigger("once", {"at": "2026-08-30T09:00:00Z"}), attempts=[], include_diagnostics=False
    )
    assert once["schedule"] == {"kind": "once", "at": "2026-08-30T09:00:00Z"}

    on_message = build_trigger_view(make_trigger("on_message", {}), attempts=[], include_diagnostics=False)
    assert on_message["schedule"] == {"kind": "on_message"}


def test_trigger_view_diagnostics_are_explicitly_separated():
    from app.services.autonomy_overview import build_trigger_view

    trigger = SimpleNamespace(
        id=uuid4(),
        name="send_report_wake",
        type="once",
        config={"trigger_class": "scheduled_job", "failure_count": 0},
        reason="Follow up on the requested report",
        is_enabled=True,
        fire_count=0,
        max_fires=1,
        cooldown_seconds=60,
        last_fired_at=None,
        created_at=None,
        expires_at=None,
    )

    view = build_trigger_view(
        trigger,
        attempts=[],
        include_diagnostics=True,
    )

    assert view["display_kind"] == "scheduled_job"
    assert view["display_title"] == "Follow up on the requested report"
    # Internal config is only exposed under the explicit diagnostics block.
    assert "config" not in view
    assert view["diagnostics"]["trigger_class"] == "scheduled_job"
    assert "objective_id" not in view["diagnostics"]
    assert "focus_ref" not in view["diagnostics"]


def test_runtime_task_view_maps_internal_skip_reason_to_user_reason():
    from app.services.autonomy_overview import build_runtime_task_view

    task = SimpleNamespace(
        id=uuid4(),
        task_type="trigger",
        status="skipped",
        result_summary="Skipped trigger because no model is configured.",
        metadata_json={
            "skip_reason": "no_model",
            "trigger_ids": ["trigger-1"],
            "output_artifact": {"path": "runtime_artifacts/triggers/run.json"},
        },
        created_at=datetime.now(timezone.utc),
        started_at=None,
        completed_at=datetime.now(timezone.utc),
        child_session_id="session-1",
    )

    view = build_runtime_task_view(task, include_diagnostics=False)

    assert view["status"] == "skipped"
    assert view["attention_reason"] == "No model is configured for this autonomous run."
    assert view["artifact"]["path"] == "runtime_artifacts/triggers/run.json"
    assert "metadata_json" not in view
    assert "diagnostics" not in view

    diagnostic_view = build_runtime_task_view(task, include_diagnostics=True)
    assert diagnostic_view["diagnostics"]["skip_reason"] == "no_model"
    assert diagnostic_view["diagnostics"]["runtime_task_id"] == str(task.id)
    assert diagnostic_view["diagnostics"]["trigger_ids"] == ["trigger-1"]


def test_trigger_view_surfaces_restart_reconciliation_attention():
    from app.services.autonomy_overview import build_trigger_view

    trigger_id = uuid4()
    trigger = SimpleNamespace(
        id=trigger_id,
        name="daily_news",
        type="cron",
        config={"trigger_class": "scheduled_job"},
        reason="Compile the daily AI news feed",
        is_enabled=True,
        fire_count=0,
        max_fires=None,
        cooldown_seconds=60,
        last_fired_at=None,
        created_at=None,
        expires_at=None,
    )
    task = SimpleNamespace(
        id=uuid4(),
        task_type="trigger",
        status="needs_reconciliation",
        result_summary="Trigger run was interrupted after session start; manual reconciliation required.",
        metadata_json={
            "trigger_ids": [str(trigger_id)],
            "needs_reconciliation": True,
            "reconciliation_reason": "session_bound_mutating_trigger",
            "restart_resume_blocker": "session_bound_mutating_trigger",
        },
        created_at=datetime.now(timezone.utc),
        started_at=datetime.now(timezone.utc),
        completed_at=datetime.now(timezone.utc),
        child_session_id="session-1",
    )

    view = build_trigger_view(trigger, attempts=[task])

    assert view["attention_state"] == "needs_reconciliation"
    assert view["attention_reason"] == "Session-bound mutating trigger needs manual reconciliation after restart."
    assert view["next_action"] == "inspect_reconciliation"
    assert view["last_attempt"]["attention_reason"] == (
        "Session-bound mutating trigger needs manual reconciliation after restart."
    )


def test_artifact_view_defaults_to_output_not_internal_metadata():
    from app.services.autonomy_overview import build_artifact_view

    raw_payload = {
        "schema": "trigger_output_artifact.v1",
        "runtime_task_id": "runtime-1",
        "created_at": "2026-04-27T09:00:00+00:00",
        "triggers": [{"id": "trigger-1", "name": "daily_report", "trigger_class": "scheduled_job"}],
        "metadata": {"model_id": "model-1", "execution_class": "scheduled_job"},
        "final_reply": "Report delivered.\n[OBJECTIVE_EVIDENCE: workspace/report.md]",
    }

    view = build_artifact_view(raw_payload, include_diagnostics=False)

    assert view["title"] == "daily_report"
    assert view["summary"] == "Report delivered."
    assert view["final_reply"].startswith("Report delivered")
    assert "metadata" not in view
    assert "runtime_task_id" not in view
    assert "diagnostics" not in view

    diagnostic_view = build_artifact_view(raw_payload, include_diagnostics=True)
    assert diagnostic_view["diagnostics"]["runtime_task_id"] == "runtime-1"
    assert diagnostic_view["diagnostics"]["schema"] == "trigger_output_artifact.v1"


@pytest.mark.asyncio
async def test_artifact_reader_uses_canonical_runtime_task_path(tmp_path, monkeypatch):
    from app.services import autonomy_overview
    from app.services.trigger_artifacts import write_trigger_output_artifact

    agent_id = uuid4()
    task_id = uuid4()
    write_trigger_output_artifact(
        agent_data_dir=tmp_path,
        agent_id=agent_id,
        runtime_task_id=str(task_id),
        triggers=[{"id": str(uuid4()), "name": "daily", "type": "cron", "config": {}}],
        final_reply="Done.",
    )
    monkeypatch.setattr(autonomy_overview, "get_settings", lambda: SimpleNamespace(AGENT_DATA_DIR=str(tmp_path)))

    view = await autonomy_overview.read_agent_trigger_artifact_view(
        agent_id=agent_id,
        runtime_task_id=str(task_id),
    )

    assert view is not None
    assert view["final_reply"] == "Done."


@pytest.mark.asyncio
async def test_artifact_reader_rejects_foreign_payload_at_canonical_path(tmp_path, monkeypatch):
    import json

    from app.services import autonomy_overview
    from app.services.trigger_artifacts import trigger_output_artifact_ref

    agent_id = uuid4()
    task_id = uuid4()
    artifact = trigger_output_artifact_ref(str(task_id))
    assert artifact is not None
    artifact_path = tmp_path / str(agent_id) / artifact["path"]
    artifact_path.parent.mkdir(parents=True)
    artifact_path.write_text(
        json.dumps(
            {
                "schema": "trigger_output_artifact.v1",
                "runtime_task_id": uuid4().hex,
                "agent_id": str(uuid4()),
                "triggers": [{"name": "foreign"}],
                "final_reply": "foreign content",
            }
        ),
        encoding="utf-8",
    )
    monkeypatch.setattr(autonomy_overview, "get_settings", lambda: SimpleNamespace(AGENT_DATA_DIR=str(tmp_path)))

    view = await autonomy_overview.read_agent_trigger_artifact_view(
        agent_id=agent_id,
        runtime_task_id=str(task_id),
    )

    assert view is None


def test_trigger_view_never_falls_back_to_raw_kind_code_in_display_title():
    """The user-facing title must not borrow the machine kind code.

    When name/reason are empty, display_title stays empty so clients render
    their localized kind label; unknown kinds never enter the user DOM.
    """
    from app.services.autonomy_overview import build_trigger_view

    trigger = SimpleNamespace(
        id=uuid4(),
        name="",
        type="cron",
        config={},
        reason="",
        is_enabled=True,
        fire_count=0,
        max_fires=None,
        cooldown_seconds=60,
        last_fired_at=None,
        created_at=None,
        expires_at=None,
    )

    view = build_trigger_view(trigger, attempts=[], include_diagnostics=False)

    assert view["display_title"] == ""
    assert view["display_kind"] == "scheduled_job"


def _consumed_once_trigger(*, enabled: bool, fire_count: int) -> SimpleNamespace:
    return SimpleNamespace(
        id=uuid4(),
        name="first_task_boot",
        type="once",
        config={"at": "2026-09-09T00:00:00+00:00", "trigger_class": "scheduled_job"},
        reason="Read soul.md and start the first task.",
        is_enabled=enabled,
        fire_count=fire_count,
        max_fires=None,
        cooldown_seconds=60,
        last_fired_at=None,
        created_at=None,
        expires_at=None,
    )


def _attempt_for(trigger_id, *, status: str) -> SimpleNamespace:
    return SimpleNamespace(
        id=uuid4(),
        task_type="trigger",
        status=status,
        result_summary="Marker written and read back.",
        metadata_json={"trigger_ids": [str(trigger_id)]},
        created_at=datetime.now(timezone.utc),
        started_at=None,
        completed_at=None,
    )


def test_consumed_one_shot_with_completed_attempt_presents_terminal_completed_not_paused():
    """A successfully settled once-trigger is terminal, not paused-with-Resume.

    The daemon disables a ``once`` trigger at successful settlement; without
    this branch the owner UI reported a paused wake with a Resume action even
    though the authorized completed attempt exists.
    """
    from app.services.autonomy_overview import build_trigger_view

    trigger = _consumed_once_trigger(enabled=False, fire_count=1)
    attempt = _attempt_for(trigger.id, status="completed")

    view = build_trigger_view(trigger, attempts=[attempt], include_diagnostics=False)

    assert view["attention_state"] == "completed"
    assert view["next_action"] is None
    assert view["last_attempt"] is not None
    assert view["last_attempt"]["status"] == "completed"


@pytest.mark.parametrize("status", ["queued", "running", "awaiting_user_clarification", "failed", "unavailable", "completed"])
def test_one_shot_delivery_does_not_complete_its_actual_work(status):
    from app.services.autonomy_overview import build_trigger_view

    trigger = _consumed_once_trigger(enabled=False, fire_count=1)
    attempt = _attempt_for(trigger.id, status="completed")
    work = {"status": status}
    view = build_trigger_view(trigger, attempts=[attempt], work_executions={str(attempt.id): work})
    assert (view["attention_state"] == "completed") is (status == "completed")
    assert view["last_attempt"]["status"] == "completed"  # The delivery receipt remains inspectable.
    assert view["last_attempt"]["work_execution"] == work


def test_completed_one_shot_requires_attempt_evidence_not_fire_count_alone():
    from app.services.autonomy_overview import build_trigger_view

    # Disabled with fire_count=1 but NO settled completed attempt (e.g. an
    # operator-disabled wake): stays paused; fire_count is not success.
    trigger = _consumed_once_trigger(enabled=False, fire_count=1)
    view = build_trigger_view(trigger, attempts=[], include_diagnostics=False)
    assert view["attention_state"] == "paused"
    assert view["next_action"] == "resume_wake_policy"

    # Failed attempt on a consumed one-shot must not be presented as completed.
    failed = _attempt_for(trigger.id, status="failed")
    view = build_trigger_view(trigger, attempts=[failed], include_diagnostics=False)
    assert view["attention_state"] == "paused"


def test_enabled_once_trigger_and_other_types_keep_existing_states():
    from app.services.autonomy_overview import build_trigger_view

    enabled_once = _consumed_once_trigger(enabled=True, fire_count=0)
    view = build_trigger_view(
        enabled_once, attempts=[_attempt_for(enabled_once.id, status="completed")], include_diagnostics=False
    )
    assert view["attention_state"] == "active"

    disabled_cron = SimpleNamespace(
        id=uuid4(),
        name="daily_report",
        type="cron",
        config={"expr": "0 9 * * *"},
        reason="Report",
        is_enabled=False,
        fire_count=5,
        max_fires=None,
        cooldown_seconds=60,
        last_fired_at=None,
        created_at=None,
        expires_at=None,
    )
    view = build_trigger_view(
        disabled_cron, attempts=[_attempt_for(disabled_cron.id, status="completed")], include_diagnostics=False
    )
    assert view["attention_state"] == "paused"


def _delegation_task(*, tenant_id, parent_agent_id, root_user_id, prompt="写本周销售周报\n第二行"):
    return SimpleNamespace(
        id=uuid4(),
        task_type="delegation",
        status="running",
        result_summary=None,
        metadata_json={},
        created_at=datetime.now(timezone.utc),
        started_at=None,
        completed_at=None,
        child_session_id="child-session",
        child_agent_id=uuid4(),
        child_agent_name="周报助手",
        prompt=prompt,
        tenant_id=tenant_id,
        parent_agent_id=parent_agent_id,
        root_user_id=root_user_id,
        root_session_id="root-session",
        delegation_chain_json=[str(parent_agent_id)],
    )


def test_delegation_label_is_the_first_line_collapsed_and_cut():
    from app.services.autonomy_overview import DELEGATION_LABEL_MAX_CHARS, _delegation_label

    assert _delegation_label(None) is None
    assert _delegation_label(" \n\t ") is None
    assert _delegation_label("\n\n  写本周   销售周报 \n第二行") == "写本周 销售周报"
    cut = _delegation_label("字" * 200)
    assert len(cut) == DELEGATION_LABEL_MAX_CHARS and cut.endswith("…")
    assert _delegation_label("字" * DELEGATION_LABEL_MAX_CHARS) == "字" * DELEGATION_LABEL_MAX_CHARS


def test_runtime_task_view_carries_delegation_display_fields_only_when_asked():
    from app.services.autonomy_overview import build_runtime_task_view

    task = _delegation_task(tenant_id=uuid4(), parent_agent_id=uuid4(), root_user_id=uuid4())

    plain = build_runtime_task_view(task)
    assert not {"child_agent_id", "child_agent_name", "label"} & set(plain)

    named = build_runtime_task_view(task, include_delegation=True)
    assert named["child_agent_name"] == "周报助手" and named["child_agent_id"] == str(task.child_agent_id)
    assert named["label"] is None
    assert named["child_session_id"] is None  # only the requester (the label's audience) gets the colleague session

    labelled = build_runtime_task_view(task, include_delegation=True, include_label=True)
    assert labelled["label"] == "写本周销售周报"
    assert labelled["child_session_id"] is None  # the stored "child-session" is not a UUID: no id, no error

    session = uuid4()
    task.child_session_id = session.hex
    assert build_runtime_task_view(task, include_delegation=True)["child_session_id"] is None
    assert build_runtime_task_view(task, include_delegation=True, include_label=True)["child_session_id"] == str(session)


@pytest.mark.asyncio
async def test_operator_override_reads_the_colleague_name_but_never_the_members_instruction(monkeypatch):
    import app.services.autonomy_overview as overview
    from app.core.execution_context import ExecutionPrincipal

    tenant_id, agent_id, member_id, operator_id = uuid4(), uuid4(), uuid4(), uuid4()
    members_task = _delegation_task(tenant_id=tenant_id, parent_agent_id=agent_id, root_user_id=member_id)
    seen = {}

    async def fake_query(_db, **kwargs):
        seen.update(kwargs)
        return [members_task]

    monkeypatch.setattr(overview, "_query_agent_runtime_tasks", fake_query)

    def principal(user_id):
        return ExecutionPrincipal(
            tenant_id=tenant_id, source_agent_id=agent_id, requester_user_id=user_id,
            root_session_id="root-session", origin="rest",
        )

    # The member who asked gets the label, and the read is limited to their own root tasks.
    own = await overview.list_agent_runtime_task_views(
        db=None, agent_id=agent_id, task_type="delegation", status="pending,running", principal=principal(member_id),
    )
    assert seen["root_user_id"] == member_id and seen["status"] == "pending,running"
    assert [view["label"] for view in own] == ["写本周销售周报"]

    # A different member of the same company with access to the agent reads none of it.
    assert await overview.list_agent_runtime_task_views(
        db=None, agent_id=agent_id, task_type="delegation", principal=principal(uuid4()),
    ) == []

    # An audited operator reads the task but only the colleague's name, not the instruction.
    operator = await overview.list_agent_runtime_task_views(
        db=None, agent_id=agent_id, task_type="delegation", principal=principal(operator_id),
        allow_operator_override=True, operator_user_id=operator_id, operator_reason="support ticket 42",
    )
    assert seen["root_user_id"] is None
    assert [(view["child_agent_name"], view["label"]) for view in operator] == [("周报助手", None)]
