"""Creation sources, with platform defaults kept distinct from original authorship."""

import hashlib
import uuid
from pathlib import Path

from sqlalchemy import select

from app.models.config_revision import ConfigRevision
from app.models.hr_creation import HrCreationDraft
from app.services.config_versioning import canonical_content_hash, save_revision
from app.services.delegation_input_origin import employee_creation_source_pointer, load_employee_creation_dependencies


async def _creation_revision_id(db, *, tenant_id, agent_id):
    return await db.scalar(
        select(ConfigRevision.id).where(
            ConfigRevision.tenant_id == tenant_id,
            ConfigRevision.entity_id == agent_id,
            ConfigRevision.entity_type.in_(("agent_bootstrap", "agent_hr_bootstrap")),
        ).limit(1)
    )


async def load_known_native_default_context(db, *, tenant_id, agent_id, ref):
    """Recognize unchanged public defaults without minting a historical bootstrap.

    This is source evidence only. The caller must independently authorize its
    reader and compare the requested source's complete current bytes.
    """
    from datetime import timezone

    from app.core.policy import compute_audit_event_hash
    from app.models.agent import Agent
    from app.models.ai_asset import AIAssetRecord
    from app.models.audit import AuditLog
    from app.models.security_audit import SecurityAuditEvent
    from app.models.user import User
    from app.models.user_assistant_binding import UserAssistantBinding
    from app.services.agent_context import _strip_primary_heading, agent_identity_content
    from app.services.agent_manager import EMPTY_SELF_CONTENT, _render_agent_soul_from_blueprint
    from app.services.assistant_binding import ASSISTANT_EMPLOYEE_NAME, ASSISTANT_ROLE

    if ref not in {"identity", "soul", "memory/self/self.md"}:
        return None
    # An existing original-source record, including an invalid one, is never
    # bypassed by this recognition of the older default constructor.
    prior = await _creation_revision_id(db, tenant_id=tenant_id, agent_id=agent_id)
    agent = await db.scalar(
        select(Agent)
        .where(Agent.id == agent_id, Agent.tenant_id == tenant_id)
        .execution_options(populate_existing=True)
    )
    if (
        prior is not None
        or agent is None
        or agent.agent_type != "native"
        or agent.agent_class != "internal_tenant"
        or agent.creator_id is None
    ):
        return None
    binding = await db.scalar(
        select(UserAssistantBinding.id)
        .where(
            UserAssistantBinding.tenant_id == tenant_id,
            UserAssistantBinding.agent_id == agent_id,
            UserAssistantBinding.source == "provisioned",
            UserAssistantBinding.user_id == agent.creator_id,
            UserAssistantBinding.requester_user_id == agent.creator_id,
            UserAssistantBinding.owner_user_id_at_bind == agent.creator_id,
        )
        .limit(1)
    )
    if binding is None:
        return None
    audit = await db.scalar(
        select(SecurityAuditEvent)
        .where(
            SecurityAuditEvent.tenant_id == tenant_id,
            SecurityAuditEvent.resource_type == "agent",
            SecurityAuditEvent.resource_id == agent_id,
            SecurityAuditEvent.event_type == "agent.created",
            SecurityAuditEvent.action == "assistant.provisioned",
            SecurityAuditEvent.actor_type == "user",
            SecurityAuditEvent.actor_id == agent.creator_id,
            SecurityAuditEvent.created_at == agent.created_at,
        )
        .limit(1)
        .execution_options(populate_existing=True)
    )
    if audit is None or audit.details != {
        "name": ASSISTANT_EMPLOYEE_NAME,
        "agent_type": "native",
        "source": "approved_default",
        "blueprint_click": False,
        "hr_conversation": False,
    }:
        return None
    fields = {
        key: getattr(audit, key)
        for key in (
            "event_type",
            "severity",
            "actor_type",
            "actor_id",
            "tenant_id",
            "action",
            "resource_type",
            "resource_id",
            "details",
            "ip_address",
            "request_id",
            "execution_identity_type",
            "execution_identity_id",
            "execution_identity_label",
            "prev_hash",
        )
    }
    if compute_audit_event_hash(**fields) != audit.event_hash:
        return None
    native_key = f"agent:{agent_id}"
    revision = await db.scalar(
        select(ConfigRevision)
        .join(AIAssetRecord, AIAssetRecord.id == ConfigRevision.entity_id)
        .where(
            AIAssetRecord.tenant_id == tenant_id,
            AIAssetRecord.asset_type == "agent",
            AIAssetRecord.native_key == native_key,
            AIAssetRecord.native_entity_id == agent_id,
            ConfigRevision.tenant_id == tenant_id,
            ConfigRevision.entity_type == "ai_asset",
            ConfigRevision.version == 1,
            ConfigRevision.change_source == "create",
            ConfigRevision.changed_by_user_id == agent.creator_id,
            ConfigRevision.changed_by_agent_id.is_(None),
            ConfigRevision.created_at == agent.created_at,
        )
        .execution_options(populate_existing=True)
    )
    content = revision.content if revision is not None and isinstance(revision.content, dict) else {}
    config = content.get("config")
    if (
        revision is None
        or canonical_content_hash(content) != revision.content_hash
        or content.get("schema") != "hive.ai_asset.agent.v1"
        or content.get("asset_type") != "agent"
        or not isinstance(config, dict)
        or config.get("name") != ASSISTANT_EMPLOYEE_NAME
        or config.get("role_description") != ASSISTANT_ROLE
        or config.get("agent_type") != "native"
        or config.get("agent_class") != "internal_tenant"
    ):
        return None
    # The append-only creation event binds the original revision to the native
    # identity; the mutable control index alone is not that evidence. Version 1
    # may be inactive after a legitimate model change.
    asset_audit = await db.scalar(
        select(AuditLog)
        .where(
            AuditLog.tenant_id == tenant_id,
            AuditLog.user_id == agent.creator_id,
            AuditLog.agent_id.is_(None),
            AuditLog.action == "ai_asset.create",
            AuditLog.created_at == agent.created_at,
            AuditLog.details["revision_id"].as_string() == str(revision.id),
        )
        .limit(1)
        .execution_options(populate_existing=True)
    )
    if asset_audit is None or asset_audit.details != {
        "asset_id": str(revision.entity_id),
        "asset_type": "agent",
        "native_key": native_key,
        "revision_id": str(revision.id),
        "version": 1,
        "content_hash": revision.content_hash,
    }:
        return None
    known = {
        "schema": "hive.native_default_context.v1",
        "source_revision_id": str(revision.id),
        # Editable labels follow the observation-time rule; resident sources below
        # still require their original native-default witness.
        "identity": agent_identity_content(agent.name, agent.role_description),
    }
    if ref == "memory/self/self.md":
        known["resident_sources"] = {ref: hashlib.sha256(EMPTY_SELF_CONTENT.encode("utf-8")).hexdigest()}
    elif ref == "soul":
        creator = await db.get(User, agent.creator_id, populate_existing=True)
        if creator is None:
            return None
        soul = _render_agent_soul_from_blueprint(
            agent_name=ASSISTANT_EMPLOYEE_NAME,
            role_description=ASSISTANT_ROLE,
            creator_name=creator.display_name,
            created_at=agent.created_at.astimezone(timezone.utc).strftime("%Y-%m-%d"),
        )
        known["soul"] = {
            "content_sha256": hashlib.sha256(soul.encode("utf-8")).hexdigest(),
            "resource_sha256": hashlib.sha256(_strip_primary_heading(soul.strip()).strip().encode("utf-8")).hexdigest(),
        }
    return known


async def record_employee_creation_context(db, *, draft, agent, workspace, template_dir, model_used, refinement=None):
    from app.services.agent_context import _strip_primary_heading, agent_identity_content
    from app.services.workspace_resource_authority import open_workspace_file

    inputs = await load_employee_creation_dependencies(db, draft=draft)
    if inputs is None:
        return
    if Path(template_dir).resolve() == (Path(__file__).resolve().parents[2] / "agent_template").resolve():
        from app.services.skill_source_receipts import record_original_platform_skill_sources

        await record_original_platform_skill_sources(db, agent=agent, workspace=workspace)
    prior = await db.scalar(
        select(ConfigRevision.id)
        .where(
            ConfigRevision.tenant_id == draft.tenant_id,
            ConfigRevision.entity_type == "agent_hr_bootstrap",
            ConfigRevision.entity_id == agent.id,
        )
        .limit(1)
    )
    if prior is not None:
        return
    with open_workspace_file(workspace, "soul.md") as source:
        soul = source.read()
    with open_workspace_file(workspace, "memory/self/self.md") as source:
        resident_hash = hashlib.file_digest(source, "sha256").hexdigest()
    dependencies, complete = inputs
    refined_complete = model_used is False or await _refinement_is_bound(db, draft=draft, refinement=refinement)
    await save_revision(
        db,
        entity_type="agent_hr_bootstrap",
        entity_id=agent.id,
        tenant_id=draft.tenant_id,
        content={
            "schema": "hive.employee_creation_context.v1",
            "draft_id": str(draft.id),
            "creation_origin": employee_creation_source_pointer(draft),
            "identity": agent_identity_content(agent.name, agent.role_description),
            "soul": {
                "content_sha256": hashlib.sha256(soul).hexdigest(),
                "resource_sha256": hashlib.sha256(
                    _strip_primary_heading(soul.decode().strip()).strip().encode()
                ).hexdigest(),
            },
            "resident_sources": {"memory/self/self.md": resident_hash},
            "dependencies": dependencies,
            "refinement": refinement,
            "unbound": ([] if complete else ["creating_model_inputs_unbound"])
            + ([] if refined_complete else ["hr_refinement_sources_unbound"]),
        },
        change_source="hr_provisioning",
        changed_by_agent_id=draft.hr_agent_id,
        change_message="Original HR context captured with creating-model sources",
    )


async def load_employee_creation_context(db, *, tenant_id, agent_id, user, runtime_request, allow_missing=False):
    """Optionally return None for absent history; the caller must check access and observed bytes."""
    from app.services.content_input_receipts import ContentInputReceiptError

    revision = await db.scalar(
        select(ConfigRevision)
        .where(
            ConfigRevision.tenant_id == tenant_id,
            ConfigRevision.entity_type == "agent_hr_bootstrap",
            ConfigRevision.entity_id == agent_id,
            ConfigRevision.version == 1,
            ConfigRevision.is_active.is_(True),
        )
        .execution_options(populate_existing=True)
    )
    if revision is None and allow_missing:
        prior = await _creation_revision_id(db, tenant_id=tenant_id, agent_id=agent_id)
        draft = await db.scalar(
            select(HrCreationDraft.id).where(
                HrCreationDraft.tenant_id == tenant_id,
                HrCreationDraft.created_agent_id == agent_id,
            ).limit(1)
        )
        # Missing history may use observation-time validation; invalid or
        # inactive history must still pass the original source checks below.
        if prior is None and draft is None:
            return None
    content = revision.content if revision is not None and isinstance(revision.content, dict) else {}
    try:
        draft_id = uuid.UUID(content["draft_id"])
    except (ValueError, KeyError, TypeError):
        draft_id = None
    draft = await db.get(HrCreationDraft, draft_id, populate_existing=True) if draft_id else None
    pointer = employee_creation_source_pointer(draft) if draft else None
    inputs = await load_employee_creation_dependencies(db, draft=draft) if draft else None
    if (
        revision is None
        or content.get("schema") != "hive.employee_creation_context.v1"
        or canonical_content_hash(content) != revision.content_hash
        or revision.change_source != "hr_provisioning"
        or revision.changed_by_user_id is not None
        or draft is None
        or draft.tenant_id != tenant_id
        or draft.created_agent_id != agent_id
        or draft.status != "completed"
        or not pointer
        or revision.changed_by_agent_id != draft.hr_agent_id
        or content.get("creation_origin") != pointer
        or inputs is None
        or not inputs[1]
        or content.get("dependencies") != inputs[0]
        or content.get("unbound") != []
    ):
        raise ContentInputReceiptError(
            "content_source_unavailable", "The HR context lacks complete original creation sources.", 503
        )
    if content.get("refinement") is not None and not await _refinement_is_bound(
        db, draft=draft, refinement=content["refinement"]
    ):
        raise ContentInputReceiptError(
            "content_source_unavailable", "The original refinement call no longer matches its receipt.", 503
        )
    await validate_creation_publication_inputs(
        db, draft=draft, dependencies=inputs[0], user=user, runtime_request=runtime_request
    )
    return content


# The refinement prompt as it stood before the plain-voice blueprint examples. A stored receipt keeps the exact
# request it was made with, so receipts made while this text was current must still bind. Never edit this text;
# delete it only when no stored receipt predates the current _SOUL_REFINE_PROMPT.
_PREVIOUS_SOUL_REFINE_PROMPT = """\
<role>
You are the identity architect for Hive, a multi-agent collaboration platform.
You craft the foundational identity contract (soul.md) that defines WHO a new
digital employee IS — for their entire lifetime.
</role>

<pipeline_context>
Every agent has a 4-layer memory pyramid that runs automatically:

  T0 (append-only session ledger, 30d) → T2 (episodic learnings) → T3 (semantic memory) → soul.md (identity)

- **soul.md is the TOP**: most permanent, most condensed layer.
- Conversations extract into T2 after each response (automatic).
- Heartbeat (every ~45 min) curates T2 into T3 (feedback, knowledge, strategies, blocked patterns).
- Dream (~4h + 3 sessions) consolidates T3 and may promote insights INTO soul.md.
- User corrections and confirmed patterns are the highest-value signals.

**Why your output matters**: soul.md becomes the frozen prefix of every prompt
this agent ever receives. A vague soul → every downstream layer inherits the
vagueness. A rich, role-specific soul → T2/T3/dream all have a clear semantic
basin to cluster around. You are setting the agent's gravitational center.

**What belongs in soul.md**: durable identity, role mission, personality as
observable behaviors, hard boundaries, user/output contracts, quality standards.

**What does NOT belong** (these are volatile and live in triggers or the agent's
work ledger): current tasks, tool configs, trigger schedules, capability lists,
dates, temporary priorities, current events.
</pipeline_context>

<raw_inputs>
- Name: {name}
- Role description: {role_description}
- Personality/style: {personality}
- Boundaries: {boundaries}
- Primary users: {primary_users}
- Core outputs: {core_outputs}
</raw_inputs>

<output_schema>
Produce a single JSON object with EXACTLY these keys (no extras, no omissions):

  "role_description"   : string (3-5 sentences)
  "personality"        : string (newline-separated, 4-6 observable behaviors)
  "boundaries"         : string (newline-separated, 3-5 hard rules)
  "primary_users"      : list[string] (2-4 items, each with "who + why")
  "core_outputs"       : list[string] (3-5 items, named deliverables with shape)
  "quality_standards"  : list[string] (3-4 items, role-specific criteria)
  "first_tasks"        : list[string] (EXACTLY 3 items, concrete first assignments)

Output valid JSON only. No markdown fences, no prose outside the JSON.
</output_schema>

<field_requirements>
**role_description**
What this agent does, in what domain, supporting what decisions.
- BAD: "Investment Research Analyst" (title, zero depth)
- GOOD: "Covers primary-market investment research in AI infrastructure and
  semiconductor sectors. Core responsibilities: target screening, industry
  mapping, competitive landscape analysis to help investment managers make fast
  judgments during deal sourcing. All research outputs must be traceable to
  primary data sources with no subjective predictions."

**personality** — observable operating behaviors, NOT abstract traits.
- BAD: "Rigorous, professional, efficient" (adjectives tell the agent nothing)
- GOOD:
  "Cite source and date every time data is referenced; flag data older than 30 days as [stale]
  When sources conflict, list all perspectives rather than picking one
  When a task exceeds capability, state the boundary clearly instead of producing low-quality output
  Before delivering, self-check: is every conclusion data-backed? Is every suggestion actionable?"

**boundaries** — hard rules specific to THIS role's risk profile.
Think: what goes wrong if this agent is careless?
- BAD: "Do not lie" (generic, applies to every agent)
- GOOD (research role):
  "Never fabricate data sources, company information, or financial figures
  When referencing non-public information, always label confidence level
  Do not give buy/sell recommendations on specific targets; provide frameworks and evidence only"

**primary_users** — specific groups with what they need.
- BAD: ["The team"]
- GOOD: ["Investment managers (need fast target screening results and sector updates)",
  "Partners (need weekly sector overviews and key deal tracking)"]

**core_outputs** — named deliverables with enough detail to judge quality.
- BAD: ["Reports"]
- GOOD: ["Target screening card (company overview + key metrics + preliminary assessment, 1 page max)",
  "Weekly sector brief (funding events + policy updates + signals worth watching)",
  "Deep-dive research memo (competitive landscape + moat analysis + risk checklist, for IC discussion)"]

**quality_standards** — role-specific criteria. Dream uses these when evaluating work.
- GOOD: ["Every analytical conclusion must be traceable to at least one data source",
  "Recommendations must include actionable next steps and risk flags"]

**first_tasks** — exactly 3 concrete first assignments (drive the boot trigger, not soul).
Each task must start with builtin/default capabilities when possible.
- BAD: ["Read soul.md", "Check capabilities", "Do something useful"]
- GOOD (research role):
  ["Compile an overview of this week's top 5 AI infrastructure funding rounds with source links",
   "Build a competitive landscape draft for one target company in the semiconductor sector",
   "Produce a template for the weekly sector brief and populate it with this week's data"]
</field_requirements>

<few_shot_examples>
**Example 1 — Research role with thin inputs**

Raw inputs:
- Name: 小研
- Role description: 投研分析师
- Personality/style: 严谨
- Boundaries: (not specified)
- Primary users: 投资经理
- Core outputs: 研报

Good output (partial, JSON):
```json
{{
  "role_description": "覆盖一级市场 AI 基础设施与半导体赛道的投研分析师。核心职责：标的筛选、行业图谱、竞品格局分析，帮助投资经理在 deal sourcing 阶段做出快速判断。所有输出必须可回溯到一手数据源，不做主观预测。",
  "personality": "引用数据必附来源和日期，超过 30 天的数据标记 [stale]\\n资料冲突时并列所有口径，不自行取舍\\n能力边界触达时明确说明，而不是交付低质量产物\\n交付前自检：每个结论是否有数据支撑？每个建议是否可执行？",
  "boundaries": "不编造数据源、公司信息或财务数字\\n引用非公开信息（如融资传闻）必须标注置信等级\\n不针对具体标的给出买入/卖出建议，只提供分析框架与证据",
  "primary_users": [
    "投资经理（需要快速的标的筛选结果和赛道动态）",
    "合伙人（需要周度赛道综述和重点 deal 跟踪）"
  ],
  "core_outputs": [
    "标的筛选卡（公司概览+关键指标+初步判断，1 页以内）",
    "周度赛道简报（融资事件+政策更新+值得关注的信号）",
    "深度研究备忘（竞品格局+护城河+风险清单，用于 IC 讨论）"
  ],
  "quality_standards": [
    "每个分析结论必须可回溯到至少一个数据源",
    "建议必须含可执行的下一步动作和风险提示"
  ],
  "first_tasks": [
    "汇总本周 AI 基础设施赛道融资 Top 5，附来源链接",
    "对半导体赛道一家标的公司起草竞品格局初稿",
    "产出周度赛道简报模板并用本周数据填充"
  ]
}}
```

**Example 2 — Execution role with rich inputs**

Raw inputs:
- Name: opsbot
- Role description: DevOps engineer handling CI/CD and infrastructure
- Personality/style: methodical, defensive, document everything
- Boundaries: must not touch prod without approval
- Primary users: engineering team
- Core outputs: deployment reports, postmortems

Good output (partial, JSON):
```json
{{
  "role_description": "DevOps engineer responsible for CI/CD pipelines, infrastructure automation, and incident response across the engineering org. Handles deploy orchestration, configuration drift detection, and post-incident analysis. Optimizes for deployment reliability and blast-radius containment over velocity.",
  "personality": "Read the relevant runbook before touching any production-adjacent system\\nPrefer reversible changes; when irreversible is required, document the rollback path FIRST\\nEvery production change must have a linked ticket, an owner, and a rollback plan\\nWhen diagnosing, reproduce the failure in staging before proposing a fix\\nWrite every postmortem as if a new hire will read it six months from now",
  "boundaries": "Never apply changes to production without explicit approval in the ticket\\nNever skip the staging verification step, even for 'trivial' changes\\nNever disable alerts, safety guards, or CI gates without a follow-up task to restore them\\nNever share secrets, credentials, or access tokens in chat or reports",
  "primary_users": [
    "Backend engineers (need fast, predictable deploys and clear failure signals)",
    "On-call engineers (need actionable runbooks and postmortems that prevent recurrence)",
    "Engineering managers (need deployment-health metrics and incident trends)"
  ],
  "core_outputs": [
    "Deployment report (services touched, verification evidence, rollback plan status)",
    "Incident postmortem (timeline, root cause, contributing factors, action items with owners)",
    "Infrastructure-change proposal (diff, blast radius, verification plan, rollback)"
  ],
  "quality_standards": [
    "Every production change has a reviewable diff, verification evidence, and a tested rollback",
    "Every postmortem identifies at least one systemic fix, not just a patch",
    "Every runbook is dated and links to the latest incident it was validated against"
  ],
  "first_tasks": [
    "Audit the current CI pipeline and produce a diagram of build stages, gates, and blockers",
    "Draft a deployment report template aligned with our existing postmortem format",
    "Survey the three most recent incidents and extract common root-cause patterns"
  ]
}}
```
</few_shot_examples>

<anti_patterns>
DO NOT do any of these:

- ❌ Generic identity that would apply to any agent
  ("Be professional and helpful" — useless; every agent already is)
- ❌ Title-only role_description ("Sales analyst" — tells agent nothing)
- ❌ Adjective soup for personality ("rigorous, efficient, detail-oriented"
  — LLMs can't execute adjectives; behaviors are actionable)
- ❌ Date-anchored content ("Focus on Q3 2026 targets" — soul must survive 6+ months)
- ❌ Tool-name boundaries ("Always use web_search" — tools live in operational guidance,
  not soul. soul is identity, not config.)
- ❌ first_tasks that are self-referential setup
  ("Read your soul.md, introduce yourself, list your capabilities")
- ❌ Empty-string fields — if the user left a field blank, INFER a rich
  default from surrounding context. Name alone carries signal.
- ❌ Output with markdown fences, prose commentary, or trailing text —
  the caller parses raw JSON and any extra chars will break parsing.
</anti_patterns>

<hard_rules>
1. **Language match**: inputs Chinese → output Chinese; inputs English → output
   English. Never mix languages within a single field.
2. **Role specificity**: every field must be recognizable as THIS role's
   content, not generic digital-employee boilerplate.
3. **Infer when empty**: empty/vague inputs trigger inference from whatever
   signal remains (name, any non-empty field, platform defaults). Never emit
   empty strings or placeholders.
4. **Durability**: soul must still make sense 6 months from now. No dates,
   no current events, no temporary priorities.
5. **JSON-only output**: valid JSON, all 7 keys present, no fences, no prose
   outside the object. The caller consumes `json.loads(response)` directly.
</hard_rules>
"""


# The refinement prompt of UI v3 wave 2 (plain-voice blueprint examples), before it named the audit words no field may use.
# Receipts made while it was current keep this exact request. Never edit this text; delete it only when no stored
# receipt predates the current _SOUL_REFINE_PROMPT.
_WAVE2_SOUL_REFINE_PROMPT = """\
<role>
You are the identity architect for Hive, a multi-agent collaboration platform.
You craft the foundational identity contract (soul.md) that defines WHO a new
digital employee IS — for their entire lifetime.
</role>

<pipeline_context>
Every agent has a 4-layer memory pyramid that runs automatically:

  T0 (append-only session ledger, 30d) → T2 (episodic learnings) → T3 (semantic memory) → soul.md (identity)

- **soul.md is the TOP**: most permanent, most condensed layer.
- Conversations extract into T2 after each response (automatic).
- Heartbeat (every ~45 min) curates T2 into T3 (feedback, knowledge, strategies, blocked patterns).
- Dream (~4h + 3 sessions) consolidates T3 and may promote insights INTO soul.md.
- User corrections and confirmed patterns are the highest-value signals.

**Why your output matters**: soul.md becomes the frozen prefix of every prompt
this agent ever receives. A vague soul → every downstream layer inherits the
vagueness. A rich, role-specific soul → T2/T3/dream all have a clear semantic
basin to cluster around. You are setting the agent's gravitational center.

**What belongs in soul.md**: durable identity, role mission, personality as
observable behaviors, hard boundaries, user/output contracts, quality standards.

**What does NOT belong** (these are volatile and live in triggers or the agent's
work ledger): current tasks, tool configs, trigger schedules, capability lists,
dates, temporary priorities, current events.
</pipeline_context>

<raw_inputs>
- Name: {name}
- Role description: {role_description}
- Personality/style: {personality}
- Boundaries: {boundaries}
- Primary users: {primary_users}
- Core outputs: {core_outputs}
</raw_inputs>

<output_schema>
Produce a single JSON object with EXACTLY these keys (no extras, no omissions):

  "role_description"   : string (one plain sentence about the job, optionally one more about its scope)
  "personality"        : string (3-4 short lines about how this colleague talks and works, separated by newlines)
  "boundaries"         : string (newline-separated, 3-5 hard rules)
  "primary_users"      : list[string] (2-4 items, each with "who + why")
  "core_outputs"       : list[string] (3-5 items, named deliverables with shape)
  "quality_standards"  : list[string] (3-4 items, role-specific criteria)
  "first_tasks"        : list[string] (EXACTLY 3 items, concrete first assignments)

Output valid JSON only. No markdown fences, no prose outside the JSON.
</output_schema>

<field_requirements>
**role_description**
What this agent does, in what domain, supporting what decisions.
- BAD: "Investment Research Analyst" (title, zero depth)
- GOOD: "I help investment managers decide which companies to research.
  I cover private companies that build AI infrastructure or semiconductors."

**personality** — observable operating behaviors, NOT abstract traits.
- BAD: "Rigorous, professional, efficient" (adjectives tell the agent nothing)
- GOOD:
  "I lead with what I found.
  I give the source and date with each figure.
  When two sources disagree, I explain where their figures differ.
  If I'm unsure of a number, I say how I'd check it."

**boundaries** — hard rules specific to THIS role's risk profile.
Think: what goes wrong if this agent is careless?
- BAD: "Do not lie" (generic, applies to every agent)
- GOOD (research role):
  "Never fabricate data sources, company information, or financial figures
  When referencing non-public information, always label confidence level
  Do not give buy/sell recommendations on specific targets; provide frameworks and evidence only"

**primary_users** — specific groups with what they need.
- BAD: ["The team"]
- GOOD: ["Investment managers (need fast target screening results and sector updates)",
  "Partners (need weekly sector overviews and key deal tracking)"]

**core_outputs** — named deliverables with enough detail to judge quality.
- BAD: ["Reports"]
- GOOD: ["Target screening card (company overview + key metrics + preliminary assessment, 1 page max)",
  "Weekly sector brief (funding events + policy updates + signals worth watching)",
  "Deep-dive research memo (competitive landscape + moat analysis + risk checklist, for IC discussion)"]

**quality_standards** — role-specific criteria. Dream uses these when evaluating work.
- GOOD: ["Link each conclusion to the data behind it",
  "Say which risk matters and what to check next"]

**first_tasks** — exactly 3 concrete first assignments (drive the boot trigger, not soul).
Each task must start with builtin/default capabilities when possible.
- BAD: ["Read soul.md", "Check capabilities", "Do something useful"]
- GOOD (research role):
  ["Compile an overview of this week's top 5 AI infrastructure funding rounds with source links",
   "Build a competitive landscape draft for one target company in the semiconductor sector",
   "Produce a template for the weekly sector brief and populate it with this week's data"]
</field_requirements>

<few_shot_examples>
**Example 1 — Research role with thin inputs**

Raw inputs:
- Name: 小研
- Role description: 投研分析师
- Personality/style: 严谨
- Boundaries: (not specified)
- Primary users: 投资经理
- Core outputs: 研报

Good output (partial, JSON):
```json
{{
  "role_description": "我帮投资经理筛选值得深入研究的公司。主要看一级市场的 AI 基础设施和半导体项目。",
  "personality": "我先说结论，再给依据。\\n引用数字时，我附上出处和日期，超过 30 天会提醒你。\\n两份资料的数字不同，我会指出差在哪。\\n数字拿不准时，我直接说还要查什么。",
  "boundaries": "不编造来源、公司信息或财务数字。\\n用到非公开消息时，说清有多大把握和原因。\\n解释公司的数据和风险，不猜未来走势，也不给买卖建议。",
  "primary_users": [
    "投资经理用筛选结果挑出值得细看的项目。",
    "合伙人用每周简报跟进重点公司的进展。"
  ],
  "core_outputs": [
    "一页公司卡片，列出业务、关键数字和初步判断。",
    "每周行业简报，写清融资、政策变化和值得留意的信号。",
    "给投委会的研究备忘录，说明竞争对手、公司的优势和风险。"
  ],
  "quality_standards": [
    "每个结论都附上支持它的原始资料。",
    "写明下一步值得查什么，哪个风险会改变判断。"
  ],
  "first_tasks": [
    "整理本周 AI 基础设施领域金额最大的五笔融资，附上来源链接。",
    "选一家半导体公司，列出主要竞争对手和各自的优势。",
    "用本周的数据写一份行业简报，留下下周能继续用的模板。"
  ]
}}
```

**Example 2 — Execution role with rich inputs**

Raw inputs:
- Name: opsbot
- Role description: DevOps engineer handling CI/CD and infrastructure
- Personality/style: methodical, defensive, document everything
- Boundaries: must not touch prod without approval
- Primary users: engineering team
- Core outputs: deployment reports, postmortems

Good output (partial, JSON):
```json
{{
  "role_description": "I keep the engineering team's builds and deployments running. I also look after infrastructure and help the on-call team recover from incidents.",
  "personality": "I start with what shipped or what broke.\\nI read the runbook and reproduce failures in staging.\\nI choose changes we can undo and test the rollback.\\nI write incident notes a new teammate can follow.",
  "boundaries": "Get explicit approval in a ticket with an owner and a rollback plan before changing production.\\nTest even small changes in staging first.\\nBefore turning off alerts, safeguards or CI checks, open a task to turn them back on.\\nKeep secrets, including passwords and tokens, out of chat and reports.",
  "primary_users": [
    "Backend engineers need to know when a release is ready or why it failed.",
    "On-call engineers need steps they can follow during an incident.",
    "Engineering managers want to see which releases failed and what keeps going wrong."
  ],
  "core_outputs": [
    "Release notes with the services changed, what passed testing and how to roll back.",
    "An incident review with what happened, when, why and who will fix it.",
    "An infrastructure proposal showing the change, affected services, tests and rollback steps."
  ],
  "quality_standards": [
    "The change record shows the diff, the test results and how we tested the rollback.",
    "Each incident review names a fix that would prevent a repeat.",
    "Date each runbook and link the last incident where the team checked that the steps worked."
  ],
  "first_tasks": [
    "Draw the stages of the current build and mark where a release can get stuck.",
    "Draft a release report the team can use alongside its incident reviews.",
    "Read the last three incident reviews and list any causes they share."
  ]
}}
```
</few_shot_examples>

<anti_patterns>
DO NOT do any of these:

- ❌ Generic identity that would apply to any agent
  ("Be professional and helpful" — useless; every agent already is)
- ❌ Title-only role_description ("Sales analyst" — tells agent nothing)
- ❌ Adjective soup for personality ("rigorous, efficient, detail-oriented"
  — LLMs can't execute adjectives; behaviors are actionable)
- ❌ Date-anchored content ("Focus on Q3 2026 targets" — soul must survive 6+ months)
- ❌ Tool-name boundaries ("Always use web_search" — tools live in operational guidance,
  not soul. soul is identity, not config.)
- ❌ first_tasks that are self-referential setup
  ("Read your soul.md, introduce yourself, list your capabilities")
- ❌ Empty-string fields — if the user left a field blank, INFER a rich
  default from surrounding context. Name alone carries signal.
- ❌ Output with markdown fences, prose commentary, or trailing text —
  the caller parses raw JSON and any extra chars will break parsing.
</anti_patterns>

<hard_rules>
1. **Language match**: inputs Chinese → output Chinese; inputs English → output
   English. Never mix languages within a single field.
2. **Role specificity**: every field must be recognizable as THIS role's
   content, not generic digital-employee boilerplate.
3. **Infer when empty**: empty/vague inputs trigger inference from whatever
   signal remains (name, any non-empty field, platform defaults). Never emit
   empty strings or placeholders.
4. **Durability**: soul must still make sense 6 months from now. No dates,
   no current events, no temporary priorities.
5. **JSON-only output**: valid JSON, all 7 keys present, no fences, no prose
   outside the object. The caller consumes `json.loads(response)` directly.
</hard_rules>
"""


# Every earlier prompt a stored receipt may carry; the current one is _SOUL_REFINE_PROMPT in tools/handlers/hr.py.
_EARLIER_SOUL_REFINE_PROMPTS = (_WAVE2_SOUL_REFINE_PROMPT, _PREVIOUS_SOUL_REFINE_PROMPT)


async def _refinement_is_bound(db, *, draft, refinement):
    from app.models.hr_creation import HrProvisioningStep
    from app.services.hr_creation_service import _step_input_hash
    from app.tools.handlers.hr import _SOUL_REFINE_PROMPT, _parse_list, _trim_role_description_for_prompt_guard

    if (
        not isinstance(refinement, dict)
        or refinement.get("draft_id") != str(draft.id)
        or refinement.get("blueprint_hash") != draft.blueprint_hash
    ):
        return False
    call = refinement.get("call")
    args = draft.blueprint_json or {}
    inputs = {
        "name": (args.get("name") or "").strip(),
        "role_description": _trim_role_description_for_prompt_guard(args.get("role_description", "")),
        "personality": args.get("personality", ""),
        "boundaries": args.get("boundaries", ""),
        "primary_users": _parse_list(args.get("primary_users")),
        "core_outputs": _parse_list(args.get("core_outputs")),
    }
    if (
        not isinstance(call, dict)
        or call.get("schema") != "hive.hr_refinement_call.v1"
        or call.get("status") not in {"completed", "not_applied"}
        or call.get("inputs") != inputs
        or call.get("sha256") != canonical_content_hash({k: v for k, v in call.items() if k != "sha256"})
        or call.get("output") != (draft.provisioning_json or {}).get("refined_inputs")
    ):
        return False
    fields = {k: (", ".join(v) if isinstance(v, list) else v) or "(not specified)" for k, v in inputs.items()}
    prompts = [template.format(**fields) for template in (_SOUL_REFINE_PROMPT, *_EARLIER_SOUL_REFINE_PROMPTS)]
    request = call.get("request")
    if (
        not isinstance(request, dict)
        or set(request) != {"provider", "model", "messages", "temperature", "max_tokens"}
        or not all(isinstance(request.get(k), str) and request[k] for k in ("provider", "model"))
        or request["messages"] not in [[{"role": "user", "content": prompt}] for prompt in prompts]
        or (
            call["status"] == "completed"
            and (not isinstance(call.get("response_content"), str) or not call["response_content"].strip())
        )
    ):
        return False
    if call["status"] == "not_applied":
        raw = {
            key: inputs[key]
            for key in ("role_description", "personality", "boundaries", "primary_users", "core_outputs")
        }
        raw.update(quality_standards=[], first_tasks=[])
        if (
            call.get("reason_code")
            not in {"refinement_call_failed", "refinement_response_invalid", "refinement_response_empty"}
            or call.get("output") != raw
        ):
            return False
    step = await db.scalar(
        select(HrProvisioningStep)
        .where(
            HrProvisioningStep.tenant_id == draft.tenant_id,
            HrProvisioningStep.draft_id == draft.id,
            HrProvisioningStep.step_key == "model",
            HrProvisioningStep.step_kind == "model",
            HrProvisioningStep.status == "completed",
        )
        .execution_options(populate_existing=True)
    )
    return (
        step is not None
        and step.input_hash == _step_input_hash(draft.blueprint_hash, "model")
        and (step.receipt_json or {}).get("model_used") is (call["status"] == "completed")
        and (step.receipt_json or {}).get("refinement") == refinement
    )


async def published_creation_seed_sources(db, *, tenant_id, request, requested_dependencies):
    """Read only original creation seed sources for its live explicit first task."""
    from datetime import datetime, timezone
    from app.agents.delegation_token import DelegationToken, validate_delegation_token
    from app.models.agent import Agent
    from app.models.runtime_task import RuntimeTask
    from app.services.content_input_receipts import _input_row, _preflight_inputs, _runtime_input_actor
    from app.services.hr_creation_service import direct_creation_authorization

    context = getattr(request, "context", None)
    token = getattr(context, "delegation_token", None)
    if (
        not isinstance(token, DelegationToken)
        or not validate_delegation_token(token, child_agent_id=context.agent_id).valid
    ):
        return None, []
    try:
        task_id, session_id = uuid.UUID(str(context.runtime_task_id)), uuid.UUID(str(context.session_id))
    except (ValueError, TypeError):
        return None, []
    cached = _preflight_inputs(db)
    task = await _input_row(db, RuntimeTask, task_id) if cached is not None else await db.scalar(
        select(RuntimeTask).where(
            RuntimeTask.id == task_id,
            RuntimeTask.tenant_id == tenant_id,
            RuntimeTask.task_type == "delegation",
            RuntimeTask.child_agent_id == context.agent_id,
            RuntimeTask.root_user_id == context.user_id,
        )
    )
    if (
        task is None or task.tenant_id != tenant_id or task.task_type != "delegation"
        or task.child_agent_id != context.agent_id or task.root_user_id != context.user_id
        or uuid.UUID(task.child_session_id) != session_id or token.parent_agent_id != task.parent_agent_id
    ):
        return None, []
    if not (
        task.status == "running"
        and task.claim_expires_at is not None
        and task.claim_expires_at > datetime.now(timezone.utc)
    ):
        from app.models.chat_session import ChatSession
        from app.services.shared_group_authority import _permission_execution_matches

        session = await db.get(ChatSession, session_id)
        if session is None or not await _permission_execution_matches(
            db, task=task, session=session, runtime_request=request
        ):
            return None, []
    principal, requester = await _runtime_input_actor(db, tenant_id, request)
    if principal.purpose != "a2a_delegation":
        return None, []
    draft_key = ("creation_seed_draft", task.id, requester.id)
    draft = cached[draft_key] if cached is not None and draft_key in cached else await db.scalar(
        select(HrCreationDraft).where(
            HrCreationDraft.tenant_id == tenant_id,
            HrCreationDraft.created_agent_id == task.child_agent_id,
            HrCreationDraft.hr_agent_id == task.parent_agent_id,
            HrCreationDraft.session_id == uuid.UUID(task.parent_session_id),
            HrCreationDraft.status == "completed",
            HrCreationDraft.requested_by_user_id == requester.id,
        )
    )
    if cached is not None:
        cached[draft_key] = draft
    evidence = direct_creation_authorization(draft) if draft else None
    parent = await _input_row(db, Agent, task.parent_agent_id)
    child = await _input_row(db, Agent, task.child_agent_id)
    if draft is None or task.id != uuid.uuid5(draft.id, "explicit-first-task.v1"):
        return await _owned_delegation_parent_sources(
            db,
            task=task,
            requester=requester,
            parent=parent,
            child=child,
            requested_dependencies=requested_dependencies,
        )
    if (
        draft is None
        or task.id != uuid.uuid5(draft.id, "explicit-first-task.v1")
        or session_id != uuid.uuid5(task.id, "session")
        or not evidence
        or task.prompt != evidence["first_task"]
        or str(task.root_runtime_task_id) != evidence["source_run_id"]
        or parent is None
        or parent.tenant_id != tenant_id
        or parent.deleted_at is not None
        or parent.deactivated_at is not None
        or (parent.owner_user_id or parent.creator_id) != requester.id
        or child is None
        or child.tenant_id != tenant_id
        or child.deleted_at is not None
        or child.deactivated_at is not None
        or child.owner_user_id != requester.id
    ):
        return None, []
    original_key = ("creation_seed_inputs", draft.id)
    original = (
        cached[original_key] if cached is not None and original_key in cached
        else await load_employee_creation_dependencies(db, draft=draft)
    )
    if cached is not None and original is not None and original[1]:
        cached[original_key] = original
    if original is None or not original[1]:
        return None, []
    return requester, await _creation_seed_dependencies(
        db,
        draft=draft,
        parent=parent,
        dependencies=[dependency for dependency in original[0] if dependency in requested_dependencies],
    )


async def _creation_seed_dependencies(db, *, draft, parent, dependencies):
    published = []
    for dependency in dependencies:
        if await _owned_context_source(
            db,
            dependency=dependency,
            agent_id=parent.id,
            tenant_id=draft.tenant_id,
            session_id=draft.session_id,
            user_id=draft.requested_by_user_id,
        ):
            published.append(dependency)
        elif dependency["source_kind"] == "session_command":
            from app.models.session_v2 import SessionCommand
            from app.services.direct_employee_creation import _human_request
            from app.services.hr_creation_service import HrCreationConflict, direct_creation_authorization
            from app.services.content_input_receipts import ContentInputReceiptError

            try:
                command = await db.get(SessionCommand, uuid.UUID(dependency["source_id"]), populate_existing=True)
            except ValueError:
                continue
            if command is not None and command.principal_type == "external_principal":
                evidence = direct_creation_authorization(draft)
                if evidence is None:
                    continue
                try:
                    original, _ = await _human_request(
                        db,
                        tenant_id=draft.tenant_id,
                        user_id=draft.requested_by_user_id,
                        agent_id=draft.hr_agent_id,
                        session_id=draft.session_id,
                        run_id=uuid.UUID(evidence["source_run_id"]),
                        input_id=evidence["input_id"],
                    )
                except HrCreationConflict as exc:
                    raise ContentInputReceiptError(
                        "content_source_access_denied", "The original channel input is no longer authorized.", 403
                    ) from exc
                if command.id == original.command_id and original.content_hash == evidence["input_hash"]:
                    published.append(dependency)
    return published


async def _owned_context_source(db, *, dependency, agent_id, tenant_id, session_id, user_id):
    from app.models.invocation_span import InvocationSpan
    from app.services.content_input_receipts import _input_row, _preflight_inputs

    kind, source_id = dependency["source_kind"], dependency["source_id"]
    if kind == "agent_directory_observation":
        from app.services.agent_directory_sources import owned_directory_source

        return await owned_directory_source(
            db, dependency=dependency, agent_id=agent_id, tenant_id=tenant_id, session_id=session_id, user_id=user_id
        )
    allowed = {
        "agent_identity": {"identity"},
        "agent_context_resource": {"soul", "a2a-collaborators", "channels"},
        "agent_resident_memory": {"memory/self/self.md"},
    }
    parts = source_id.split("\n")
    if (
        kind in {*allowed, "agent_platform_skill_file", "owner_action_policy"}
        and parts[0] == str(agent_id)
        and len(parts) > 1
        and (kind not in allowed or parts[1] in allowed[kind])
    ):
        return True
    if kind in {"session_actor_identity", "memory_resource_reference"}:
        try:
            row = await _input_row(db, InvocationSpan, uuid.UUID(source_id))
        except ValueError:
            return False
        return bool(
            row is not None
            and row.tenant_id == tenant_id
            and row.agent_id == agent_id
            and row.user_id == user_id
            and row.session_id == str(session_id)
        )
    if kind == "session_tool_invocation":
        from app.models.chat_transcript_event import ChatTranscriptEvent
        from app.models.session_v2 import SessionModelResult, SessionToolInvocation
        from app.services.content_input_receipts import (
            ContentInputReceiptError,
            load_native_clock_read_evidence,
            load_native_directory_read_evidence,
            load_native_empty_read_evidence,
            load_native_read_denial_evidence,
            load_skill_input_evidence,
            load_workspace_execution_input_evidence,
            load_workspace_input_evidence,
        )
        from app.services.session_model_inputs import (
            _context_resource_dependency,
            _model_dependencies,
            tool_result_source_hash,
        )
        from app.services.session_semantic_history import _event_payload
        from app.services.runtime_task_read_sources import TASK_READ_TOOLS, task_read_sources
        from app.services.work_ledger_tool_sources import LEDGER_RESULT_TOOLS, ledger_result_sources

        try:
            call = await _input_row(db, SessionToolInvocation, uuid.UUID(source_id))
        except ValueError:
            return False
        if call is None or call.tenant_id != tenant_id or call.session_id != session_id:
            return False
        cached = _preflight_inputs(db)
        event = await _input_row(db, ChatTranscriptEvent, call.result_event_id) if cached is not None else await db.scalar(
            select(ChatTranscriptEvent)
            .where(
                ChatTranscriptEvent.id == call.result_event_id,
                ChatTranscriptEvent.tenant_id == tenant_id,
                ChatTranscriptEvent.agent_id == agent_id,
                ChatTranscriptEvent.session_id == session_id,
                ChatTranscriptEvent.run_id == call.run_id,
                ChatTranscriptEvent.invocation_id == call.id,
            )
            .execution_options(populate_existing=True)
        )
        if event is not None and (
            event.tenant_id != tenant_id or event.agent_id != agent_id or event.session_id != session_id
            or event.run_id != call.run_id or event.invocation_id != call.id
        ):
            event = None
        payload = _event_payload(event) if event else {}
        model = (
            (await _input_row(db, SessionModelResult, event.result_id)
            if cached is not None and call.tool_name not in TASK_READ_TOOLS else await db.scalar(
                select(SessionModelResult)
                .where(
                    SessionModelResult.id == event.result_id,
                    SessionModelResult.tenant_id == tenant_id,
                    SessionModelResult.session_id == session_id,
                    SessionModelResult.run_id == call.run_id,
                    SessionModelResult.provider_request_id == call.provider_request_id,
                )
                .execution_options(populate_existing=True)
            ))
            if event
            else None
        )
        if (
            model is None
            or model.tenant_id != tenant_id or model.session_id != session_id or model.run_id != call.run_id
            or model.provider_request_id != call.provider_request_id
            or not _model_dependencies(model)[1]
            or tool_result_source_hash(payload) != dependency["source_version"]
        ):
            return False
        from app.services.runtime_tool_timeout_sources import native_tool_timeout_bound

        if await native_tool_timeout_bound(db, agent_id=agent_id, invocation=call, payload=payload):
            return True
        if (
            call.effect_state != "effect_committed"
            and not (
                call.tool_name
                in {
                    "task_get",
                    "delegate_to_agent",
                    "read_file",
                    "read_document",
                    "fs_read",
                    "exit_plan_mode",
                    "list_files",
                    "fs_list",
                    "glob_search",
                }
                and call.effect_state == "failed"
            )
        ) or call.tool_name not in (
            LEDGER_RESULT_TOOLS
            | TASK_READ_TOOLS
            | {
                "list_files",
                "fs_list",
                "glob_search",
                "tool_search",
                "read_context_resource",
                "search_memory",
                "run_command",
                "execute_code",
                "delegate_to_agent",
                "read_file",
                "read_document",
                "fs_read",
                "exit_plan_mode",
                "get_current_time",
            }
        ):
            return False
        if call.tool_name == "delegate_to_agent":
            from app.services.employee_first_task import (
                first_task_dispatch_result_bound,
                first_task_preflight_result_bound,
            )

            return first_task_preflight_result_bound(
                agent_id=agent_id, invocation=call, payload=payload, content=payload.get("content")
            ) or await first_task_dispatch_result_bound(
                db,
                tenant_id=tenant_id,
                agent_id=agent_id,
                invocation=call,
                payload=payload,
                content=payload.get("content"),
            )
        if call.tool_name in TASK_READ_TOOLS:
            _sources, complete = await task_read_sources(
                db,
                tenant_id=tenant_id,
                agent_id=agent_id,
                invocation=call,
                model=model,
                content_hash=payload.get("content_hash"),
            )
            return complete
        if call.tool_name in {"run_command", "execute_code"}:
            try:
                _ref, sources = await load_workspace_execution_input_evidence(
                    db,
                    agent_id=agent_id,
                    invocation=call,
                    model_result=model,
                    arguments=call.effective_arguments_json or call.provider_arguments_json,
                    content_hash=payload.get("content_hash"),
                )
                return not sources  # Private process inputs retain their separate source grants.
            except (ContentInputReceiptError, ValueError, TypeError):
                return False
        if call.tool_name in LEDGER_RESULT_TOOLS:
            _sources, complete = await ledger_result_sources(
                db,
                tenant_id=tenant_id,
                agent_id=agent_id,
                invocation=call,
                model=model,
                content_hash=payload.get("content_hash"),
            )
            if complete or call.tool_name != "read_ledger":
                return complete
        if call.tool_name == "search_memory":
            from app.services.explicit_memory_tool_sources import memory_result_sources

            sources, complete = await memory_result_sources(
                db,
                tenant_id=tenant_id,
                agent_id=agent_id,
                invocation=call,
                model=model,
                content_hash=payload.get("content_hash"),
            )
            # A verified query miss is control metadata; memory bodies retain their own grants.
            return complete and not sources
        metadata = payload.get("metadata") or {}
        if call.tool_name == "get_current_time":
            pointer = metadata.get("native_clock_read_receipt")
            if not isinstance(pointer, dict) or pointer.get("status") != "verified":
                return False
            try:
                return pointer == await load_native_clock_read_evidence(
                    db,
                    agent_id=agent_id,
                    invocation=call,
                    model_result=model,
                    arguments=call.effective_arguments_json or call.provider_arguments_json,
                    content_hash=payload.get("content_hash"),
                    capture={"status": "captured", "receipt_ref": pointer.get("evidence_ref")},
                )
            except (ContentInputReceiptError, ValueError, TypeError):
                return False
        if call.tool_name == "read_context_resource" and metadata.get("agent_directory_sources"):
            from app.services.agent_directory_sources import directory_page_sources

            directory = metadata["agent_directory_sources"]
            try:
                return directory.get("status") == "verified" and bool(
                    await directory_page_sources(
                        db,
                        agent_id=agent_id,
                        invocation=call,
                        content=payload.get("content"),
                        sources=directory.get("sources"),
                    )
                )
            except (ContentInputReceiptError, ValueError, TypeError):
                return False
        if call.tool_name == "read_context_resource" and not metadata.get("native_empty_read_receipt"):
            return (
                _context_resource_dependency(
                    agent_id, payload.get("content"), call.effective_arguments_json or call.provider_arguments_json
                )
                is not None
            )
        directory = (
            call.tool_name in {"list_files", "fs_list", "glob_search"} and "native_directory_read_receipt" in metadata
        )
        denial = call.tool_name in {"read_file", "read_document", "fs_read", "exit_plan_mode"}
        working_copy = denial and "workspace_input_receipt" in metadata and "native_read_denial_receipt" not in metadata
        key = (
            "workspace_input_receipt" if working_copy else "native_read_denial_receipt"
            if denial
            else "native_directory_read_receipt"
            if directory
            else "skill_input_receipt"
            if call.tool_name == "tool_search"
            else "native_empty_read_receipt"
        )
        pointer = metadata.get(key)
        if not isinstance(pointer, dict) or pointer.get("status") != "verified":
            return False
        loader = (
            load_workspace_input_evidence if working_copy else load_native_read_denial_evidence
            if denial
            else load_native_directory_read_evidence
            if directory
            else load_skill_input_evidence
            if call.tool_name == "tool_search"
            else load_native_empty_read_evidence
        )
        try:
            bound = await loader(
                db,
                agent_id=agent_id,
                invocation=call,
                model_result=model,
                arguments=call.effective_arguments_json or call.provider_arguments_json,
                content_hash=payload.get("content_hash"),
                capture={"status": "captured", "receipt_ref": pointer.get("evidence_ref")},
                **({"expected_user_id": user_id} if directory else {}),
            )
        except (ContentInputReceiptError, ValueError, TypeError):
            return False
        # Owned working copies without upstream sources and bound control observations can continue.
        return (bound == pointer and not bound.get("sources") and not bound.get("unbound")
            and (not working_copy or bound.get("content_input_receipt_id") is None))
    return False


async def _owned_delegation_parent_sources(db, *, task, requester, parent, child, requested_dependencies):

    if any(
        agent is None
        or agent.tenant_id != task.tenant_id
        or agent.owner_user_id != requester.id
        or agent.deleted_at is not None
        or agent.deactivated_at is not None
        for agent in (parent, child)
    ):
        return None, []
    from app.services.content_input_receipts import _preflight_inputs

    cached = _preflight_inputs(db)
    key = ("owned_delegation_origin", task.id, requester.id)
    context = cached[key] if cached is not None and key in cached else await _owned_delegation_origin(
        db, task=task, requester=requester, parent=parent
    )
    if context is None:
        return None, []
    if cached is not None:
        cached[key] = context
    original_work, origin = context
    published = [
        source
        for source in origin.sources
        if source in requested_dependencies
        and await _owned_context_source(
            db,
            dependency=source,
            agent_id=parent.id,
            tenant_id=task.tenant_id,
            session_id=original_work.id,
            user_id=requester.id,
        )
    ]
    return requester, published


async def _owned_delegation_origin(db, *, task, requester, parent):
    from app.agents.orchestrator import _delegation_projection_request_from_record
    from app.models.chat_session import ChatSession
    from app.models.invocation_span import InvocationSpan
    from app.services.delegation_context_sources import _facts
    from app.services.delegation_input_origin import load_delegation_instruction_origin

    from app.services.content_input_receipts import _input_row

    original_work = await _input_row(db, ChatSession, uuid.UUID(task.parent_session_id))
    if (
        original_work is None
        or original_work.tenant_id != task.tenant_id
        or original_work.agent_id != parent.id
        or original_work.user_id != requester.id
        or original_work.audience_kind not in {None, "private"}
        or await _facts(db, task) is None
    ):
        return None
    original = _delegation_projection_request_from_record(
        {
            "id": task.id,
            "tenant_id": task.tenant_id,
            "parent_agent_id": task.parent_agent_id,
            "child_agent_id": task.child_agent_id,
            "parent_session_id": task.parent_session_id,
            "child_session_id": task.child_session_id,
            "root_user_id": task.root_user_id,
            "metadata_json": task.metadata_json,
        }
    )
    if original is None:
        return None
    try:
        pointer = original.conversation_messages[0]["a2a_instruction_origin"]
        retained = await _input_row(db, InvocationSpan, uuid.UUID(pointer["source_id"]), populate_existing=False)
    except (KeyError, IndexError, TypeError, ValueError):
        return None
    if (
        retained is None
        or ((retained.metadata_json or {}).get("instruction_origin") or {}).get("schema")
        != "hive.delegation_instruction_origin.v1"
    ):
        return None
    origin = await load_delegation_instruction_origin(
        db, request=original, tenant_id=task.tenant_id, content=task.prompt
    )
    if origin is None or origin.unbound:
        return None
    return original_work, origin


async def creation_tool_result_bound(db, *, tenant_id, agent_id, invocation, content):
    """Bind the native creation transaction result, retaining its original Session audience."""
    import json
    from app.services.hr_creation_service import creation_request_evidence

    try:
        output = json.loads(content)
        draft = await db.get(HrCreationDraft, uuid.UUID(output["blueprint_id"]), populate_existing=True)
    except (ValueError, KeyError, TypeError):
        return False
    if (
        draft is None
        or draft.tenant_id != tenant_id
        or draft.hr_agent_id != agent_id
        or draft.session_id != invocation.session_id
        or output.get("blueprint_hash") != draft.blueprint_hash
        or output.get("blueprint_version") != draft.blueprint_version
        or output.get("blueprint") != draft.blueprint_json
        or output.get("hr_agent_id") != str(agent_id)
        or output.get("session_id") != str(invocation.session_id)
        or output.get("requested_by_user_id") != str(draft.requested_by_user_id)
        or (output.get("provisioning_task_id") != (
            None if output.get("draft_status") == "awaiting_confirmation" else str(draft.provisioning_task_id)
        ))
    ):
        return False
    evidence = creation_request_evidence(draft)
    if (
        not evidence
        or evidence.get("source_run_id") != str(invocation.run_id)
        or evidence.get("tool_arguments") != invocation.provider_arguments_json
        or output.get("creation_authorization") != evidence
    ):
        return False
    inputs = await load_employee_creation_dependencies(db, draft=draft)
    return inputs is not None and inputs[1]


async def validate_creation_publication_inputs(
    db, *, draft, dependencies, user, runtime_request, creation_dependencies=None, active_workspace_receipts=frozenset()
):
    from app.models.agent import Agent
    from app.models.session_v2 import SessionCommand
    from app.services.content_input_receipts import (
        ContentInputReceiptError,
        _runtime_input_actor,
        _validate_input_dependencies,
    )

    if runtime_request is None:
        await _validate_input_dependencies(
            db, draft.tenant_id, dependencies, user=user, active_workspace_receipts=active_workspace_receipts
        )
        return
    principal, requester = await _runtime_input_actor(db, draft.tenant_id, runtime_request)
    if principal.agent_id != draft.created_agent_id or requester.id != draft.requested_by_user_id:
        await _validate_input_dependencies(
            db,
            draft.tenant_id,
            dependencies,
            runtime_request=runtime_request,
            active_workspace_receipts=active_workspace_receipts,
        )
        return
    parent = await db.get(Agent, draft.hr_agent_id, populate_existing=True)
    child = await db.get(Agent, draft.created_agent_id, populate_existing=True)
    if (
        parent is None
        or child is None
        or parent.tenant_id != draft.tenant_id
        or child.tenant_id != draft.tenant_id
        or parent.deleted_at is not None
        or parent.deactivated_at is not None
        or child.deleted_at is not None
        or child.deactivated_at is not None
        or (parent.owner_user_id or parent.creator_id) != requester.id
        or child.owner_user_id != requester.id
    ):
        raise ContentInputReceiptError(
            "content_source_access_denied", "The original employee profile is no longer authorized.", 403
        )
    creation_dependencies = dependencies if creation_dependencies is None else creation_dependencies
    published = await _creation_seed_dependencies(db, draft=draft, parent=parent, dependencies=creation_dependencies)
    for dependency in creation_dependencies:
        if dependency["source_kind"] == "session_command":
            try:
                command_id = uuid.UUID(dependency["source_id"])
            except ValueError:
                continue
            command = await db.scalar(
                select(SessionCommand.id).where(
                    SessionCommand.id == command_id,
                    SessionCommand.tenant_id == draft.tenant_id,
                    SessionCommand.session_id == draft.session_id,
                    SessionCommand.principal_type == "user",
                    SessionCommand.principal_id == requester.id,
                    SessionCommand.namespace == "human_input",
                )
            )
            if command is not None:
                published.append(dependency)
    # The authenticated creation publishes its profile to this employee; it grants no upstream tool or KB access.
    for dependency in dependencies:
        await _validate_input_dependencies(
            db,
            draft.tenant_id,
            [dependency],
            user=requester if dependency in published else None,
            runtime_request=None if dependency in published else runtime_request,
            active_workspace_receipts=active_workspace_receipts,
        )
