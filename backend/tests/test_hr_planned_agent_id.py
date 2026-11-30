"""DB-free unit tests for deterministic HR creation planned_agent_id."""

from __future__ import annotations

import inspect
import uuid
from types import SimpleNamespace

import pytest

from app.api.hr_creation import HrCreationDraftOut
from app.services import hr_provisioning_runner
from app.services.hr_creation_service import hr_creation_draft_payload, planned_hr_agent_id

VECTORS = [
    ("7e57d4a7-0000-4000-8000-000000000002", "58980f3b-8f3b-561f-a1bf-158855a60116"),
    ("7e57d4a7-0000-4000-8000-000000000001", "3982b08a-4b2f-5442-8001-87fd15353b6f"),
    ("11111111-2222-4333-8444-555555555555", "1225487e-7fef-5247-abc7-9c4382be245d"),
    ("a3f1c2d4-9b8e-4f7a-b6c5-d4e3f2a1b0c9", "2a8f5b86-b9ab-5394-a2a0-bb959788ed7c"),
    ("00000000-0000-0000-0000-000000000000", "7ec1c46e-3807-5327-8909-79d567a598e1"),
]


@pytest.mark.parametrize(("draft_id", "expected"), VECTORS)
def test_planned_hr_agent_id_pins_uuid5_vectors(draft_id: str, expected: str) -> None:
    assert str(planned_hr_agent_id(uuid.UUID(draft_id))) == expected
    assert str(planned_hr_agent_id(draft_id)) == expected
    assert str(planned_hr_agent_id(draft_id.upper())) == expected


def test_draft_payload_and_api_schema_expose_planned_agent_id_before_creation() -> None:
    draft_id_str, expected_agent_id = VECTORS[0]
    draft = SimpleNamespace(
        id=uuid.UUID(draft_id_str),
        blueprint_version=1,
        blueprint_hash="sha256:test",
        status="awaiting_confirmation",
        hr_agent_id=uuid.UUID("7e57a9e7-0000-4000-8000-000000000010"),
        session_id=uuid.UUID("8e57a9e7-0000-4000-8000-000000000020"),
        requested_by_user_id=uuid.UUID("11111111-1111-4111-8111-111111111111"),
        expires_at=None,
        created_at=None,
        updated_at=None,
        confirmed_by_user_id=None,
        confirmed_at=None,
        created_agent_id=None,
        provisioning_task_id=None,
        provisioning_json={},
        provisioning_steps=[],
        preview_json={"status": "preview", "blueprint": {"name": "周报助手"}},
        blueprint_json={"name": "周报助手"},
        creation_idempotency_key=None,
        failure_code=None,
        failure_message=None,
        claim_token=None,
        claim_expires_at=None,
    )
    payload = hr_creation_draft_payload(draft)
    assert payload["blueprint_id"] == draft_id_str
    assert payload["created_agent_id"] is None
    assert payload["planned_agent_id"] == expected_agent_id

    validated = HrCreationDraftOut.model_validate(payload)
    assert validated.planned_agent_id == expected_agent_id


def test_provisioning_runner_uses_shared_planned_hr_agent_id_helper() -> None:
    source = inspect.getsource(hr_provisioning_runner)
    assert "planned_hr_agent_id(" in source
    assert "hive://hr-creation/" not in source
