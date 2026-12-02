"""Revalidate canonical delegated results before disclosing their committed bytes."""

import hashlib
import json
import uuid
from contextlib import nullcontext

from sqlalchemy import select

from app.core.source_read_purpose import source_recipient_read
from app.models.agent import Agent
from app.models.chat_artifact import ChatArtifact
from app.models.hr_creation import HrCreationDraft
from app.models.invocation_span import InvocationSpan
from app.models.organization_identity import ContentInputReceipt
from app.models.runtime_task import RuntimeTask
from app.models.session_v2 import SessionCommand, SessionModelResult, SessionToolInvocation, SessionTurnInput
from app.services.content_input_receipts import (
    ContentInputReceiptError,
    _input_row,
    _runtime_input_actor,
    _validate_input_dependencies,
    group_source_read,
    own_history_records,
)
from app.services.runtime_result_store import published_result_summary
from app.services.session_model_inputs import _model_dependencies, _stored_dependencies
from app.services.source_read_queries import (
    RUNTIME_RESULT_FIELDS, SESSION_AUDIENCE_FIELDS, SESSION_ID_FIELDS, SESSION_SOURCE_FIELDS, TRANSCRIPT_EVENT_FIELDS,
    model_input_statement,
)


async def _canonical_checkpoint(db, tenant_id):
    from app.services.content_input_receipts import checkpoint_query

    async def read():
        from sqlalchemy import case, func, or_, true
        from sqlalchemy.orm import aliased
        from app.models.chat_session import ChatSession
        from app.models.chat_transcript_event import ChatTranscriptEvent
        from app.models.runtime_result import RuntimeResultObject
        from app.services.content_input_receipts import checkpoint_rows, _preflight_inputs
        from app.services.source_read_queries import fact_columns, source_uuid

        retained = _preflight_inputs(db)
        runs = set()
        for key, row in (retained or {}).items():
            if isinstance(key, tuple) and key[0] is RuntimeResultObject and row is not None and row.source_kind == "a2a_delegation":
                try:
                    runs.add(uuid.UUID(row.source_run_id))
                except ValueError:
                    pass
        if not runs:
            return None
        candidate = aliased(SessionModelResult)
        latest = select(ChatTranscriptEvent.id).where(ChatTranscriptEvent.tenant_id == tenant_id,
            ChatTranscriptEvent.agent_id == RuntimeTask.child_agent_id, ChatTranscriptEvent.session_id == ChatSession.id,
            ChatTranscriptEvent.run_id == RuntimeTask.id,
            or_(ChatTranscriptEvent.item_kind.is_(None), ChatTranscriptEvent.item_kind != "run")
        ).order_by(ChatTranscriptEvent.sequence.desc()).limit(1).correlate(RuntimeTask, ChatSession).scalar_subquery()
        # Correlated one-id reads keep the live observation driven by selected runs.
        # OFFSET 0 prevents flattening these lookups into tenant-wide hash joins.
        event = aliased(ChatTranscriptEvent, select(*(getattr(ChatTranscriptEvent, name) for name in TRANSCRIPT_EVENT_FIELDS.split())).where(
            ChatTranscriptEvent.id == latest).correlate(RuntimeTask, ChatSession).offset(0).lateral("selected_event"))
        native_id = event.metadata_json["native_final_model_result_id"].astext
        chosen = select(candidate.id).where(candidate.tenant_id == tenant_id, candidate.run_id == RuntimeTask.id,
            candidate.session_id == event.session_id,
            or_((native_id.is_(None) & (candidate.round_committed_event_id == event.id)),
                (native_id.is_not(None) & (candidate.id == source_uuid(native_id))))
        ).limit(1).correlate(RuntimeTask, event).scalar_subquery()
        native = select(SessionModelResult.id).where(SessionModelResult.tenant_id == tenant_id,
            SessionModelResult.run_id == RuntimeTask.id).correlate(RuntimeTask).exists()
        known_snapshots = {key[1]: row.model_request_snapshot_json for key, row in retained.items()
            if isinstance(key, tuple) and key[0] is SessionModelResult
            and getattr(row, "model_request_snapshot_json", None) is not None}
        fields = "id tenant_id session_id run_id round_id turn_id provider_request_id " \
            "model_request_hash state seal_json round_committed_event_id"
        model = aliased(SessionModelResult, select(*(getattr(SessionModelResult, name)
            for name in (fields + " model_request_snapshot_json").split())).where(
                SessionModelResult.id == chosen).correlate(RuntimeTask, event).offset(0).lateral("selected_model"))
        model_fields = fact_columns(model, fields)
        model_fields = model_fields.op("||")(func.jsonb_build_object("model_request_snapshot_json", case((
            model.id.not_in(known_snapshots) & model.state.in_(("sealed", "round_committed")),
            model.model_request_snapshot_json))))
        commit = aliased(ChatTranscriptEvent, select(*(getattr(ChatTranscriptEvent, name) for name in TRANSCRIPT_EVENT_FIELDS.split())).where(
            ChatTranscriptEvent.id == model.round_committed_event_id
        ).correlate(model).offset(0).lateral("selected_commit"))
        statement = select(fact_columns(RuntimeTask, RUNTIME_RESULT_FIELDS),
            fact_columns(ChatSession, SESSION_ID_FIELDS), fact_columns(event, TRANSCRIPT_EVENT_FIELDS),
            model_fields, fact_columns(commit, TRANSCRIPT_EVENT_FIELDS),
            native, RuntimeTask.id).select_from(RuntimeTask).outerjoin(ChatSession,
                (ChatSession.id == source_uuid(RuntimeTask.child_session_id)) & (ChatSession.tenant_id == tenant_id)
                & (ChatSession.agent_id == RuntimeTask.child_agent_id)).outerjoin(event, true()).outerjoin(
                    model, true()).outerjoin(commit,
                        true()).where(
                            RuntimeTask.tenant_id == tenant_id, RuntimeTask.task_type == "delegation", RuntimeTask.id.in_(runs))
        vector = await checkpoint_rows(db, "canonical_delegation", statement, lambda row: row[6],
            binding=(tenant_id,), entities={0: RuntimeTask, 1: ChatSession, 2: ChatTranscriptEvent,
                3: SessionModelResult, 4: ChatTranscriptEvent})
        for row in (vector or {}).values():
            model = row[3]
            if model is not None and model.id in known_snapshots:
                model.model_request_snapshot_json = known_snapshots[model.id]
        return vector

    return await checkpoint_query(db, 'canonical_delegation', read, binding=(tenant_id,))


def _return_routes(db, kind):
    from app.models.runtime_result import RuntimeResultIntegrationPage
    from app.services.content_input_receipts import checkpoint_source_ids, _preflight_inputs

    routes = set()
    retained = _preflight_inputs(db) or {}
    for raw in checkpoint_source_ids(kind):
        try:
            if kind == "runtime_result_page":
                page = retained.get((RuntimeResultIntegrationPage, uuid.UUID(raw)))
                if page is not None:
                    routes.add((page.parent_agent_id, page.parent_session_id))
            else:
                agent, session, *_rest = raw.split("\n")
                routes.add((uuid.UUID(agent), uuid.UUID(session)))
        except (ValueError, TypeError):
            pass
    return routes


async def _return_session_checkpoint(db, tenant_id, kind, user, request):
    from app.models.chat_session import ChatSession
    from app.services.content_input_receipts import checkpoint_rows, _source_reader_hint
    from app.services.source_read_queries import source_reader_facts_statement, fact_columns

    reader = _source_reader_hint(user, request)
    from app.services.content_input_receipts import checkpoint_query

    if reader is None:
        return None
    async def read():
        routes = _return_routes(db, kind)
        if reader is None or getattr(reader, "id", None) is None or getattr(reader, "role", None) == "platform_admin" or not routes:
            return None
        statement = source_reader_facts_statement(reader, ChatSession.agent_id, source=ChatSession).add_columns(
            fact_columns(ChatSession, SESSION_SOURCE_FIELDS), ChatSession.id
        ).where(ChatSession.tenant_id == tenant_id, ChatSession.id.in_({session for _agent, session in routes}))
        return await checkpoint_rows(db, "return_session", statement, lambda row: row[6],
            binding=(tenant_id, reader.id, kind), entities={0: Agent, 5: ChatSession})

    return await checkpoint_query(db, "return_session", read, binding=(tenant_id, reader.id, kind))


async def _publication_checkpoint(db, result, agent_id, session_id, user_id):
    from app.services.content_input_receipts import checkpoint_query

    async def read():
        from sqlalchemy import column, values, func, String, cast
        from sqlalchemy.dialects.postgresql import UUID
        from app.models.runtime_result import RuntimeResultIntegrationPage, RuntimeResultObject
        from app.models.runtime_notification_outbox import RuntimeNotificationOutbox
        from app.services.content_input_receipts import checkpoint_source_ids, checkpoint_rows, _preflight_inputs

        retained = _preflight_inputs(db) or {}
        bindings = set()
        for raw in checkpoint_source_ids("runtime_result"):
            try:
                agent, session, identity = (uuid.UUID(part) for part in raw.split("\n"))
                original = retained.get((RuntimeResultObject, identity))
                if original is not None:
                    bindings.add((identity, agent, session, original.sha256))
            except (ValueError, TypeError):
                pass
        if (result.id, agent_id, session_id, result.sha256) not in bindings:
            return None
        refs = values(column("result", UUID), column("agent", UUID), column("session", UUID), column("sha256", String),
            name="result_routes").data(list(bindings))
        ref = "runtime-result://" + cast(refs.c.result, String) + "/" + refs.c.sha256
        outbox = select(RuntimeNotificationOutbox.id).where(RuntimeNotificationOutbox.tenant_id == result.tenant_id,
            RuntimeNotificationOutbox.result_object_id == refs.c.result, RuntimeNotificationOutbox.result_ref == ref,
            RuntimeNotificationOutbox.parent_agent_id == refs.c.agent, RuntimeNotificationOutbox.parent_session_id == refs.c.session,
            RuntimeNotificationOutbox.parent_user_id == user_id).correlate(refs).exists()
        page = select(RuntimeResultIntegrationPage.id).where(RuntimeResultIntegrationPage.tenant_id == result.tenant_id,
            RuntimeResultIntegrationPage.parent_agent_id == refs.c.agent, RuntimeResultIntegrationPage.parent_session_id == refs.c.session,
            RuntimeResultIntegrationPage.parent_user_id == user_id,
            RuntimeResultIntegrationPage.manifest_json["items"].contains(func.jsonb_build_array(
                func.jsonb_build_object("result_ref", ref)))).correlate(refs).exists()
        return await checkpoint_rows(db, "return_publication", select(refs.c.result, refs.c.agent, refs.c.session, outbox | page),
            lambda row: tuple(row[:3]), binding=(result.tenant_id, user_id))

    return await checkpoint_query(db, "return_publication", read, binding=(result.tenant_id, user_id), accept=lambda rows: (result.id, agent_id, session_id) in rows)


async def _result_work_checkpoint(db, task, requester):
    from app.services.content_input_receipts import checkpoint_query

    async def read():
        from sqlalchemy import cast, column, values
        from sqlalchemy.dialects.postgresql import UUID
        from app.models.chat_session import ChatSession
        from app.services.content_input_receipts import checkpoint_rows
        from app.services.source_read_queries import fact_columns

        canonical = await _canonical_checkpoint(db, task.tenant_id)
        if canonical is None or task.id not in canonical:
            return None
        bindings = []
        for row in canonical.values():
            source = row[0]
            try:
                bindings.append((source.id, source.child_agent_id, source.parent_agent_id,
                    uuid.UUID(source.parent_session_id), source.root_user_id))
            except (ValueError, TypeError):
                pass
        refs = values(column("task", UUID), column("child", UUID), column("parent", UUID),
            column("session", UUID), column("user", UUID), name="delegation_returns").data(bindings)
        draft_id = select(HrCreationDraft.id).where(HrCreationDraft.tenant_id == task.tenant_id,
            HrCreationDraft.created_agent_id == refs.c.child, HrCreationDraft.hr_agent_id == refs.c.parent,
            HrCreationDraft.session_id == refs.c.session, HrCreationDraft.requested_by_user_id == cast(refs.c.user, UUID)
        ).limit(1).correlate(refs).scalar_subquery()
        # Read exactly the creation plan and authorization fields used below.
        statement = select(refs.c.task, fact_columns(HrCreationDraft,
            "id tenant_id hr_agent_id session_id requested_by_user_id status blueprint_version blueprint_hash "
            "blueprint_json preview_json confirmed_by_user_id confirmed_at provisioning_task_id created_agent_id"),
            fact_columns(Agent, "id tenant_id owner_user_id deleted_at deactivated_at"),
            fact_columns(ChatSession, SESSION_AUDIENCE_FIELDS)).select_from(refs).outerjoin(
                HrCreationDraft, HrCreationDraft.id == draft_id).outerjoin(Agent, Agent.id == refs.c.child).outerjoin(
                    ChatSession, ChatSession.id == refs.c.session)
        return await checkpoint_rows(db, "result_work", statement, lambda row: row[0],
            binding=(task.tenant_id, requester.id), entities={1: HrCreationDraft, 2: Agent, 3: ChatSession})

    return await checkpoint_query(db, 'result_work', read, binding=(task.tenant_id, requester.id))


async def _published_owned_delegation_input(
    db, dependency, task, *, receipt_ids=frozenset(), input_receipt_ids=frozenset()
):
    kind, source_id = dependency["source_kind"], dependency["source_id"]
    from app.services.content_input_receipts import _input_row
    if kind == "explicit_memory":
        from app.services.content_input_receipts import _preflight_inputs

        try:
            uuid.UUID(task.child_session_id)
            identity = uuid.UUID(source_id)
            binding = (_preflight_inputs(db) or {}).get(("memory_receipt_binding", identity))
            ref = binding.carrier_ref if binding is not None else await db.scalar(
                select(ContentInputReceipt.carrier_ref).where(
                    ContentInputReceipt.id == identity,
                    ContentInputReceipt.tenant_id == task.tenant_id,
                    ContentInputReceipt.carrier_kind == "explicit_memory",
                )
            )
            return bool(ref) and uuid.UUID(ref.split("\n", 1)[0]) == task.child_agent_id
        except (ValueError, TypeError):
            return False
    if kind == "agent_directory_observation":
        from app.services.agent_directory_sources import _load

        row, _proof, _reader = await _load(db, tenant_id=task.tenant_id, dependency=dependency)
        return (
            row.agent_id == task.child_agent_id
            and row.session_id == str(uuid.UUID(task.child_session_id))
            and row.runtime_task_id == task.id
            and row.user_id == task.root_user_id
        )
    if kind in {
        "agent_identity",
        "agent_context_resource",
        "agent_resident_memory",
        "agent_platform_skill_file",
        "owner_action_policy",
    }:
        try:
            agent_id = uuid.UUID(source_id.split("\n")[0])
        except ValueError:
            return False
        ref = source_id.split("\n")[1:]
        allowed = {
            "agent_identity": {"identity"},
            "agent_context_resource": {"channels", "soul", "a2a-collaborators"},
            "agent_resident_memory": {"memory/self/self.md"},
        }
        return agent_id == task.child_agent_id and (
            kind in {"agent_platform_skill_file", "owner_action_policy"} or bool(ref) and ref[0] in allowed[kind]
        )
    if kind == "session_tool_invocation":
        try:
            child_session_id = uuid.UUID(task.child_session_id)
            row = await _input_row(db, SessionToolInvocation, uuid.UUID(source_id))
        except ValueError:
            return False
        if (
            row is None
            or row.tenant_id != task.tenant_id
            or row.run_id != task.id
            or row.session_id != child_session_id
        ):
            return False
        from app.services.runtime_tool_timeout_sources import native_tool_timeout_bound

        if await native_tool_timeout_bound(db, agent_id=task.child_agent_id, invocation=row):
            return True
        if row.tool_name in {
            "write_file",
            "fs_write",
            "run_command",
            "execute_code",
            "ask_user_question",
            "browser_manage",
            "browser_observe",
            "browser_action",
        }:
            return True
        from app.services.work_ledger_tool_sources import LEDGER_RESULT_TOOLS, ledger_result_sources

        ledger_read = row.tool_name in LEDGER_RESULT_TOOLS
        directory_read = row.tool_name in {"list_files", "fs_list", "glob_search"}
        search_read = row.tool_name == "grep_search"
        clock_read = row.tool_name == "get_current_time"
        memory_read = row.tool_name in {"search_memory", "load_memory"}
        if (
            not ledger_read
            and not directory_read
            and not search_read
            and not clock_read
            and not memory_read
            and row.tool_name not in {"read_file", "read_document", "fs_read", "office_document_view",
                "office_document_query", "office_document_validate", "office_document_dump"}
        ):
            return False
        from app.models.chat_transcript_event import ChatTranscriptEvent
        from app.services.content_input_receipts import load_native_read_denial_evidence, load_workspace_input_evidence
        from app.services.session_semantic_history import _event_payload

        event = await db.scalar(
            select(ChatTranscriptEvent).where(
                ChatTranscriptEvent.id == row.result_event_id,
                ChatTranscriptEvent.tenant_id == task.tenant_id,
                ChatTranscriptEvent.agent_id == task.child_agent_id,
                ChatTranscriptEvent.session_id == row.session_id,
                ChatTranscriptEvent.run_id == task.id,
                ChatTranscriptEvent.invocation_id == row.id,
            )
        )
        payload = _event_payload(event) if event else {}
        model = (await db.execute(
            model_input_statement().where(
                SessionModelResult.tenant_id == task.tenant_id,
                SessionModelResult.session_id == row.session_id,
                SessionModelResult.run_id == task.id,
                SessionModelResult.provider_request_id == row.provider_request_id,
            )
        )).first()
        if model is None:
            return False
        if memory_read:
            from app.models.chat_session import ChatSession
            from app.services.explicit_memory_tool_sources import memory_result_sources

            child_session = await _input_row(db, ChatSession, row.session_id)
            if child_session is None or child_session.session_kind != "delegation_run":
                return False
            _sources, complete = await memory_result_sources(
                db,
                tenant_id=task.tenant_id,
                agent_id=task.child_agent_id,
                invocation=row,
                model=model,
                content_hash=payload.get("content_hash"),
            )
            return complete
        if clock_read:
            from app.services.content_input_receipts import load_native_clock_read_evidence

            pointer = (payload.get("metadata") or {}).get("native_clock_read_receipt")
            if not isinstance(pointer, dict) or pointer.get("status") != "verified":
                return False
            try:
                return pointer == await load_native_clock_read_evidence(
                    db,
                    agent_id=task.child_agent_id,
                    invocation=row,
                    model_result=model,
                    arguments=row.effective_arguments_json or row.provider_arguments_json,
                    content_hash=payload.get("content_hash"),
                    capture={"status": "captured", "receipt_ref": pointer.get("evidence_ref")},
                )
            except (ContentInputReceiptError, KeyError, TypeError, ValueError):
                return False
        if search_read:
            from app.services.content_input_receipts import load_workspace_execution_input_evidence

            try:
                _ref, sources = await load_workspace_execution_input_evidence(
                    db,
                    agent_id=task.child_agent_id,
                    invocation=row,
                    model_result=model,
                    arguments=row.effective_arguments_json or row.provider_arguments_json,
                    content_hash=payload.get("content_hash"),
                )
                return all(uuid.UUID(source["source_id"]) in receipt_ids for source in sources)
            except (ContentInputReceiptError, KeyError, TypeError, ValueError):
                return False
        if ledger_read:
            _sources, complete = await ledger_result_sources(
                db,
                tenant_id=task.tenant_id,
                agent_id=task.child_agent_id,
                invocation=row,
                model=model,
                content_hash=payload.get("content_hash"),
            )
            return complete
        if directory_read:
            from app.services.content_input_receipts import (
                load_native_directory_read_evidence,
                load_native_empty_read_evidence,
            )

            metadata = payload.get("metadata") or {}
            directory = "native_directory_read_receipt" in metadata
            pointer = metadata.get("native_directory_read_receipt" if directory else "native_empty_read_receipt")
            if not isinstance(pointer, dict) or pointer.get("status") != "verified":
                return False
            try:
                loader = load_native_directory_read_evidence if directory else load_native_empty_read_evidence
                return pointer == await loader(
                    db,
                    agent_id=task.child_agent_id,
                    invocation=row,
                    model_result=model,
                    arguments=row.effective_arguments_json or row.provider_arguments_json,
                    content_hash=payload.get("content_hash"),
                    capture={"status": "captured", "receipt_ref": pointer.get("evidence_ref")},
                )
            except (ContentInputReceiptError, KeyError, TypeError, ValueError):
                return False
        pointer = (payload.get("metadata") or {}).get("native_read_denial_receipt")
        if pointer is not None:
            if (
                row.effect_state not in {"effect_committed", "failed"}
                or not isinstance(pointer, dict)
                or pointer.get("status") != "verified"
            ):
                return False
            try:
                return pointer == await load_native_read_denial_evidence(
                    db,
                    agent_id=task.child_agent_id,
                    invocation=row,
                    model_result=model,
                    arguments=row.effective_arguments_json or row.provider_arguments_json,
                    content_hash=payload.get("content_hash"),
                    capture={"status": "captured", "receipt_ref": pointer.get("evidence_ref")},
                )
            except (ContentInputReceiptError, KeyError, TypeError, ValueError):
                return False
        pointer = (payload.get("metadata") or {}).get("workspace_input_receipt")
        if not isinstance(pointer, dict):
            return False
        try:
            bound = await load_workspace_input_evidence(
                db,
                agent_id=task.child_agent_id,
                invocation=row,
                model_result=model,
                arguments=row.effective_arguments_json or row.provider_arguments_json,
                content_hash=payload.get("content_hash"),
                capture={"status": "captured", "receipt_ref": pointer.get("evidence_ref")},
            )
            return bound == pointer and (bound["content_input_receipt_id"] is None
                or uuid.UUID(bound["content_input_receipt_id"]) in receipt_ids
                or uuid.UUID(bound["content_input_receipt_id"]) in input_receipt_ids)
        except (ContentInputReceiptError, KeyError, TypeError, ValueError):
            return False
    if kind == "session_command":
        from app.models.chat_transcript_event import ChatTranscriptEvent

        try:
            command_id = uuid.UUID(source_id)
        except ValueError:
            return False
        command = await _input_row(db, SessionCommand, command_id)
        if command is None or command.tenant_id != task.tenant_id or command.session_id != uuid.UUID(task.child_session_id):
            return False
        pair = (
            await db.execute(
                select(SessionTurnInput, SessionCommand)
                .join(SessionCommand, SessionCommand.id == SessionTurnInput.command_id)
                .where(
                    SessionCommand.id == command_id,
                    SessionCommand.tenant_id == task.tenant_id,
                    SessionCommand.session_id == uuid.UUID(task.child_session_id),
                    SessionCommand.namespace == "human_input",
                    SessionCommand.command_kind == "answer_request",
                    SessionCommand.principal_type == "user",
                    SessionCommand.principal_id == task.root_user_id,
                    SessionTurnInput.tenant_id == task.tenant_id,
                    SessionTurnInput.session_id == SessionCommand.session_id,
                    SessionTurnInput.intent == "answer_request",
                    SessionTurnInput.target_run_id == task.id,
                    SessionTurnInput.status == "applied",
                )
            )
        ).first()
        if pair is None:
            return False
        answer, command = pair
        question = await db.scalar(
            select(ChatTranscriptEvent)
            .where(
                ChatTranscriptEvent.tenant_id == task.tenant_id,
                ChatTranscriptEvent.session_id == answer.session_id,
                ChatTranscriptEvent.run_id == task.id,
                ChatTranscriptEvent.item_kind == "user_question",
                ChatTranscriptEvent.item_id == answer.request_item_id,
                ChatTranscriptEvent.input_id == answer.id,
                ChatTranscriptEvent.lifecycle == "completed",
            )
            .order_by(ChatTranscriptEvent.sequence.desc())
            .limit(1)
        )
        payload = (question.metadata_json or {}).get("v2_payload") or {} if question else {}
        return (
            payload.get("requested_by_user_id") == str(task.root_user_id)
            and payload.get("answer_input_revision") == answer.revision
            and (command.target_json or {}).get("request_item_id") == str(answer.request_item_id)
        )
    if kind in {"session_actor_identity", "delegation_context"}:
        try:
            row = await _input_row(db, InvocationSpan, uuid.UUID(source_id))
        except ValueError:
            return False
        return (
            row is not None
            and row.tenant_id == task.tenant_id
            and row.agent_id == task.child_agent_id
            and row.session_id == str(uuid.UUID(task.child_session_id))
        )
    return False


async def load_canonical_result_sources(db, result_object):
    if result_object.source_kind == "employee_creation":
        return await _load_creation_result_sources(db, result_object)
    if result_object.source_kind == "approval":
        return await _load_company_result_sources(db, result_object)
    if result_object.source_kind == "a2a_continuation":
        return await _load_continuation_result_sources(db, result_object)
    if result_object.source_kind != "a2a_delegation":
        return False  # Legacy/non-model results retain unknown dependency coverage.
    try:
        task_id = uuid.UUID(result_object.source_run_id)
    except ValueError:
        return False
    vector = await _canonical_checkpoint(db, result_object.tenant_id)
    current = vector.get(task_id) if vector is not None else None
    task = current[0] if current is not None else await db.scalar(
        select(RuntimeTask).where(
            RuntimeTask.id == task_id,
            RuntimeTask.tenant_id == result_object.tenant_id,
            RuntimeTask.task_type == "delegation",
        )
    )
    if task is None:
        return False
    native = (True if current[5] else None) if current is not None else await db.scalar(
        select(SessionModelResult.id)
        .where(SessionModelResult.tenant_id == task.tenant_id, SessionModelResult.run_id == task.id)
        .limit(1)
    )
    if native is None:
        return False
    if task.status != "completed":
        raise ContentInputReceiptError(
            "runtime_result_sources_unbound", "The delegated result is not a canonical completion.", 503
        )
    from app.services.direct_invocation_terminal_boundary_processor import _build_direct_terminal_spec
    from app.services.runtime_terminal_boundary_outbox import TerminalBoundaryCanonicalMismatch

    try:
        spec = await _build_direct_terminal_spec(db, task, **({"source_rows": current[1:5]} if current is not None else {}))
    except (TerminalBoundaryCanonicalMismatch, RuntimeError) as exc:
        raise ContentInputReceiptError(
            "runtime_result_sources_unbound", "Reconcile the canonical delegated result before reading it.", 503
        ) from exc
    statement = model_input_statement().where(
        SessionModelResult.tenant_id == task.tenant_id,
        SessionModelResult.run_id == task.id,
        SessionModelResult.session_id == spec.terminal_event.session_id,
    )
    # The terminal spec has verified this publication's exact model binding.
    # A final message follows its round commit; it is not the round event itself.
    native_final_id = (spec.terminal_event.metadata_json or {}).get("native_final_model_result_id")
    if native_final_id is not None:
        statement = statement.where(SessionModelResult.id == uuid.UUID(str(native_final_id)))
    else:
        statement = statement.where(SessionModelResult.round_committed_event_id == spec.terminal_event.id)
    model = current[3] if current is not None else (await db.execute(statement)).first()
    return await _canonical_result_inputs(db, result_object, task, model)


async def _canonical_result_inputs(db, result_object, task, model):
    dependencies, complete = _model_dependencies(model) if model else ([], False)
    if not complete or task.status != "completed":
        raise ContentInputReceiptError(
            "runtime_result_sources_unbound", "The delegated result has incomplete input sources.", 503
        )
    if (
        hashlib.sha256(bytes(result_object.payload_bytes)).hexdigest() != result_object.sha256
        or len(result_object.payload_bytes) != result_object.size_bytes
    ):
        raise ContentInputReceiptError("content_source_changed", "The committed result bytes have changed.", 403)
    payload = json.loads(bytes(result_object.payload_bytes).decode(result_object.encoding))
    if payload.get("summary") != published_result_summary(task):
        raise ContentInputReceiptError(
            "runtime_result_source_changed", "The result does not match its canonical completion.", 409
        )
    receipt_ids, returned_sources, artifact_dependencies = set(), set(), []
    for part in payload.get("artifacts") or []:
        try:
            artifact_id = uuid.UUID(part.get("source_artifact_id") or part["artifact_id"])
            artifact = await db.get(ChatArtifact, artifact_id, populate_existing=True)
            snapshot = artifact.snapshot_json if artifact else {}
            receipt = await db.get(
                ContentInputReceipt, uuid.UUID(snapshot["content_input_receipt_id"]), populate_existing=True
            )
        except (ValueError, KeyError, TypeError, AttributeError) as exc:
            raise ContentInputReceiptError(
                "runtime_result_artifact_unverified", "Reconcile the original artifact source pin.", 503
            ) from exc
        if (
            artifact is None
            or artifact.tenant_id != task.tenant_id
            or artifact.agent_id != task.child_agent_id
            or artifact.runtime_task_id != task.id
            or artifact.session_id != uuid.UUID(task.child_session_id)
            or artifact.path != part.get("path")
            or artifact.snapshot_hash != part.get("revision_id")
            or snapshot.get("preview_content") != part.get("preview_snapshot_content")
            or receipt is None
            or receipt.tenant_id != task.tenant_id
            or receipt.carrier_kind != "workspace_artifact"
            or receipt.carrier_ref != f"{artifact.agent_id}\n{artifact.path}"
            or receipt.content_sha256 != snapshot.get("content_hash")
        ):
            raise ContentInputReceiptError(
                "runtime_result_artifact_unverified",
                "The returned artifact no longer matches its original source pin.",
                503,
            )
        receipt_ids.add(receipt.id)
        returned_sources.add((str(receipt.id), receipt.content_sha256))
        artifact_dependencies.extend(receipt.dependencies_json)
    # A read of the exact returned version is already represented by its artifact pin.
    # Keep every carrier's inputs, including a real self-reference, in the source graph.
    dependencies = [
        source
        for source in dependencies
        if not (
            source["source_kind"] == "workspace_artifact"
            and (source["source_id"], source["source_version"]) in returned_sources
        )
    ] + artifact_dependencies
    dependencies = _stored_dependencies(dependencies)
    if dependencies is None:
        raise ContentInputReceiptError(
            "runtime_result_sources_unbound", "The result's input source inventory is invalid.", 503
        )
    return task, dependencies, receipt_ids


async def _load_continuation_result_sources(db, result):
    """Reuse the child's durable delegation route and committed Web terminal."""
    from types import SimpleNamespace
    from app.models.chat_session import ChatSession
    from app.models.session_v2 import SessionRunOutcome
    from app.services.session_v2_persistence import _validate_a2a_delegation_peer_binding
    from app.services.web_terminal_boundary_processor import build_web_terminal_boundary_binding
    from app.services.runtime_terminal_boundary_outbox import TerminalBoundaryCanonicalMismatch
    from app.services.runtime_result_store import encode_runtime_result_payload, runtime_result_object_id

    try:
        task = await db.get(RuntimeTask, uuid.UUID(result.source_run_id), populate_existing=True)
        if (task is None or task.tenant_id != result.tenant_id or task.task_type != "a2a_continuation"
            or task.status != "completed" or task.child_agent_id != task.parent_agent_id
            or task.child_session_id != task.parent_session_id):
            return None
        child = await db.get(ChatSession, uuid.UUID(task.child_session_id), populate_existing=True)
        agent = await db.get(Agent, task.child_agent_id, populate_existing=True)
        if child is None or agent is None:
            return None
        requester, delegation = await _validate_a2a_delegation_peer_binding(db, session=child, agent=agent,
            peer_agent_id=child.peer_agent_id, delegation_runtime_task_id=child.runtime_task_id)
        if (task.root_user_id != requester.id
            or not await runtime_result_publication_bound(db, result=result, agent_id=delegation.parent_agent_id,
                session_id=uuid.UUID(delegation.parent_session_id), user_id=requester.id)):
            return None
        outcome = await db.scalar(select(SessionRunOutcome).where(SessionRunOutcome.tenant_id == task.tenant_id,
            SessionRunOutcome.run_id == task.id, SessionRunOutcome.session_id == child.id,
            SessionRunOutcome.state == "terminal_committed"))
        if outcome is None:
            return None
        binding = await build_web_terminal_boundary_binding(db, tenant_id=task.tenant_id, runtime_task_id=task.id,
            agent_id=agent.id, session_id=child.id, event_kind="turn_stop", terminal_status="completed",
            authority_ref="session_run_outcome", authority_id=outcome.id)
        model = (await db.execute(model_input_statement().where(
            SessionModelResult.id == uuid.UUID(binding["terminal_result_id"])))).first()
        summary = model.seal_json["semantic_content"]
        # The publisher replaces the task summary with a result reference and
        # appends these three navigation fields after encoding the answer.
        metadata = {key: value for key, value in (task.metadata_json or {}).items()
            if key not in {"runtime_result_ref", "runtime_result_sha256", "runtime_result_size_bytes"}}
        if (result.id != runtime_result_object_id(
            tenant_id=task.tenant_id, source_kind="a2a_continuation", source_run_id=str(task.id), sha256=result.sha256)
            or not any(bytes(result.payload_bytes) == encode_runtime_result_payload(summary=summary.strip(),
                artifacts=list(metadata.get("artifacts") or []), metadata=extra).payload_bytes
                for extra in (metadata, {**metadata, "reconciled_from_terminal_runtime_task": True}))):
            return None
        # Continuation tasks execute on the child; source validation consumes
        # the original delegation's return route without mutating either row.
        published = SimpleNamespace(**{key: getattr(task, key) for key in (
            "id", "tenant_id", "status", "child_agent_id", "child_session_id", "root_user_id",
            "root_runtime_task_id", "machine_credential_id", "root_external_principal_id", "prompt")},
            parent_agent_id=delegation.parent_agent_id, parent_session_id=delegation.parent_session_id,
            result_summary=summary.strip())
        return await _canonical_result_inputs(db, result, published, model)
    except (ContentInputReceiptError, TerminalBoundaryCanonicalMismatch, PermissionError,
        ValueError, TypeError, KeyError, AttributeError):
        return None


async def _load_creation_result_sources(db, result):
    """Verify a completed native provisioning receipt against its original creator and exact producer."""
    from app.models.runtime_notification_outbox import RuntimeNotificationOutbox
    from app.services.delegation_input_origin import load_employee_creation_dependencies
    from app.services.employee_first_task import creation_receipt_notification
    from app.services.runtime_notification_outbox import _normalized_base_values
    from app.services.runtime_result_store import (
        decode_runtime_result_payload,
        encode_runtime_result_payload,
        runtime_result_object_id,
    )

    try:
        payload = decode_runtime_result_payload(bytes(result.payload_bytes))
        draft = await db.get(HrCreationDraft, uuid.UUID(payload["metadata"]["draft_id"]), populate_existing=True)
        task = await db.get(RuntimeTask, uuid.UUID(result.source_run_id), populate_existing=True)
        if (
            draft is None
            or task is None
            or draft.tenant_id != result.tenant_id
            or task.tenant_id != result.tenant_id
            or draft.status != "completed"
            or task.status != "completed"
            or draft.provisioning_task_id != task.id
            or str(task.id) != result.source_run_id
            or task.task_type != "hr_provisioning"
        ):
            return False
        original = await load_employee_creation_dependencies(db, draft=draft)
        if original is None or not original[1]:
            return False
        notification = await creation_receipt_notification(db, draft, task)
        if notification is None:
            return False
        values = _normalized_base_values(notification)
        encoded = encode_runtime_result_payload(
            summary=values["summary"], artifacts=values["artifacts"], metadata=values["metadata"]
        )
        if encoded.payload_bytes != bytes(result.payload_bytes):
            # Results stored before the member-facing summary rewrite keep the
            # legacy bytes; they verify against the same re-derivation.
            legacy = await creation_receipt_notification(db, draft, task, legacy_summary=True)
            if legacy is None:
                return False
            legacy_values = _normalized_base_values(legacy)
            encoded = encode_runtime_result_payload(
                summary=legacy_values["summary"], artifacts=legacy_values["artifacts"], metadata=legacy_values["metadata"]
            )
        row = await db.get(RuntimeNotificationOutbox, values["id"], populate_existing=True)
        if (
            row is None
            or any(
                getattr(row, key) != values[key]
                for key in (
                    "tenant_id",
                    "source_kind",
                    "source_run_id",
                    "parent_session_id",
                    "parent_agent_id",
                    "parent_user_id",
                    "terminal_status",
                    "task_type",
                    "delivery_mode",
                )
            )
            or row.root_runtime_task_id != uuid.UUID(str(notification.root_runtime_task_id))
            or row.result_object_id != result.id
            or row.result_sha256 != result.sha256
            or row.result_size_bytes != result.size_bytes
            or row.result_ref != f"runtime-result://{result.id}/{result.sha256}"
            or row.artifact_count != 0
            or encoded.payload_bytes != bytes(result.payload_bytes)
            or encoded.sha256 != result.sha256
            or encoded.size_bytes != result.size_bytes
            or result.id
            != runtime_result_object_id(
                tenant_id=result.tenant_id,
                source_kind="employee_creation",
                source_run_id=result.source_run_id,
                sha256=result.sha256,
            )
        ):
            return False
        first_id = values["metadata"].get("first_task_runtime_id")
        if first_id is not None:
            first = await db.get(RuntimeTask, uuid.UUID(first_id), populate_existing=True)
            if (
                first is None
                or first.id != uuid.uuid5(draft.id, "explicit-first-task.v1")
                or first.tenant_id != draft.tenant_id
                or first.parent_agent_id != draft.hr_agent_id
                or first.parent_session_id != str(draft.session_id)
                or first.child_agent_id != draft.created_agent_id
                or first.root_user_id != draft.requested_by_user_id
                or first.root_runtime_task_id != row.root_runtime_task_id
            ):
                return False
        return task, original[0], set()
    except (ValueError, TypeError, KeyError, AttributeError):
        # Legacy or changed observations remain readable with unknown source coverage.
        return False


async def _load_company_result_sources(db, result):
    from app.models.audit import ApprovalRequest
    from app.models.chat_session import ChatSession
    from app.models.runtime_notification_outbox import RuntimeNotificationOutbox
    from app.services.approval_ticket import ApprovalTicketError
    from app.services.runtime_result_store import decode_runtime_result_payload, encode_runtime_result_payload
    from app.services.session_approval import group_approval_origin
    from app.services.session_model_inputs import _origin_dependencies
    from app.services.feishu_read_receipts import FEISHU_RESULT_TOOLS, load_approved_feishu_result
    from app.services.approval_execution_runtime import approval_notification_summary

    try:
        payload = decode_runtime_result_payload(bytes(result.payload_bytes))
        approval = await db.get(ApprovalRequest, uuid.UUID(str(payload["metadata"]["approval_id"])))
        session = await db.get(ChatSession, uuid.UUID(str(payload["metadata"]["origin_session_id"])))
        if session is None:
            return False
        if approval is None or approval.tenant_id != result.tenant_id or session.tenant_id != result.tenant_id:
            raise ValueError("ticket_scope_mismatch")
        office = approval.tool_name in FEISHU_RESULT_TOOLS
        workspace_office = approval.tool_name in {"office_document_create", "office_document_apply"}
        machine = approval.requested_by is None and approval.requested_by_external_principal_id is not None
        row = await db.get(RuntimeNotificationOutbox, uuid.UUID(approval.execution_receipt["continuation_outbox_id"]))
        if (
            row is None
            or row.result_object_id != result.id
            or row.source_kind != "approval"
            or row.source_run_id != result.source_run_id
            or row.parent_session_id != session.id
            or row.parent_agent_id != approval.agent_id
            or row.parent_user_id != approval.requested_by
            or row.source_run_id != str(approval.execution_task_id or approval.id)
        ):
            raise ValueError("ticket_return_mismatch")
        encoded = encode_runtime_result_payload(
            summary=payload["summary"], artifacts=payload["artifacts"], metadata=payload["metadata"]
        )
        if (
            encoded.payload_bytes != bytes(result.payload_bytes)
            or encoded.sha256 != result.sha256
            or encoded.size_bytes != result.size_bytes
            or row.result_sha256 != result.sha256
            or row.result_size_bytes != result.size_bytes
            or payload["metadata"].get("approval_status") != approval.execution_status
            or payload["metadata"].get("tool_name") != approval.tool_name
        ):
            raise ValueError("ticket_result_changed")
        origin, invocation, _event = await group_approval_origin(db, session=session, approval=approval)
        if machine:
            from app.services.machine_runtime_authority import machine_approval_return_actor

            await machine_approval_return_actor(
                db, session=session, rows=[row], root_runtime_task_id=row.root_runtime_task_id
            )
        dependencies, complete = await _origin_dependencies(
            db, tenant_id=result.tenant_id, agent_id=session.agent_id, ref=f"session-tool-result:{invocation.id}"
        )
        task = await db.get(RuntimeTask, approval.execution_task_id) if approval.execution_task_id else origin
        expected_summary = str(
            approval.execution_result or (task.result_summary if task and approval.execution_task_id else None) or ""
        )
        if payload["metadata"].get("result_semantics") == "approval_status":
            expected_summary = approval_notification_summary(
                approval.execution_status, expected_summary, approval.execution_receipt
            )
        if (
            not complete
            or task is None
            or task.root_user_id != approval.requested_by
            or task.parent_session_id != str(session.id)
            or task.parent_agent_id != session.agent_id
            or approval.execution_status
            not in {"succeeded", "failed", "needs_reapproval", "needs_reconciliation", "rejected"}
            or payload["summary"] != (expected_summary or f"Approval execution {approval.execution_status}.")
        ):
            raise ValueError("ticket_execution_unresolved")
        receipt_ids = set()
        if workspace_office and approval.execution_status == "succeeded":
            from app.services.content_input_receipts import load_approved_workspace_result
            from app.services.session_model_inputs import _unique_dependencies

            captured = await load_approved_workspace_result(db, approval=approval)
            if captured is None:
                raise ValueError("ticket_workspace_result_unverified")
            sources, receipt_ids = captured
            dependencies = _unique_dependencies([*dependencies, *sources])
        elif office and (
            approval.execution_status == "succeeded"
            or payload["metadata"].get("result_semantics") == "execution_result"
        ):
            if await load_approved_feishu_result(db, approval=approval) is None:
                raise ValueError("ticket_office_result_unverified")
        return task, dependencies, receipt_ids
    except (ApprovalTicketError, ValueError, KeyError, TypeError, AttributeError) as exc:
        raise ContentInputReceiptError(
            "runtime_result_sources_unbound", "Reconcile the original company approval result.", 503
        ) from exc


async def _shared_company_result_published(db, *, result, agent_id, session_id):
    if result.source_kind != "approval":
        return False
    canonical = await _load_company_result_sources(db, result)
    if not canonical:
        return False
    task, _dependencies, _receipts = canonical
    if task.parent_agent_id != agent_id or uuid.UUID(task.parent_session_id) != session_id:
        return False
    from app.models.chat_session import ChatSession

    session = await db.get(ChatSession, session_id)
    if session is None or session.audience_kind != "group":
        return False
    from app.services.runtime_result_store import decode_runtime_result_payload

    payload = decode_runtime_result_payload(bytes(result.payload_bytes))
    # Other tools need their post-execution source inventory before sharing new returned bytes.
    if payload["metadata"]["tool_name"] not in {"write_file", "fs_write"}:
        raise ContentInputReceiptError(
            "runtime_result_sources_unbound",
            "Reconcile the approved tool's output sources before group disclosure.",
            503,
        )
    return True


async def approved_workspace_connector_sources(db, *, result, agent_id, user_id):
    """Mirror only descriptor-proven Office outputs for their original private reader."""
    from app.services.connector_acl import authoritative_connector_source_item
    from app.services.runtime_result_store import decode_runtime_result_payload

    if result.source_kind != "approval" or decode_runtime_result_payload(bytes(result.payload_bytes))["metadata"].get(
        "tool_name"
    ) not in {"office_document_create", "office_document_apply"}:
        return []
    canonical = await load_canonical_result_sources(db, result)
    if not canonical:
        return []
    task, _dependencies, receipt_ids = canonical
    if task.parent_agent_id != agent_id or task.root_user_id != user_id:
        return []
    items = []
    for receipt_id in receipt_ids:
        receipt = await db.get(ContentInputReceipt, receipt_id)
        prefix, path = receipt.carrier_ref.split("\n", 1)
        if prefix != str(agent_id):
            return []
        items.append(
            authoritative_connector_source_item(
                source=f"office://workspace/{path}",
                connector="office",
                resource_type="document",
                tenant_id=result.tenant_id,
                current_user_id=user_id,
                agent_id=agent_id,
            )
        )
    return items


async def runtime_result_publication_bound(db, *, result, agent_id, session_id, user_id):
    """Prove the stored return route; callers must still authorize the current reader and every source."""
    from app.models.runtime_notification_outbox import RuntimeNotificationOutbox
    from app.models.runtime_result import RuntimeResultIntegrationPage

    vector = await _publication_checkpoint(db, result, agent_id, session_id, user_id)
    if vector is not None:
        return vector[result.id, agent_id, session_id][3] or await _shared_company_result_published(
            db, result=result, agent_id=agent_id, session_id=session_id)
    ref = f"runtime-result://{result.id}/{result.sha256}"
    bound = await db.scalar(
        select(RuntimeNotificationOutbox.id)
        .where(
            RuntimeNotificationOutbox.tenant_id == result.tenant_id,
            RuntimeNotificationOutbox.result_object_id == result.id,
            RuntimeNotificationOutbox.result_ref == ref,
            RuntimeNotificationOutbox.parent_agent_id == agent_id,
            RuntimeNotificationOutbox.parent_session_id == session_id,
            RuntimeNotificationOutbox.parent_user_id == user_id,
        )
        .limit(1)
    )
    if bound is None:
        bound = await db.scalar(
            select(RuntimeResultIntegrationPage.id)
            .where(
                RuntimeResultIntegrationPage.tenant_id == result.tenant_id,
                RuntimeResultIntegrationPage.parent_agent_id == agent_id,
                RuntimeResultIntegrationPage.parent_session_id == session_id,
                RuntimeResultIntegrationPage.parent_user_id == user_id,
                RuntimeResultIntegrationPage.manifest_json["items"].contains([{"result_ref": ref}]),
            )
            .limit(1)
        )
    return bound is not None or await _shared_company_result_published(
        db, result=result, agent_id=agent_id, session_id=session_id
    )


async def validate_runtime_result_sources(db, request, result_object, *, user=None, session=None):
    from app.services.content_input_receipts import (
        _DISCLOSURE_SOURCE_VALIDATIONS, _preload_execution_sources, source_read_checkpoint,
    )

    scope = _DISCLOSURE_SOURCE_VALIDATIONS.get()
    if scope is not None and scope.active and scope.source_catalog and scope.batch_inputs:
        with source_read_checkpoint(kind="runtime_result"):
            return await _validate_runtime_result_sources(db, request, result_object, user=user, session=session)
    with group_source_read(batch_inputs=True, cache_authority=False, source_catalog=True) as frame, source_read_checkpoint(kind="runtime_result"):
        from app.services.source_read_queries import transcript_event_columns

        transcript_event_columns(frame)
        context = getattr(request, "context", None) or request
        agent_id = getattr(context, "agent_id", None) if request is not None else getattr(session, "agent_id", None)
        session_id = getattr(context, "session_id", None) if request is not None else getattr(session, "id", None)
        if agent_id is not None and session_id is not None:
            await _preload_execution_sources(db, result_object.tenant_id, [{"source_kind": "runtime_result",
                "source_id": f"{agent_id}\n{session_id}\n{result_object.id}"}])
        return await _validate_runtime_result_sources(db, request, result_object, user=user, session=session)


async def _validate_runtime_result_sources(db, request, result_object, *, user=None, session=None):
    if result_object.source_kind == "remote_a2a":
        from app.services.remote_a2a_artifacts import load_packet

        task, _result, original, _observation = await load_packet(
            db,
            result_object.tenant_id,
            {"source_id": str(result_object.id), "source_version": result_object.sha256},
            user=user,
            runtime_request=request,
            allow_unconfirmed=True,
        )
        if session is not None and (session.id != original.id or session.agent_id != task.parent_agent_id):
            raise ContentInputReceiptError(
                "content_source_access_denied", "The remote observation belongs to another work.", 403
            )
        # This covers the external packet and known local inputs, never the
        # remote service's internal sources, actions, charges or business truth.
        return True
    canonical = await load_canonical_result_sources(db, result_object)
    if not canonical:
        return False
    task, dependencies, receipt_ids = canonical
    from app.services.content_input_receipts import _preload_execution_sources, _DISCLOSURE_SOURCE_VALIDATIONS

    await _preload_execution_sources(db, task.tenant_id, dependencies)
    if request is not None:
        principal, requester = await _runtime_input_actor(db, task.tenant_id, request)
        reader_agent, reader_session = principal.agent_id, uuid.UUID(str(principal.session_id))
    else:
        requester = user
        reader_agent, reader_session = session.agent_id, session.id
    _DISCLOSURE_SOURCE_VALIDATIONS.get().browser_reader = requester
    if reader_agent != task.parent_agent_id or reader_session != uuid.UUID(task.parent_session_id):
        raise ContentInputReceiptError(
            "content_source_access_denied", "The result belongs to another original work.", 403
        )
    if task.machine_credential_id is not None and (
        requester is None
        or getattr(requester, "machine_credential_id", None) != task.machine_credential_id
        or getattr(requester, "external_principal_id", None) != task.root_external_principal_id
        or requester.id is not None
    ):
        raise ContentInputReceiptError(
            "content_source_access_denied", "The machine result belongs to another requester.", 403
        )
    if requester.id != task.root_user_id:
        from app.models.chat_session import ChatSession
        from app.services.content_input_receipts import _authorize_session_input_source

        if not await _shared_company_result_published(
            db, result=result_object, agent_id=reader_agent, session_id=reader_session
        ):
            raise ContentInputReceiptError(
                "content_source_access_denied", "The result is not published to this reader's work.", 403
            )
        source_session = await db.get(ChatSession, reader_session, populate_existing=True)
        if (
            source_session is None
            or source_session.tenant_id != task.tenant_id
            or source_session.agent_id != reader_agent
        ):
            raise ContentInputReceiptError(
                "content_source_unavailable", "The result's original group work is unavailable.", 503
            )
        await _authorize_session_input_source(db, task.tenant_id, source_session, user=user, runtime_request=request)
    if result_object.source_kind == "approval" and receipt_ids:
        for receipt_id in receipt_ids:
            output = await db.get(ContentInputReceipt, receipt_id)
            await _validate_input_dependencies(
                db,
                task.tenant_id,
                [
                    {
                        "source_kind": "workspace_artifact",
                        "source_id": str(output.id),
                        "source_version": output.content_sha256,
                    }
                ],
                user=user,
                runtime_request=request,
                active_workspace_receipts=frozenset(),
            )
    vector = await _result_work_checkpoint(db, task, requester)
    current_work = vector.get(task.id) if vector is not None else None
    draft = current_work[1] if current_work is not None else await db.scalar(
        select(HrCreationDraft).where(
            HrCreationDraft.tenant_id == task.tenant_id,
            HrCreationDraft.created_agent_id == task.child_agent_id,
            HrCreationDraft.hr_agent_id == task.parent_agent_id,
            HrCreationDraft.session_id == uuid.UUID(task.parent_session_id),
            HrCreationDraft.requested_by_user_id == task.root_user_id,
        )
    )
    first_task = (
        draft is not None
        and task.id == uuid.uuid5(draft.id, "explicit-first-task.v1")
        and uuid.UUID(task.child_session_id) == uuid.uuid5(task.id, "session")
    )
    if first_task:
        from app.services.delegation_input_origin import load_employee_creation_dependencies
        from app.services.hr_creation_service import direct_creation_authorization

        original = await load_employee_creation_dependencies(db, draft=draft)
        evidence = direct_creation_authorization(draft)
        child = await db.get(Agent, task.child_agent_id, populate_existing=True)
        if (
            original is None
            or not original[1]
            or child is None
            or child.owner_user_id != requester.id
            or not evidence
            or task.prompt != evidence["first_task"]
            or task.root_runtime_task_id != uuid.UUID(evidence["source_run_id"])
        ):
            raise ContentInputReceiptError(
                "runtime_result_sources_unbound", "The original first-task publication is unavailable.", 503
            )
        # Recheck creating-model inputs before the original work consumes seed facts or its user's bound answers.
        await _validate_input_dependencies(db, task.tenant_id, original[0], user=user, runtime_request=request)
    published_return, own_work = False, False
    if not first_task and result_object.source_kind in {"a2a_delegation", "a2a_continuation"} and requester.id == task.root_user_id:
        from app.models.chat_session import ChatSession

        child = current_work[2] if current_work is not None else await db.get(Agent, task.child_agent_id, populate_existing=True)
        original_work = current_work[3] if current_work is not None else await db.get(ChatSession, reader_session, populate_existing=True)
        published_return = (
            child is not None
            and child.tenant_id == task.tenant_id
            and child.deleted_at is None
            and child.deactivated_at is None
            and original_work is not None
            and original_work.tenant_id == task.tenant_id
            and original_work.agent_id == reader_agent
            and original_work.user_id == requester.id
            and original_work.audience_kind in {None, "private"}
            and await runtime_result_publication_bound(
                db, result=result_object, agent_id=reader_agent, session_id=reader_session, user_id=requester.id
            )
        )
        own_work = published_return and (child.owner_user_id or child.creator_id) == requester.id
    # Native file reads retain their exact carrier in this inventory even when
    # no file is returned. Its sources still pass the member reader below.
    input_receipt_ids = frozenset(
        uuid.UUID(ref["source_id"]) for ref in dependencies if ref["source_kind"] == "workspace_artifact"
    )
    own = await _own_history(db, task, requester, receipt_ids | input_receipt_ids) if own_work else frozenset()
    with own_history_records(own):
        for dependency in dependencies:
            if _dependency_key(dependency) in own:
                continue
            published = (first_task or published_return) and (
                dependency["source_kind"] == "workspace_artifact"
                or await _published_owned_delegation_input(
                    db, dependency, task, receipt_ids=receipt_ids, input_receipt_ids=input_receipt_ids
                )
            )
            with source_recipient_read(session_id=reader_session, user_id=requester.id) if published else nullcontext():
                # The returned versions are not seeded as active: code that reads one again after writing it names
                # it in its own inputs, which is not a cycle. A receipt listing itself still meets the per-receipt
                # guard in _validate_workspace_node.
                await _validate_input_dependencies(
                    db,
                    task.tenant_id,
                    [dependency],
                    user=requester if published else user,
                    runtime_request=None if published else request,
                )
    return True


# Records a colleague's file versions carry from its other conversations, and the table holding each.
_FILE_HISTORY_MODELS = {
    "agent_directory_observation": InvocationSpan, "delegation_context": InvocationSpan,
    "session_actor_identity": InvocationSpan, "session_command": SessionCommand,
    "session_tool_invocation": SessionToolInvocation,
}


def _dependency_key(item):
    return item["source_kind"], item["source_id"], item["source_version"]


async def _own_history(db, task, requester, receipt_ids):
    """Records carried by the colleague's own file versions that were made in the requester's own private sessions.

    Owner decision 2026-11-18 (RL1 group 3, option A): a member's own derivative stays usable in their own private
    work. Each file version is still checked live; what was recorded when an earlier version was made is not
    re-proved for the reading agent, who can never prove another conversation's records. A record whose session
    is a group's, another human's, or unknown is left to the normal walk. Reading such a record itself, sending
    outward and sharing keep their own checks.
    """
    from app.models.chat_session import ChatSession

    seen, pending, records = set(), set(receipt_ids), set()
    while pending:
        receipt = await _input_row(db, ContentInputReceipt, pending.pop())
        if (receipt is None or receipt.id in seen or receipt.tenant_id != task.tenant_id
            or receipt.carrier_kind != "workspace_artifact"
            or receipt.carrier_ref.split("\n", 1)[0] != str(task.child_agent_id)):
            continue
        seen.add(receipt.id)
        for item in receipt.dependencies_json or []:
            if item["source_kind"] == "workspace_artifact":
                pending.add(uuid.UUID(item["source_id"]))
            elif item["source_kind"] in _FILE_HISTORY_MODELS:
                records.add(_dependency_key(item))
    private, own = {}, set()
    for key in records:
        try:
            row = await _input_row(db, _FILE_HISTORY_MODELS[key[0]], uuid.UUID(key[1]))
            session_id = uuid.UUID(str(row.session_id)) if row is not None else None
        except (ValueError, TypeError):
            continue
        if session_id is None:
            continue
        if session_id not in private:
            session = await _input_row(db, ChatSession, session_id)
            private[session_id] = (session is not None and session.tenant_id == task.tenant_id
                and session.user_id == requester.id and session.audience_kind in {None, "private"})
        if private[session_id]:
            own.add(key)
    return own


async def validate_published_workspace_inputs(db, request, receipt, *, active_receipts):
    """Reopen a published first-task carrier without granting its upstream raw sources."""
    from app.models.runtime_notification_outbox import RuntimeNotificationOutbox
    from app.models.runtime_result import RuntimeResultObject
    from app.services.employee_creation_sources import (
        load_employee_creation_context,
        validate_creation_publication_inputs,
    )
    from app.services.hr_creation_service import direct_creation_authorization
    from app.services.content_input_receipts import _preflight_inputs

    principal, requester = await _runtime_input_actor(db, receipt.tenant_id, request)
    rows = _preflight_inputs(db)
    key = ("workspace_publication_draft", receipt.tenant_id, principal.agent_id, requester.id)
    draft = rows[key] if rows is not None and key in rows else await db.scalar(
        select(HrCreationDraft).where(
            HrCreationDraft.tenant_id == receipt.tenant_id,
            HrCreationDraft.created_agent_id == principal.agent_id,
            HrCreationDraft.requested_by_user_id == requester.id,
            HrCreationDraft.status == "completed",
        )
    )
    if rows is not None:
        rows[key] = draft
    if draft is None:
        return False
    task_id = uuid.uuid5(draft.id, "explicit-first-task.v1")
    if str(principal.runtime_task_id) in {str(task_id), task_id.hex} and uuid.UUID(
        str(principal.session_id)
    ) == uuid.uuid5(task_id, "session"):
        return False  # The producing run uses its live input grants, before terminal publication exists.
    artifact = await db.scalar(
        select(ChatArtifact)
        .where(
            ChatArtifact.tenant_id == receipt.tenant_id,
            ChatArtifact.agent_id == principal.agent_id,
            ChatArtifact.runtime_task_id == task_id,
            ChatArtifact.session_id == uuid.uuid5(task_id, "session"),
            receipt.carrier_ref == str(principal.agent_id) + "\n" + ChatArtifact.path,
        )
        .order_by(ChatArtifact.created_at.desc())
        .limit(1)
    )
    if artifact is None:
        return False
    result = await db.scalar(
        select(RuntimeResultObject)
        .join(RuntimeNotificationOutbox, RuntimeNotificationOutbox.result_object_id == RuntimeResultObject.id)
        .where(
            RuntimeResultObject.tenant_id == receipt.tenant_id,
            RuntimeResultObject.source_kind == "a2a_delegation",
            RuntimeResultObject.source_run_id == str(task_id),
            RuntimeNotificationOutbox.tenant_id == receipt.tenant_id,
            RuntimeNotificationOutbox.parent_agent_id == draft.hr_agent_id,
            RuntimeNotificationOutbox.parent_session_id == draft.session_id,
            RuntimeNotificationOutbox.parent_user_id == requester.id,
        )
        .limit(1)
    )
    canonical = await load_canonical_result_sources(db, result) if result is not None else None
    if not canonical:
        raise ContentInputReceiptError(
            "content_source_unavailable", "Reconcile the original first-task publication.", 503
        )
    task, _dependencies, receipt_ids = canonical
    evidence = direct_creation_authorization(draft)
    try:
        pin = await db.get(
            ContentInputReceipt, uuid.UUID(artifact.snapshot_json["content_input_receipt_id"]), populate_existing=True
        )
    except (KeyError, ValueError, TypeError) as exc:
        raise ContentInputReceiptError(
            "content_source_unavailable", "The original artifact source pin is missing.", 503
        ) from exc
    if (
        not evidence
        or task.child_agent_id != principal.agent_id
        or task.parent_agent_id != draft.hr_agent_id
        or task.root_user_id != requester.id
        or uuid.UUID(task.parent_session_id) != draft.session_id
        or uuid.UUID(task.child_session_id) != uuid.uuid5(task_id, "session")
        or task.prompt != evidence["first_task"]
        or str(task.root_runtime_task_id) != evidence["source_run_id"]
        or pin is None
        or pin.id not in receipt_ids
        or pin.carrier_ref != receipt.carrier_ref
        or pin.revision > receipt.revision
    ):
        raise ContentInputReceiptError(
            "content_source_unavailable", "The saved carrier lacks its exact first-task publication.", 503
        )
    creation = await load_employee_creation_context(
        db, tenant_id=receipt.tenant_id, agent_id=principal.agent_id, user=None, runtime_request=request
    )
    await validate_creation_publication_inputs(
        db,
        draft=draft,
        dependencies=receipt.dependencies_json,
        creation_dependencies=creation["dependencies"],
        user=None,
        runtime_request=request,
        active_workspace_receipts=active_receipts,
    )
    return True


async def result_source_reference(db, *, tenant_id, agent_id, session_id, task_id):
    from app.models.runtime_notification_outbox import RuntimeNotificationOutbox
    from app.models.runtime_result import RuntimeResultObject

    result = await db.scalar(
        select(RuntimeResultObject)
        .join(RuntimeNotificationOutbox, RuntimeNotificationOutbox.result_object_id == RuntimeResultObject.id)
        .where(
            RuntimeNotificationOutbox.tenant_id == tenant_id,
            RuntimeResultObject.tenant_id == tenant_id,
            RuntimeNotificationOutbox.parent_agent_id == agent_id,
            RuntimeNotificationOutbox.parent_session_id == uuid.UUID(str(session_id)),
            RuntimeNotificationOutbox.source_kind == "a2a_delegation",
            RuntimeNotificationOutbox.source_run_id == str(task_id),
        )
        .limit(1)
    )
    if result is None:
        return None
    return {
        "source_kind": "runtime_result",
        "source_id": f"{agent_id}\n{session_id}\n{result.id}",
        "source_version": result.sha256,
    }


async def _validate_shared_company_page(db, *, page, session, user, runtime_request):
    from app.models.runtime_notification_outbox import RuntimeNotificationOutbox
    from app.models.runtime_result import RuntimeResultObject
    from app.services.runtime_notification_outbox import _result_descriptor

    items = (page.manifest_json or {}).get("items")
    rows = list(
        await db.scalars(
            select(RuntimeNotificationOutbox).where(
                RuntimeNotificationOutbox.tenant_id == page.tenant_id,
                RuntimeNotificationOutbox.integration_page_id == page.id,
                RuntimeNotificationOutbox.parent_session_id == session.id,
                RuntimeNotificationOutbox.parent_agent_id == session.agent_id,
                RuntimeNotificationOutbox.parent_user_id == page.parent_user_id,
            )
        )
    )
    by_id = {str(row.id): row for row in rows}
    if (
        session.audience_kind != "group"
        or page.delivery_mode != "parent_continuation"
        or page.status not in {"processing", "delivered"}
        or not isinstance(items, list)
        or not items
        or len(by_id) != len(items)
        or {item.get("outbox_id") for item in items if isinstance(item, dict)} != set(by_id)
    ):
        raise ContentInputReceiptError(
            "runtime_result_sources_unbound", "The group return page lacks its exact published results.", 503
        )
    for item in items:
        row = by_id[item["outbox_id"]]
        result = await db.get(RuntimeResultObject, row.result_object_id, populate_existing=True)
        if (
            item != _result_descriptor(row).to_manifest_item()
            or result is None
            or not await _shared_company_result_published(
                db, result=result, agent_id=session.agent_id, session_id=session.id
            )
        ):
            raise ContentInputReceiptError(
                "runtime_result_sources_unbound", "The group return item does not match its committed result.", 503
            )
        await validate_runtime_result_sources(db, runtime_request, result, user=user, session=session)


async def validate_runtime_return_dependency(db, tenant_id, dependency, *, user, runtime_request):
    from app.models.chat_session import ChatSession
    from app.models.runtime_result import RuntimeResultIntegrationPage, RuntimeResultObject
    from app.services.content_input_receipts import _authorize_session_input_source
    from app.services.content_input_receipts import _input_row, source_read_checkpoint
    from app.services.session_model_inputs import _hash

    kind = dependency["source_kind"]
    try:
        if kind == "runtime_result_page":
            page = await _input_row(db, RuntimeResultIntegrationPage, uuid.UUID(dependency["source_id"]))
            if page is None or page.tenant_id != tenant_id:
                raise ValueError("page_missing")
            agent_id, session_id = page.parent_agent_id, page.parent_session_id
        else:
            parts = dependency["source_id"].split("\n")
            agent_id, session_id = uuid.UUID(parts[0]), uuid.UUID(parts[1])
        vector = await _return_session_checkpoint(db, tenant_id, kind, user, runtime_request)
        facts = vector.get(session_id) if vector is not None else None
        session = facts[5] if facts is not None else await db.get(
            ChatSession, session_id, populate_existing=True)
        if session is None or session.tenant_id != tenant_id or session.agent_id != agent_id:
            raise ValueError("source_session_mismatch")
    except (ValueError, IndexError, TypeError) as exc:
        raise ContentInputReceiptError(
            "content_source_unavailable", "The runtime return source is invalid.", 503
        ) from exc
    await _authorize_session_input_source(db, tenant_id, session, user=user, runtime_request=runtime_request, reader_facts=facts)
    if runtime_request is not None:
        principal, requester = await _runtime_input_actor(db, tenant_id, runtime_request)
        if principal.agent_id != agent_id or uuid.UUID(str(principal.session_id)) != session_id:
            raise ContentInputReceiptError(
                "content_source_access_denied", "The runtime return belongs to another work.", 403
            )
    else:
        requester = user
    if kind == "runtime_result_page":
        manifest = page.manifest_json
        if (
            _hash({k: v for k, v in manifest.items() if k != "manifest_sha256"}) != page.manifest_sha256
            or manifest.get("manifest_sha256") != page.manifest_sha256
            or page.manifest_sha256 != dependency["source_version"]
        ):
            raise ContentInputReceiptError(
                "content_source_changed", "The integration page no longer matches its source.", 403
            )
        if page.parent_user_id != requester.id:
            await _validate_shared_company_page(
                db, page=page, session=session, user=user, runtime_request=runtime_request
            )
        return
    if kind == "runtime_team_context":
        if len(parts) == 3:
            from app.services.content_input_receipts import _validate_input_dependencies

            try:
                row = await _input_row(db, InvocationSpan, uuid.UUID(parts[2]))
                proof = (row.metadata_json or {}).get("observation") if row else None
                observed_tasks = proof.get("observed_tasks") if isinstance(proof, dict) else None
                observed_state = isinstance(proof, dict) and proof.get("schema") == "hive.runtime_team_observation.v2"
                if observed_state:
                    if not isinstance(observed_tasks, list) or not observed_tasks:
                        raise ValueError("team_state_observations_missing")
                    for observed in observed_tasks:
                        if (
                            not isinstance(observed, dict)
                            or set(observed) != {"task_id", "status", "record_hash"}
                            or observed["status"] not in {"pending", "running"}
                            or not isinstance(observed["record_hash"], str)
                            or len(observed["record_hash"]) != 64
                        ):
                            raise ValueError("team_state_observation_invalid")
                        uuid.UUID(observed["task_id"])
                namespace = "runtime-team-observation" if observed_state else "runtime-team-publication"
                if (
                    not isinstance(proof, dict)
                    or proof.get("schema")
                    not in {"hive.runtime_team_publication_observation.v1", "hive.runtime_team_observation.v2"}
                    or _hash(proof) != dependency["source_version"]
                    or row.tenant_id != tenant_id
                    or row.agent_id != agent_id
                    or row.session_id != str(session_id)
                    or row.user_id != requester.id
                    or row.span_type != kind
                    or row.name != ("team_state_observed" if observed_state else "team_publication_observed")
                    or row.status != "captured"
                    or proof.get("run_id") != str(row.runtime_task_id)
                    or proof.get("user_id") != str(requester.id)
                    or proof.get("agent_id") != str(agent_id)
                    or proof.get("session_id") != str(session_id)
                    or row.id != uuid.uuid5(row.runtime_task_id, f"{namespace}:{dependency['source_version']}")
                    or not (observed_tasks if observed_state else isinstance(proof.get("pending_task_ids"), list))
                    or not isinstance(proof.get("content"), str)
                ):
                    raise ValueError("team_observation_mismatch")
                sources = _stored_dependencies(proof.get("sources"))
                if sources is None:
                    raise ValueError("team_observation_sources_missing")
                await _validate_input_dependencies(db, tenant_id, sources, user=user, runtime_request=runtime_request)
            except (ValueError, TypeError, AttributeError) as exc:
                raise ContentInputReceiptError(
                    "content_source_changed", "The original teammate observation is invalid.", 403
                ) from exc
            return
        from app.services.agent_team_context import build_prompt_facing_team_context

        unbound = []
        try:
            rendered = await build_prompt_facing_team_context(
                agent_id=agent_id, tenant_id=tenant_id, session_id=session_id, source_refs=[], source_unbound=unbound
            )
        except ContentInputReceiptError:
            raise  # a typed refusal keeps its own status (503 is retryable); it is a ValueError subclass
        except (ValueError, TypeError, AttributeError) as exc:
            raise ContentInputReceiptError(
                "content_source_changed", "The observed teammate context has changed.", 403
            ) from exc
        if unbound or _hash(rendered) != dependency["source_version"]:
            raise ContentInputReceiptError("content_source_changed", "The observed teammate context has changed.", 403)
        return
    try:
        result = await _input_row(db, RuntimeResultObject, uuid.UUID(parts[2]))
    except (ValueError, IndexError) as exc:
        raise ContentInputReceiptError(
            "content_source_unavailable", "The runtime result reference is invalid.", 503
        ) from exc
    if (
        result is None
        or result.tenant_id != tenant_id
        or result.sha256 != dependency["source_version"]
        or hashlib.sha256(bytes(result.payload_bytes)).hexdigest() != result.sha256
        or len(result.payload_bytes) != result.size_bytes
    ):
        raise ContentInputReceiptError("content_source_changed", "The committed runtime result is unavailable.", 403)
    with source_read_checkpoint(phase="return_route"):
        published = await runtime_result_publication_bound(
            db, result=result, agent_id=agent_id, session_id=session_id, user_id=requester.id)
    if not published:
        raise ContentInputReceiptError(
            "content_source_access_denied", "The result is not published to this original work.", 403
        )
    if not await validate_runtime_result_sources(db, runtime_request, result, user=user, session=session):
        raise ContentInputReceiptError(
            "content_source_unavailable", "The runtime result source inventory is incomplete.", 503
        )


def runtime_result_denial_bound(*, invocation, payload, content):
    """Bind native no-data feedback, never the target's bytes or authority."""
    from app.tools.handlers.context_resources import _RUNTIME_RESULT_REF_RE

    try:
        body = json.loads(content)
        arguments = invocation.effective_arguments_json or invocation.provider_arguments_json
        settled = (
            invocation.tool_name == "read_runtime_result"
            and invocation.effect_state == "effect_committed"
            and payload.get("outcome") == "success"
            and payload.get("content_or_error_ref") == invocation.receipt_ref
            == f"tool-frame:{payload.get('content_hash')}"
            and isinstance(body, dict)
            and body.get("result_ref") == arguments.get("result_ref")
            and _RUNTIME_RESULT_REF_RE.fullmatch(body.get("result_ref", "")) is not None
        )
        if not settled:
            return False
        if body.get("retryable") is True and body == {"schema": "hive.runtime_result_page.v1", "status": "not_found",
            "result_ref": arguments["result_ref"], "retryable": True}:
            return True  # Native absence feedback contains no result body or source grant.
        from app.services.runtime_display_status import is_delegation_failure_result_page, runtime_failure_observation

        if is_delegation_failure_result_page(body):
            # The predicate binds the fixed copy, the exact key set, and a
            # canonical task_id; the settled gate above already pinned
            # result_ref to this invocation's argument.
            return True  # Only the native reader's fixed plain-sentence notice, never failed result bytes.
        task_identity = {"task_id": str(uuid.UUID(str(body["task_id"])))} if "task_id" in body else {}
        failure = runtime_failure_observation(body.get("status"), {"error_code": body.get("reason_code")},
            result_summary=body.get("reason"))
        if (failure and body.get("reason_code") != "delegation_timeout" and body == {
                "schema": "hive.runtime_result_page.v1", "result_ref": arguments["result_ref"],
                **task_identity, **failure}):
            # No pre-R16b record carries the delegation_timeout code; refusing it
            # keeps this legacy acceptance set from growing with the new code.
            return True  # Legacy pre-R16b fixed execution status: records written before the plain page still bind.
        return (
            set(body) == {"schema", "status", "reason_code", "result_ref", "retryable", "recovery_action"}
            and body["schema"] == "hive.runtime_result_page.v1"
            and (
                (body["status"] == "source_access_denied"
                    and body["reason_code"] == "content_source_access_denied" and body["retryable"] is False)
                or (body["status"] == "source_unavailable"
                    and isinstance(body["reason_code"], str) and bool(body["reason_code"])
                    and isinstance(body["retryable"], bool))
            )
            and body["recovery_action"] == "reconcile_result_sources"
        )
    except (ValueError, TypeError):
        return False


async def runtime_result_tool_sources(db, *, agent_id, invocation, content):
    """Bind the exact page returned by the native reader to its published result."""
    from app.models.runtime_result import RuntimeResultObject
    from app.tools.handlers.context_resources import _DEFAULT_PAGE_CHARS, _RUNTIME_RESULT_REF_RE

    try:
        body = json.loads(content)
        arguments = invocation.effective_arguments_json or invocation.provider_arguments_json
        match = _RUNTIME_RESULT_REF_RE.fullmatch(arguments.get("result_ref", ""))
        if match is None or body.get("status") != "ok" or body.get("result_ref") != arguments["result_ref"]:
            return None
        result = await db.get(RuntimeResultObject, uuid.UUID(match.group("result_id")))
        if (
            result is None
            or result.tenant_id != invocation.tenant_id
            or result.sha256 != match.group("sha256")
            or hashlib.sha256(bytes(result.payload_bytes)).hexdigest() != result.sha256
            or len(result.payload_bytes) != result.size_bytes
            or body.get("sha256") != result.sha256
        ):
            return None
        offset, limit = arguments.get("offset", 0), arguments.get("limit", _DEFAULT_PAGE_CHARS)
        text = bytes(result.payload_bytes).decode(result.encoding or "utf-8")
        if body.get("offset") != offset or body.get("content") != text[offset : offset + limit]:
            return None
        if body.get("dependency_coverage") != {"complete": True} or result.source_kind == "a2a_continuation":
            # A compiler gap is recoverable only from the original native producer and publication.
            if body.get("schema") != "hive.runtime_result_page.v1" or body.get("dependency_coverage") not in (
                {"complete": False}, {"complete": True}
            ):
                return None
            if result.source_kind == "a2a_continuation":
                from app.core.source_read_purpose import source_recipient_read
                from app.models.chat_session import ChatSession
                from app.models.user import User

                current = await db.get(RuntimeTask, invocation.run_id, populate_existing=True)
                session = await db.get(ChatSession, invocation.session_id, populate_existing=True)
                user = await db.get(User, current.root_user_id) if current is not None and current.root_user_id else None
                if user is None or session is None:
                    return None
                with source_recipient_read(session_id=session.id, user_id=user.id):
                    if not await validate_runtime_result_sources(db, None, result, user=user, session=session):
                        return None
            else:
                canonical = await load_canonical_result_sources(db, result)
                if not canonical:
                    return None
                task, _dependencies, _receipts = canonical
                if (
                    task.parent_agent_id != agent_id
                    or uuid.UUID(task.parent_session_id) != invocation.session_id
                    or not await runtime_result_publication_bound(
                        db, result=result, agent_id=agent_id, session_id=invocation.session_id, user_id=task.root_user_id
                    )
                ):
                    return None
        return {
            "source_kind": "runtime_result",
            "source_id": f"{agent_id}\n{invocation.session_id}\n{result.id}",
            "source_version": result.sha256,
        }
    except (ContentInputReceiptError, ValueError, TypeError, KeyError, LookupError):
        return None


async def continuation_page_source(db, *, task, prompt):
    from app.models.runtime_result import RuntimeResultIntegrationPage
    from app.services.agent_session_continuation import build_result_integration_runtime_context
    from app.services.session_model_inputs import _hash

    try:
        page = await db.get(
            RuntimeResultIntegrationPage, uuid.UUID((task.metadata_json or {}).get("integration_page_id", ""))
        )
    except (ValueError, TypeError, AttributeError):
        return None
    # A committed continuation may run before the outbox worker acknowledges page delivery.
    if (
        page is None
        or page.tenant_id != task.tenant_id
        or page.parent_agent_id != task.parent_agent_id
        or page.parent_session_id != uuid.UUID(task.parent_session_id)
        or page.parent_user_id != task.root_user_id
        or page.delivery_mode != "parent_continuation"
        or page.status not in {"processing", "delivered"}
        or _hash({k: v for k, v in page.manifest_json.items() if k != "manifest_sha256"}) != page.manifest_sha256
        or page.manifest_json.get("manifest_sha256") != page.manifest_sha256
        or prompt != build_result_integration_runtime_context(page.manifest_json)
    ):
        return None
    return {"source_kind": "runtime_result_page", "source_id": str(page.id), "source_version": page.manifest_sha256}
