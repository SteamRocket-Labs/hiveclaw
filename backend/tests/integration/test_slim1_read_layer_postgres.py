"""P3 item 1: the read layer stops hauling and re-hashing whole sealed model requests, and each link of the
to-do ledger chain is resolved once per preflight."""

import json
from contextlib import nullcontext
from datetime import UTC, datetime, timedelta
from time import perf_counter
from uuid import UUID, uuid5

import pytest
from sqlalchemy import select, update

from app.database import pin_rls_tenant_context
from app.models.chat_transcript_event import ChatTranscriptEvent
from app.models.runtime_result import RuntimeResultObject
from app.models.session_v2 import SessionModelResult
from tests.integration import test_unverified_t2_recovery_postgres as support
from tests.integration.test_r19a_consumed_result import auxiliary_models  # noqa: F401
from tests.integration.test_r22a_owned_delegation_result_postgres import _file_result, _read
from tests.integration.test_web_chat_worker_restart_kernel_recovery import ScriptedLLMClient

pytestmark = pytest.mark.usefixtures("migrated_pg_url")
t2_work = support.t2_work

PAD_KEY = "slim1_padding"
PAD_BYTES = 1_500_000


async def _pad_sealed_requests(owner, tenant_id):
    """Pad every sealed request outside input_bindings, keeping its recorded request hash true."""
    from app.services.session_model_inputs import _hash

    async with owner() as db:
        rows = list(await db.scalars(select(SessionModelResult).where(
            SessionModelResult.tenant_id == tenant_id, SessionModelResult.state.in_(("sealed", "round_committed")))))
        for row in rows:
            old = row.model_request_hash
            snapshot = {**row.model_request_snapshot_json, PAD_KEY: "x" * PAD_BYTES}
            row.model_request_snapshot_json, row.model_request_hash = snapshot, _hash(snapshot)
            await db.execute(update(ChatTranscriptEvent).where(ChatTranscriptEvent.tenant_id == tenant_id,
                ChatTranscriptEvent.content_hash == old).values(content_hash=row.model_request_hash))
        await db.commit()
    return len(rows)


def _count_padded_hashes(monkeypatch):
    """Count hash computations over a padded request snapshot, wherever the three request hashers are used."""
    from app.services import session_model_inputs, session_model_round, session_tool_runtime

    hashed = []
    for module, name in ((session_model_inputs, "_hash"), (session_tool_runtime, "_sha256"),
        (session_model_round, "_sha256")):
        def wrap(original, where=f"{module.__name__}.{name}"):
            def counted(value, *args, **kwargs):
                if isinstance(value, dict) and PAD_KEY in value:
                    hashed.append(where)
                return original(value, *args, **kwargs)
            return counted

        monkeypatch.setattr(module, name, wrap(getattr(module, name)))
    return hashed


def _observe_catalogue(monkeypatch):
    """Record every retained catalogue model result and every canonical-delegation model row."""
    from app.services import content_input_receipts as receipts, runtime_result_sources, source_read_queries

    retained, canonical = [], []
    load = source_read_queries.load_source_catalogue
    checkpoint = runtime_result_sources._canonical_checkpoint

    async def observed_load(db, tenant_id, dependencies, closure_sql):
        outcome = await load(db, tenant_id, dependencies, closure_sql)
        scope = receipts._DISCLOSURE_SOURCE_VALIDATIONS.get()
        retained.extend(row for key, row in scope.retained.items()
            if isinstance(key, tuple) and key[0] is SessionModelResult)
        return outcome

    async def observed_checkpoint(db, tenant_id):
        vector = await checkpoint(db, tenant_id)
        canonical.extend(row[3] for row in (vector or {}).values() if row[3] is not None)
        return vector

    monkeypatch.setattr(source_read_queries, "load_source_catalogue", observed_load)
    monkeypatch.setattr(runtime_result_sources, "_canonical_checkpoint", observed_checkpoint)
    return retained, canonical


@pytest.mark.usefixtures("auxiliary_models")
async def test_parent_read_of_a_colleague_result_never_hauls_or_rehashes_sealed_requests(
    owner_sessionmaker, app_user_sessionmaker, monkeypatch, tmp_path,
):
    from app.services.runtime_result_sources import load_canonical_result_sources

    seed = await _file_result(owner_sessionmaker, app_user_sessionmaker, monkeypatch, tmp_path)

    async def sources():
        async with app_user_sessionmaker() as db:
            await pin_rls_tenant_context(db, seed["tenant_id"])
            result = await db.get(RuntimeResultObject, seed["result_id"])
            _task, found, _receipts = await load_canonical_result_sources(db, result)
            return sorted(json.dumps(source, sort_keys=True) for source in found)

    sources_before, page_before = await sources(), await _read(seed)
    assert page_before["status"] == "ok" and page_before["complete"] is True, page_before
    assert any('"workspace_artifact"' in source for source in sources_before)
    padded = await _pad_sealed_requests(owner_sessionmaker, seed["tenant_id"])
    assert padded >= 4  # the colleague's rounds and the parent's own rounds
    sources_after = await sources()  # outside any preflight, so it may hash; counted reads start below

    hashed = _count_padded_hashes(monkeypatch)
    retained, canonical = _observe_catalogue(monkeypatch)
    started = perf_counter()
    page = await _read(seed)  # the real read_runtime_result handler: validate_runtime_result_sources and the catalogue
    elapsed = perf_counter() - started
    print("SLIM1_READ_WALL_S", round(elapsed, 3), "padded_results", padded, "retained_models", len(retained))
    print("SLIM1_PADDED_HASHES", len(hashed), "snapshots_retained",
        sum(getattr(row, "model_request_snapshot_json", None) is not None for row in (*retained, *canonical)))
    assert page == page_before  # the read validates to the same result as before the padding
    assert sources_after == sources_before  # and to the same sources

    assert retained and canonical, (len(retained), len(canonical))
    # A canonical row carries input_bindings alone, so it may have no snapshot attribute at all.
    assert [row.id for row in (*retained, *canonical)
        if getattr(row, "model_request_snapshot_json", None) is not None] == []
    assert hashed == [], hashed


@pytest.mark.usefixtures("auxiliary_models")
async def test_incomplete_coverage_and_unsealed_requests_still_get_their_full_snapshot(
    owner_sessionmaker, app_user_sessionmaker, monkeypatch, tmp_path,
):
    from app.services.content_input_receipts import (
        _DISCLOSURE_SOURCE_VALIDATIONS, _input_row, _preflight_inputs, _preload_execution_sources, group_source_read,
    )
    from app.services.session_model_inputs import _hash, _model_dependencies

    seed = await _file_result(owner_sessionmaker, app_user_sessionmaker, monkeypatch, tmp_path)
    async with owner_sessionmaker() as db:
        models = list(await db.scalars(select(SessionModelResult).where(
            SessionModelResult.run_id == seed["child_id"]).order_by(SessionModelResult.round_id)))
        assert len(models) == 2 and all(model.state in {"sealed", "round_committed"} for model in models)
        complete, incomplete = models
        assert complete.model_request_snapshot_json["input_bindings"]["dependency_coverage"] == {"complete": True}
        snapshot = json.loads(json.dumps(incomplete.model_request_snapshot_json))
        snapshot["input_bindings"]["dependency_coverage"] = {"complete": False}
        incomplete.model_request_snapshot_json, incomplete.model_request_hash = snapshot, _hash(snapshot)
        ids = {"complete": complete.id, "incomplete": incomplete.id}
        sources = [{"source_kind": "session_model_result", "source_id": str(model.id),
            "source_version": model.model_request_hash} for model in (complete, incomplete)]
        await db.commit()

    async with app_user_sessionmaker() as db:
        await pin_rls_tenant_context(db, seed["tenant_id"])
        oracle = {name: await db.get(SessionModelResult, identity, populate_existing=True)
            for name, identity in ids.items()}
        expected = {name: _model_dependencies(row) for name, row in oracle.items()}
        assert expected["complete"][1] is True and expected["incomplete"][1] is False
        assert expected["incomplete"][0], "the incomplete request still lists the dependencies it did bind"
        with group_source_read(batch_inputs=True, cache_authority=False, source_catalog=True):
            await _preload_execution_sources(db, seed["tenant_id"], sources)
            rows = _preflight_inputs(db)
            catalogued = {name: rows[SessionModelResult, identity] for name, identity in ids.items()}
            assert {name: _model_dependencies(row) for name, row in catalogued.items()} == expected
            # A sealed, complete request is read through its bindings alone; recovery keeps the whole request.
            assert catalogued["complete"].model_request_snapshot_json is None
            assert catalogued["complete"].input_bindings == oracle["complete"].model_request_snapshot_json["input_bindings"]
            assert catalogued["incomplete"].model_request_snapshot_json == oracle["incomplete"].model_request_snapshot_json
            assert _DISCLOSURE_SOURCE_VALIDATIONS.get().source_catalog

    # An unsealed request has no catalogue row; the live fallback returns its full snapshot as before.
    async with owner_sessionmaker() as db:
        (await db.get(SessionModelResult, ids["complete"])).state = "needs_reconciliation"
        await db.commit()
    async with app_user_sessionmaker() as db:
        await pin_rls_tenant_context(db, seed["tenant_id"])
        row = await _input_row(db, SessionModelResult, ids["complete"])
        original = await db.get(SessionModelResult, ids["complete"], populate_existing=True)
        assert row.state == "needs_reconciliation"
        assert row.model_request_snapshot_json == original.model_request_snapshot_json
        assert _model_dependencies(row) == ([], False)


async def _run_ledger_chain(t2_work, owner_sessionmaker, monkeypatch, links):
    import app.runtime.invoker as invoker
    from app.models.capability_policy import CapabilityPolicy
    from app.models.runtime_task import RuntimeTask
    from app.services.runtime_task_fence import reset_runtime_task_fence, set_runtime_task_fence
    from app.services.web_chat_runtime import execute_web_chat_run

    s = t2_work
    title = "Verify the authorized report"
    operations = [("track_todo", {"action": "add", "title": title})] + [
        ("track_todo", {"action": "update", "title": title, "status": ("in_progress", "pending")[index % 2],
            "description": f"step {index}"}) for index in range(links - 1)]
    client = ScriptedLLMClient([{"tool_calls": [{"id": f"ledger-{index}", "type": "function",
        "function": {"name": name, "arguments": json.dumps(arguments)}}], "finish_reason": "tool_calls"}
        for index, (name, arguments) in enumerate(operations)] + [{"content": "Done.", "finish_reason": "stop"}])
    monkeypatch.setattr(invoker, "create_llm_client", lambda **_kwargs: client)
    async with owner_sessionmaker() as db:
        db.add(CapabilityPolicy(tenant_id=s["tenant_id"], capability="agent.task.track", allowed=True,
            requires_approval=False))
        (await db.get(RuntimeTask, s["run_id"])).claim_expires_at = datetime.now(UTC) + timedelta(minutes=10)
        await db.commit()
    fence = set_runtime_task_fence(task_id=s["run_id"], worker_id="kernel-worker-1", claim_version=1)
    try:
        await execute_web_chat_run(s["run_id"])
    finally:
        reset_runtime_task_fence(fence)
    assert len(client.requests) == links + 1


async def test_each_ledger_link_is_resolved_once_per_preflight(
    t2_work, owner_sessionmaker, app_user_sessionmaker, monkeypatch
):
    from app.models.invocation_span import InvocationSpan
    from app.models.session_v2 import SessionToolInvocation
    from app.services import work_ledger_tool_sources as ledger
    from app.services.content_input_receipts import group_source_read
    from app.services.historical_model_inputs import source_resolution
    from app.services.session_model_inputs import _origin_dependencies
    from app.services.source_read_queries import model_input_statement

    links = 30
    s = t2_work
    await _run_ledger_chain(t2_work, owner_sessionmaker, monkeypatch, links)

    async with app_user_sessionmaker() as db:
        await pin_rls_tenant_context(db, s["tenant_id"])
        calls = sorted(await db.scalars(select(SessionToolInvocation).where(SessionToolInvocation.run_id == s["run_id"])),
            key=lambda call: int(call.provider_tool_use_id.rpartition("-")[2]))
        assert len(calls) == links and all(call.effect_state == "effect_committed" for call in calls)
        identities = [uuid5(call.id, "work-ledger-tool-result") for call in calls]
        proofs = [(await db.get(InvocationSpan, identity)).metadata_json["ledger_result"] for identity in identities]
        assert all(proof["ledger_complete"] is True for proof in proofs)
        assert [proof["ledger_inputs"] for proof in proofs[1:]] == [[str(identity)] for identity in identities[:-1]]

        async def resolve_all():
            """Every ledger result in history, each resolved the way a round's source check resolves it."""
            outcomes = []
            for call, proof in zip(calls, proofs):
                model = (await db.execute(model_input_statement().where(
                    SessionModelResult.id == UUID(proof["model_result_id"])))).first()
                outcomes.append(await ledger.ledger_result_sources(db, tenant_id=s["tenant_id"],
                    agent_id=s["agent_id"], invocation=call, model=model, content_hash=proof["content_hash"]))
            return outcomes

        executions = []  # every time a ledger link is actually resolved, not every time one is asked for
        resolve = ledger._resolve_snapshot_sources

        async def counted(*args, **kwargs):
            executions.append(kwargs["identity"])
            return await resolve(*args, **kwargs)

        monkeypatch.setattr(ledger, "_resolve_snapshot_sources", counted)

        async def measure(preflight):
            executions.clear()
            if preflight:
                with group_source_read(batch_inputs=True, cache_authority=False):
                    outcomes = await resolve_all()
            else:
                outcomes = await resolve_all()
            return outcomes, len(executions)

        uncached, uncached_count = await measure(False)
        cached, cached_count = await measure(True)
        print("SLIM1_LEDGER_EXECUTIONS", "uncached", uncached_count, "preflight", cached_count)
        assert cached == uncached
        assert all(complete for _sources, complete in uncached)
        assert {ref["source_id"] for ref in cached[-1][0]} == {str(call.id) for call in calls[:-1]}
        assert uncached_count >= links * (links - 1) // 2 - links
        assert cached_count <= 2 * links, cached_count

        # The scopes a real round runs in: the round preflight, and round assembly (build_model_input_bindings
        # opens exactly source_resolution() and no group scope). Each reaches the ledger through _origin_dependencies,
        # the way a round's source check does; a call outside any scope shares nothing.
        refs = [f"session-tool-result:{call.id}" for call in calls]

        async def measure_origins(scope):
            executions.clear()
            with scope():
                outcomes = [await _origin_dependencies(db, tenant_id=s["tenant_id"], agent_id=s["agent_id"], ref=ref)
                    for ref in refs]
            return outcomes, len(executions)

        alone, alone_count = await measure_origins(nullcontext)
        assert all(complete for _dependencies, complete in alone)
        assert alone_count >= links * (links - 1) // 2 - links, alone_count
        in_scope = {}
        for name, scope in (("round preflight", lambda: group_source_read(
                batch_inputs=True, cache_authority=False, source_catalog=True)),
                ("round assembly", source_resolution)):
            in_scope[name] = await measure_origins(scope)
            print("SLIM1_LEDGER_EXECUTIONS", name, "alone", alone_count, "in scope", in_scope[name][1])
        for name, (shared, shared_count) in in_scope.items():
            assert shared == alone, name
            assert shared_count <= 2 * links, (name, shared_count)

        # A broken link in the middle makes every later result incomplete, exactly as without the cache.
        broken = 15
        async with owner_sessionmaker() as writer:
            span = await writer.get(InvocationSpan, identities[broken])
            span.metadata_json = {"ledger_result": {**span.metadata_json["ledger_result"], "ledger_complete": False}}
            await writer.commit()
        await db.get(InvocationSpan, identities[broken], populate_existing=True)
        uncached, _ = await measure(False)
        cached, cached_count = await measure(True)
        assert cached == uncached
        assert [complete for _sources, complete in cached] == [True] * (broken + 1) + [False] * (links - broken - 1)
        assert cached_count <= 2 * links, cached_count

        # A cycle in the recorded chain still ends in an incomplete answer, from every entry and with or without the cache.
        async with owner_sessionmaker() as writer:
            span = await writer.get(InvocationSpan, identities[broken])
            span.metadata_json = {"ledger_result": {**span.metadata_json["ledger_result"], "ledger_complete": True}}
            first = await writer.get(InvocationSpan, identities[0])
            first.metadata_json = {"ledger_result": {**first.metadata_json["ledger_result"],
                "ledger_inputs": [str(identities[-1])]}}
            await writer.commit()
        for identity in identities[:2]:
            await db.get(InvocationSpan, identity, populate_existing=True)
        await db.get(InvocationSpan, identities[broken], populate_existing=True)
        uncached, _ = await measure(False)
        cached, cached_count = await measure(True)
        assert cached == uncached
        assert [complete for _sources, complete in cached] == [True] + [False] * (links - 1)
        assert cached_count <= 2 * links, cached_count
