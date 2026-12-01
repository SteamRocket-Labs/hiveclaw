from __future__ import annotations

from pathlib import Path


BACKEND_ROOT = Path(__file__).resolve().parents[2]
APP_ROOT = BACKEND_ROOT / "app"


def test_legacy_schedule_api_facade_is_removed() -> None:
    # P3 item 7: the /agents/{agent_id}/schedules facade had no caller (the scheduled
    # work page uses the triggers API), so the file is deleted rather than kept as a
    # trigger compatibility layer. There is exactly one schedule runtime: AgentTrigger.
    assert not (APP_ROOT / "api/schedules.py").exists()


def test_legacy_scheduler_runtime_is_removed() -> None:
    assert not (APP_ROOT / "services/scheduler.py").exists()
