"""Witness native task observations without blessing legacy task bodies."""

import json
import uuid
from datetime import datetime, timezone

from sqlalchemy import select

from app.database import tenant_scoped_session
from app.models.chat_session import ChatSession
from app.models.invocation_span import InvocationSpan
from app.models.runtime_task import RuntimeTask
from app.models.session_v2 import SessionModelResult
from app.services.content_input_receipts import ContentInputReceiptError
from app.services.session_model_inputs import _hash, _model_dependencies, _stored_dependencies, _unique_dependencies

TASK_READ_TOOLS = frozenset({"task_output", "list_async_tasks", "check_async_task"})
_KIND = "runtime_task_read"


def _result_records(body):
    if isinstance(body, list):
        return body
    if isinstance(body, dict):
        if isinstance(body.get("task"), dict):
            return [body["task"]]
        return [body]
    return []


def _project_refused_results(body, refusals, *, unbound=None):
    # Keep only task status and navigation, including no metadata-derived
    # digest that could repeat the refused result under a different key.
    navigation = {
        "task_id", "run_id", "task_type", "status", "name", "type", "child_agent_name",
        "session_id", "child_session_id", "parent_session_id", "root_session_id",
        "created_at", "started_at", "completed_at", "transcript_refs", "continuation", "session_state",
    }
    remaining = set(refusals)

    def project(record, page):
        projection = {key: value for key, value in record.items() if key in navigation}
        projection.update({key: None for key in ("result", "result_summary") if key in record})
        record.clear()
        record.update(projection, result_publication=page)

    records = _result_records(body)
    for record in records:
        try:
            identity = uuid.UUID(str(record.get("task_id") or record.get("run_id"))).hex
        except (ValueError, TypeError, AttributeError):
            continue
        page = refusals.get(identity)
        if page is None:
            continue
        project(record, page)
        remaining.discard(identity)
    if remaining:
        if unbound is not None:
            unbound.append("task_read_sources_unbound")
        elif len(records) == 1 and isinstance(records[0], dict):
            project(records[0], refusals[next(iter(remaining))])
            return records[0]
    return body


def _published_result_statement(tenant_id, agent_id, session_id, task_ids):
    from app.models.runtime_notification_outbox import RuntimeNotificationOutbox
    from app.models.runtime_result import RuntimeResultObject

    return select(RuntimeResultObject).join(
        RuntimeNotificationOutbox, RuntimeNotificationOutbox.result_object_id == RuntimeResultObject.id,
    ).where(
        RuntimeResultObject.tenant_id == tenant_id,
        RuntimeNotificationOutbox.tenant_id == tenant_id,
        RuntimeNotificationOutbox.source_run_id.in_([str(identity) for identity in task_ids]),
        RuntimeNotificationOutbox.parent_agent_id == agent_id,
        RuntimeNotificationOutbox.parent_session_id == uuid.UUID(str(session_id)),
    )


def _result_refusal(exc, result=None):
    from app.services.runtime_result_store import runtime_result_ref

    return {
        "schema": "hive.runtime_result_page.v1",
        "status": "source_access_denied" if exc.status_code == 403 else "source_unavailable",
        "reason_code": exc.code,
        "result_ref": runtime_result_ref(result_id=result.id, sha256=result.sha256) if result is not None else "",
        "retryable": exc.status_code == 503,
        "recovery_action": "reconcile_result_sources",
    }


async def _task_result_refusals(db, request, results):
    """Check result sources at the task reader's content-admission checkpoint."""
    from app.services.content_input_receipts import log_source_refusal
    from app.services.runtime_result_sources import validate_runtime_result_sources
    refusals = {}
    for result in results:
        try:
            # This is the A2w batched entry point also used by
            # read_runtime_result, with the same current member request.
            await validate_runtime_result_sources(db, request, result, parent_read=True)
        except ContentInputReceiptError as exc:
            log_source_refusal(exc, operation=request.tool_name)
            refusals[uuid.UUID(result.source_run_id).hex] = _result_refusal(exc, result)
    return refusals


async def filter_task_result_content(request, content):
    """Check a cancel response against its current published result before disclosure."""
    from app.models.runtime_notification_outbox import RuntimeNotificationOutbox
    from app.models.runtime_result import RuntimeResultObject
    from app.services.runtime_result_sources import load_canonical_result_sources

    context = request.context
    if not all(getattr(context, key, None) for key in ("tool_call_id", "turn_id")):
        return content
    try:
        body = json.loads(content)
    except (ValueError, TypeError):
        return content
    records = [row for row in _result_records(body) if isinstance(row, dict) and row.get("status") == "completed"
        and (row.get("result") or row.get("result_summary"))]
    if not records:
        return content
    unbound = _result_refusal(ContentInputReceiptError(
        "runtime_result_sources_unbound", "The result does not match its published source.", 503))
    if not all(getattr(context, key, None) for key in ("tenant_id", "session_id", "runtime_task_id")):
        return json.dumps(_project_refused_results(body, {"unbound": unbound}), ensure_ascii=False, default=str)
    tenant_id = uuid.UUID(str(context.tenant_id))
    task_ids = {str(uuid.UUID(str(row.get("task_id") or row.get("run_id")))) for row in records}
    refusals = {}
    async with tenant_scoped_session(tenant_id) as db:
        # Keep the pointer even when its object is missing or out of scope.
        # Only the absence of a pointer retains unpublished BASE feedback.
        pointers = list(await db.execute(select(RuntimeNotificationOutbox.source_run_id, RuntimeResultObject)
            .select_from(RuntimeNotificationOutbox).outerjoin(RuntimeResultObject,
                (RuntimeResultObject.id == RuntimeNotificationOutbox.result_object_id)
                & (RuntimeResultObject.tenant_id == tenant_id)
                & (RuntimeResultObject.source_run_id == RuntimeNotificationOutbox.source_run_id))
            .where(RuntimeNotificationOutbox.tenant_id == tenant_id,
                RuntimeNotificationOutbox.source_run_id.in_(task_ids),
                RuntimeNotificationOutbox.parent_agent_id == context.agent_id,
                RuntimeNotificationOutbox.parent_session_id == uuid.UUID(str(context.session_id)))))
        for record in records:
            task_id = uuid.UUID(str(record.get("task_id") or record.get("run_id")))
            candidates = [result for identity, result in pointers if identity == str(task_id)]
            if not candidates:
                continue
            for result in candidates:
                if result is None:
                    continue
                try:
                    canonical = await load_canonical_result_sources(db, result)
                except ContentInputReceiptError:
                    continue
                if canonical and canonical[0].result_summary == record.get("result", record.get("result_summary")):
                    refusals.update(await _task_result_refusals(db, request, [result]))
                    break
            else:
                refusals[task_id.hex] = unbound
    if refusals:
        content = json.dumps(_project_refused_results(body, refusals), ensure_ascii=False, default=str)
    return content


async def _task_sources(db, task, session_id, *, published_results=None):
    if task.task_type == "hr_provisioning":
        from app.models.hr_creation import HrCreationDraft
        from app.services.delegation_input_origin import load_employee_creation_dependencies

        draft = await db.scalar(
            select(HrCreationDraft).where(
                HrCreationDraft.tenant_id == task.tenant_id,
                HrCreationDraft.provisioning_task_id == task.id,
                HrCreationDraft.session_id == session_id,
            )
        )
        return await load_employee_creation_dependencies(db, draft=draft) if draft else None
    if task.task_type == "delegation":
        from app.agents.orchestrator import _delegation_projection_request_from_record
        from app.services.delegation_input_origin import load_delegation_instruction_origin
        from app.services.runtime_result_sources import load_canonical_result_sources, runtime_result_publication_bound

        request = _delegation_projection_request_from_record(
            {
                "id": task.id.hex,
                "tenant_id": task.tenant_id,
                "parent_agent_id": task.parent_agent_id,
                "child_agent_id": task.child_agent_id,
                "parent_session_id": task.parent_session_id,
                "child_session_id": task.child_session_id,
                "root_user_id": task.root_user_id,
                "trace_id": task.trace_id,
                "metadata_json": task.metadata_json,
            }
        )
        if request is None:
            return None
        request.session_id = task.child_session_id
        origin = await load_delegation_instruction_origin(
            db, request=request, tenant_id=task.tenant_id, content=task.prompt
        )
        if origin is None or origin.unbound:
            return None
        sources = list(origin.sources)
        if task.status == "completed":
            result = (published_results.get(task.id) if published_results is not None else await db.scalar(
                _published_result_statement(task.tenant_id, task.parent_agent_id, session_id, [task.id])))
            if result is None:
                from app.services.direct_invocation_terminal_boundary_processor import _build_direct_terminal_spec
                from app.services.runtime_terminal_boundary_outbox import TerminalBoundaryCanonicalMismatch

                try:
                    spec = await _build_direct_terminal_spec(db, task)
                except (TerminalBoundaryCanonicalMismatch, RuntimeError):
                    return None
                statement = select(SessionModelResult).where(
                    SessionModelResult.tenant_id == task.tenant_id,
                    SessionModelResult.run_id == task.id,
                    SessionModelResult.session_id == spec.terminal_event.session_id,
                )
                # The terminal spec has verified the final publication's model
                # binding; its message event follows the sealed round event.
                native_final_id = (spec.terminal_event.metadata_json or {}).get("native_final_model_result_id")
                if native_final_id is not None:
                    statement = statement.where(SessionModelResult.id == uuid.UUID(str(native_final_id)))
                else:
                    statement = statement.where(SessionModelResult.round_committed_event_id == spec.terminal_event.id)
                model = await db.scalar(statement)
                if model is None or not _model_dependencies(model)[1]:
                    return None
                # A native completion can precede its durable result publication.
                # Its status is observable; the unreceipted body is not an input.
                return sources, False
            canonical = await load_canonical_result_sources(db, result)
            if (
                canonical is None
                or canonical[0].result_summary != task.result_summary
                or not await runtime_result_publication_bound(
                    db, result=result, agent_id=task.parent_agent_id, session_id=session_id, user_id=task.root_user_id
                )
            ):
                return None
            sources.append(
                {
                    "source_kind": "runtime_result",
                    "source_id": f"{task.parent_agent_id}\n{session_id}\n{result.id}",
                    "source_version": result.sha256,
                }
            )
        elif task.result_summary:
            return None  # An error/partial body needs its own canonical producer; status is not business evidence.
        return sources, True
    if task.task_type == "web_chat_turn":
        models = list(
            await db.scalars(
                select(SessionModelResult).where(
                    SessionModelResult.tenant_id == task.tenant_id,
                    SessionModelResult.run_id == task.id,
                    SessionModelResult.session_id == session_id,
                    SessionModelResult.state.in_(["sealed", "round_committed"]),
                )
            )
        )
        sources = []
        for model in models:
            dependencies, complete = _model_dependencies(model)
            if not complete or _hash(model.model_request_snapshot_json) != model.model_request_hash:
                return None
            sources.extend(dependencies)
        return (_unique_dependencies(sources), True) if models else None
    return None


def _pending_result_record(record):
    fields = (
        "task_id",
        "task_type",
        "status",
        "tenant_id",
        "parent_agent_id",
        "child_agent_id",
        "child_agent_name",
        "parent_session_id",
        "child_session_id",
        "root_user_id",
        "root_session_id",
        "trace_id",
        "created_at",
        "started_at",
        "completed_at",
    )
    return {
        **{key: record[key] for key in fields},
        "result": None,
        "result_publication": {
            "status": "pending",
            "reason_code": "runtime_result_publication_pending",
            "retryable": True,
            "next_action": "Wait for the same task's pinned result; reconcile delivery if publication fails. Do not dispatch another task.",
        },
    }


def _matches_status_body(body, task_id, record):
    expected = {
        "task_id": task_id,
        "task_type": record["task_type"],
        "status": record["status"],
        "result": record["result"],
        "timed_out": bool(record["metadata"].get("timed_out", False)),
        "receipt": record["metadata"].get("execution_receipt"),
        "session_id": record["child_session_id"],
        "child_session_id": record["child_session_id"],
        "parent_session_id": record["parent_session_id"],
    }
    running = {k: v for k, v in expected.items() if k != "timed_out"}
    running.update(status="running", result=None, parent_session_id=None)
    return body == expected or record["status"] in {"pending", "running"} and body == running


async def record_task_read(request, content, *, capture=None):
    """Capture only the exact authorized records emitted by a native read, at read time."""
    from app.services.explicit_memory_authority import _writer_input, audience_for_session
    from app.services.runtime_task_authority import authorize_runtime_task_record, execution_principal_from_tool_context
    from app.services.runtime_task_service import _task_to_dict
    from app.services.runtime_task_read_observation import NativeTaskReadCapture

    if not isinstance(capture, NativeTaskReadCapture):
        capture = None

    refusals = {}
    context = request.context
    if not all(getattr(context, key, None) for key in ("tenant_id", "runtime_task_id", "tool_call_id", "turn_id")):
        return content
    tenant_id = uuid.UUID(str(context.tenant_id))
    async with tenant_scoped_session(tenant_id) as db:
        try:
            _tenant, _principal, actor, session, call, model, _dependencies, _args_hash = await _writer_input(
                db, request, require_sources=False
            )
        except ContentInputReceiptError:
            return content
        if session.audience_kind not in {None, "private"} or session.user_id != actor.id:
            return content
        try:
            body = json.loads(content)
            if call.tool_name == "task_output":
                records = [body["task"]] if body.get("ok") is True else None
            elif call.tool_name == "check_async_task":
                task_id = request.arguments.get("task_id")
                task = await db.get(RuntimeTask, uuid.UUID(task_id), populate_existing=True)
                if task is None:
                    return content
                candidates = [*(capture.records_for(task_id) if capture else []), _task_to_dict(task)]
                record = next((row for row in candidates if _matches_status_body(body, task_id, row)), None)
                if record is None:
                    return content
                records = [record]
            else:
                records = body if isinstance(body, list) else None
            if records is None:
                return content
            from app.services.content_input_receipts import (
                group_source_read, source_read_checkpoint, _preload_execution_sources,
            )
            from app.services.source_read_queries import transcript_event_columns

            with group_source_read(batch_inputs=True, cache_authority=False, source_catalog=True) as frame, source_read_checkpoint(kind="runtime_result"):
                transcript_event_columns(frame)
                completed_ids = [uuid.UUID(str(record["task_id"])) for record in records
                    if record.get("status") == "completed"]
                results = list(await db.scalars(_published_result_statement(
                    tenant_id, context.agent_id, session.id, completed_ids))) if completed_ids else []
                published_results = {uuid.UUID(result.source_run_id): result for result in results}
                if results:
                    await _preload_execution_sources(db, tenant_id, [{"source_kind": "runtime_result",
                        "source_id": f"{context.agent_id}\n{session.id}\n{result.id}"} for result in results])
                sources, unbound, identities, pending, observations = [], [], [], [], []
                failure_projected = False
                principal = execution_principal_from_tool_context(context)
                for index, record in enumerate(records):
                    task = await db.get(RuntimeTask, uuid.UUID(record["task_id"]), populate_existing=True)
                    observed = capture.matching(record) if capture else None
                    if (
                        task is None
                        or task.tenant_id != tenant_id
                        or task.parent_agent_id != context.agent_id
                        or task.root_user_id != actor.id
                        or task.parent_session_id != str(session.id)
                        or observed is None
                        and _task_to_dict(task) != record
                        or not authorize_runtime_task_record(
                            _task_to_dict(task),
                            principal=principal,
                            action="read_output" if call.tool_name == "task_output" else "list",
                        ).allowed
                        or not authorize_runtime_task_record(
                            record, principal=principal, action="read_output" if call.tool_name == "task_output" else "list"
                        ).allowed
                    ):
                        unbound.append("task_read_scope_or_snapshot_unbound")
                        continue
                    identities.append(str(task.id))
                    if observed is not None:
                        observations.append(
                            {"task_id": str(task.id), "record_hash": _hash(record), "observed_at": observed[1]}
                        )
                    from app.services.runtime_display_status import delegation_failure_result_page

                    page = delegation_failure_result_page(
                        task_id=str(uuid.UUID(str(record["task_id"]))),
                        status=record["status"],
                        metadata=record["metadata"],
                        result_summary=record["result"],
                    )
                    if page:
                        # This is a scoped SQL status observation, not a grant to
                        # consume a failed child's prompt, partial output or metadata.
                        # Every reader hands the parent the same plain page
                        # read_runtime_result uses — no codes left to quote.
                        if call.tool_name == "task_output":
                            body["task"] = page
                        elif call.tool_name == "check_async_task":
                            body = page
                        else:
                            body[index] = page
                        failure_projected = True
                        continue
                    if call.tool_name == "check_async_task" and body.get("result") is None and body.get("receipt") is None:
                        # This exact authorized SQL observation contains only task
                        # status/coordinates, not the instruction or result body.
                        continue
                    current = await _task_sources(db, observed[0] if observed else task, session.id,
                        published_results=published_results)
                    if current is None:
                        unbound.append("task_read_sources_unbound")
                    elif current[1]:
                        # Unbound legacy bodies remain withheld by the existing
                        # input compiler. Check a bound result before certifying
                        # its content as a model input, never on a later round.
                        result = published_results.get(task.id)
                        if result is not None and (record.get("result") or record.get("result_summary")):
                            refusals.update(await _task_result_refusals(db, request, [result]))
                        if task.id.hex in refusals:
                            continue
                        sources.extend(current[0])
                    elif task.task_type == "delegation" and task.status == "completed":
                        sources.extend(current[0])
                        pending.append(str(task.id))
                        projection = _pending_result_record(record)
                        if call.tool_name == "task_output":
                            body["task"] = projection
                        elif call.tool_name == "check_async_task":
                            body = {key: value for key, value in body.items() if key not in {"result", "receipt"}}
                            body.update(result=None, receipt=None, result_publication=projection["result_publication"])
                        else:
                            body[index] = projection
                    else:
                        unbound.append("task_read_sources_unbound")
        except (ValueError, TypeError, KeyError, AttributeError, ContentInputReceiptError):
            return content
        if pending or failure_projected or refusals:
            content = json.dumps(_project_refused_results(body, refusals, unbound=unbound), ensure_ascii=False, default=str)
        proof = {
            "schema": "hive.runtime_task_read.v1",
            "invocation_id": str(call.id),
            "model_result_id": str(model.id),
            "model_request_hash": model.model_request_hash,
            "actor_id": str(actor.id),
            "audience": audience_for_session(session),
            "content_hash": _hash(content),
            "args_hash": call.effective_args_hash or call.args_hash,
            "authority_hash": call.authority_snapshot_hash,
            "task_ids": identities,
            "sources": _unique_dependencies(sources),
            "unbound": unbound,
        }
        if pending:
            proof["pending_publication_task_ids"] = pending
        if observations:
            proof["native_sql_observations"] = observations
        identity = uuid.uuid5(call.id, "runtime-task-read")
        row = await db.get(InvocationSpan, identity)
        if row is None:
            db.add(
                InvocationSpan(
                    id=identity,
                    tenant_id=tenant_id,
                    agent_id=context.agent_id,
                    user_id=actor.id,
                    session_id=str(session.id),
                    runtime_task_id=call.run_id,
                    trace_id=f"session-tool:{call.id}",
                    span_id=f"runtime-task-read:{identity}",
                    span_type=_KIND,
                    name=call.tool_name,
                    status="captured",
                    duration_ms=0,
                    started_at=datetime.now(timezone.utc),
                    metadata_json={_KIND: proof},
                )
            )
            await db.commit()
    return content


async def task_read_sources(db, *, tenant_id, agent_id, invocation, model, content_hash):
    from app.services.explicit_memory_authority import audience_for_session

    row = await db.get(InvocationSpan, uuid.uuid5(invocation.id, "runtime-task-read"), populate_existing=True)
    proof = (row.metadata_json or {}).get(_KIND) if row else None
    session = await db.get(ChatSession, invocation.session_id, populate_existing=True)
    valid = (
        row is not None
        and row.tenant_id == tenant_id
        and row.agent_id == agent_id
        and row.session_id == str(invocation.session_id)
        and row.runtime_task_id == invocation.run_id
        and row.span_type == _KIND
        and row.name == invocation.tool_name
        and row.status == "captured"
        and invocation.tool_name in TASK_READ_TOOLS
        and invocation.effect_state == "effect_committed"
        and isinstance(proof, dict)
        and proof.get("schema") == "hive.runtime_task_read.v1"
        and proof.get("invocation_id") == str(invocation.id)
        and proof.get("actor_id") == str(row.user_id)
        and proof.get("content_hash") == content_hash
        and proof.get("args_hash") == (invocation.effective_args_hash or invocation.args_hash)
        and proof.get("authority_hash") == invocation.authority_snapshot_hash
        and model is not None
        and model.tenant_id == tenant_id
        and model.session_id == invocation.session_id
        and model.run_id == invocation.run_id
        and model.provider_request_id == invocation.provider_request_id
        and proof.get("model_result_id") == str(model.id)
        and proof.get("model_request_hash") == model.model_request_hash
        and model.state in {"sealed", "round_committed"}
        and _hash(model.model_request_snapshot_json) == model.model_request_hash
        and session is not None
        and session.tenant_id == tenant_id
        and session.agent_id == agent_id
        and session.audience_kind in {None, "private"}
        and session.user_id == row.user_id
        and isinstance(proof.get("unbound"), list)
        and not proof["unbound"]
    )
    if not valid:
        return [], False
    try:
        if proof.get("audience") != audience_for_session(session):
            return [], False
    except ContentInputReceiptError:
        return [], False
    sources = _stored_dependencies(proof.get("sources"))
    return sources or [], sources is not None
