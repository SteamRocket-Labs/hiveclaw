"""The stored needs-reconciliation sentence keeps its exact bytes.

runtime_display_status sentences are compared byte for byte against stored records (the delegation failure page, the
terminal-read stop, agent_session_continuation), so a member-facing rewording happens on read, in
frontend/src/pages/session-workbench/runtimeFailurePresentation.ts, never here.
"""

from pathlib import Path
from uuid import uuid4

from app.services.runtime_display_status import (
    _FAILURE_MESSAGES,
    _FIXED_RESULT_SENTENCES,
    _TERMINAL_READ_MESSAGES,
    TERMINAL_TASK_READ_PREFIX,
    delegation_failure_result_page,
    is_delegation_failure_result_page,
    runtime_failure_observation,
)

STORED = "这次任务的结果待确认。"


def test_the_stored_sentence_and_its_terminal_read_form_are_unchanged():
    assert _FAILURE_MESSAGES["task_needs_reconciliation"] == STORED
    assert runtime_failure_observation("needs_reconciliation", {})["reason"] == STORED
    assert TERMINAL_TASK_READ_PREFIX + STORED in _TERMINAL_READ_MESSAGES
    assert STORED in _FIXED_RESULT_SENTENCES


def test_the_delegation_result_page_still_carries_and_recognizes_the_stored_sentence():
    page = delegation_failure_result_page(task_id=str(uuid4()), status="needs_reconciliation", metadata={})
    assert page is not None and page["result"] == STORED
    assert is_delegation_failure_result_page(page)


def test_the_member_card_rewords_exactly_the_sentence_the_backend_stores():
    # v3 w3 item D: the web card prints the stored message, so the frontend maps these exact bytes to plain words.
    # If either side changes, this fails before a member reads the old sentence again.
    source = (Path(__file__).resolve().parents[3] / "frontend/src/pages/session-workbench/runtimeFailurePresentation.ts").read_text()
    assert f"TASK_NEEDS_RECONCILIATION_MESSAGE = '{STORED}'" in source
    assert f"TERMINAL_TASK_READ_PREFIX = '{TERMINAL_TASK_READ_PREFIX}'" in source
