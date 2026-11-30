"""v3 w4 — ``edit_file`` written with ``fs_write``'s argument names, end to end.

Through the real pipeline and settlement: the call edits the file, and its
decision hash matches the effective (canonical) arguments, so the settlement
records a success instead of parking the invocation for reconciliation.
"""

from __future__ import annotations

import pytest

from tests.integration.test_m1g24_workspace_artifact_authority_postgres import (
    native_workspace,  # noqa: F401
)
from tests.integration.test_v3w4_argument_refusal_postgres import _run_and_settle

pytestmark = pytest.mark.usefixtures("migrated_pg_url")


async def test_edit_file_written_with_fs_write_names_settles_as_a_success_with_a_matching_decision(
    native_workspace, owner_sessionmaker,  # noqa: F811
):
    import hashlib

    from app.services.workspace_resource_authority import register_workspace_path

    n = native_workspace
    own = n.root / "workspace" / "own-notes.md"
    own.write_text("one before two\n")
    async with owner_sessionmaker() as db:
        await register_workspace_path(
            db, tenant_id=n.tenant, agent_id=n.agent, path="workspace/own-notes.md", owner_user_id=n.user,
            root_session_id=None, source="fixture", content_hash=hashlib.sha256(own.read_bytes()).hexdigest(),
        )
        await db.commit()
        invocation, raw, trace, result = await _run_and_settle(
            n, db, {"path": "workspace/own-notes.md", "old_string": "before", "new_string": "after"},
        )

        assert own.read_text() == "one after two\n", raw
        assert trace["tool_decision"]["outcome"] == "allow"
        # The settlement accepted the decision against the effective arguments:
        # a hash mismatch would have parked it as needs_reconciliation.
        stored = result.metadata_json["v2_payload"]
        assert stored["outcome"] == "success" and "reason_codes" not in stored
        await db.commit()
        await db.refresh(invocation)
        assert invocation.effect_state == "effect_committed"
        assert trace["effective_arguments"] == {
            "path": "workspace/own-notes.md", "old_text": "before", "new_text": "after",
        }
        assert invocation.provider_arguments_json["old_string"] == "before"
