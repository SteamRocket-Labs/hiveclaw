import type { TFunction } from 'i18next';
import type { CompanyKnowledgeIntake } from '../../api/domains/companyKnowledge';
import type { PersonalKnowledgeDocumentSummary } from '../../api/domains/knowledge';
import type { Agent } from '../../types';

export type LibraryTab = 'results' | 'mine' | 'pending' | 'company';

export function isAssistantColleague(agent: Pick<Agent, 'name'>, index: number): boolean {
  const normalized = String(agent.name || '').trim().toLowerCase();
  return (
    index === 0
    || normalized === '我的助理'
    || normalized === 'my assistant'
    || normalized === 'default assistant'
  );
}

const TEXT_FILE_EXTENSIONS = new Set([
  '.md', '.markdown', '.txt', '.csv', '.tsv', '.json', '.jsonl', '.yaml', '.yml',
  '.xml', '.html', '.htm', '.css', '.scss', '.less', '.js', '.jsx', '.mjs', '.cjs',
  '.ts', '.tsx', '.py', '.rb', '.go', '.rs', '.java', '.kt', '.c', '.h', '.cpp', '.hpp',
  '.sh', '.bash', '.zsh', '.sql', '.log', '.ini', '.toml', '.env', '.cfg', '.conf',
  '.rst', '.tex', '.svg',
]);

export function isTextDeliverableName(name: string): boolean {
  const trimmed = String(name || '').trim().toLowerCase();
  const lastDot = trimmed.lastIndexOf('.');
  if (lastDot <= 0) return false;
  return TEXT_FILE_EXTENSIONS.has(trimmed.slice(lastDot));
}

export function isBinaryPlaceholderContent(content: string | null | undefined): boolean {
  if (typeof content !== 'string') return false;
  return /^\[二进制文件:\s/.test(content.trim());
}

export function parseLibraryTimestamp(value: string | null | undefined): number {
  if (!value) return 0;
  const trimmed = value.trim();
  if (!trimmed) return 0;
  if (/^\d+(?:\.\d+)?$/.test(trimmed)) {
    const seconds = Number(trimmed);
    return Number.isFinite(seconds) ? seconds * 1000 : 0;
  }
  const parsed = Date.parse(trimmed);
  return Number.isNaN(parsed) ? 0 : parsed;
}

export function parseLibraryTab(raw: string | null | undefined): LibraryTab {
  if (raw === 'mine' || raw === 'pending' || raw === 'company' || raw === 'results') {
    return raw;
  }
  return 'results';
}

export function formatLibraryDate(value: string | null | undefined): string {
  const ts = parseLibraryTimestamp(value);
  if (!ts) return '';
  const date = new Date(ts);
  if (Number.isNaN(date.getTime())) return '';
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  const now = new Date();
  if (
    date.getFullYear() === now.getFullYear()
    && date.getMonth() === now.getMonth()
    && date.getDate() === now.getDate()
  ) {
    const hours = String(date.getHours()).padStart(2, '0');
    const minutes = String(date.getMinutes()).padStart(2, '0');
    return `${hours}:${minutes}`;
  }
  return `${month}-${day}`;
}

export function formatLibraryFileSize(size: number | null | undefined): string {
  if (typeof size !== 'number' || !Number.isFinite(size) || size <= 0) return '';
  if (size < 1024) return `${size} B`;
  if (size < 1024 * 1024) return `${Math.max(1, Math.round(size / 1024))} KB`;
  return `${(size / 1024 / 1024).toFixed(1)} MB`;
}

export function companyAreaLabel(area: string, t: TFunction): string {
  switch (area) {
    case 'general':
      return t('v3Library.company.areas.general', 'General');
    case 'policies':
      return t('v3Library.company.areas.policies', 'Policies');
    case 'team_notes':
      return t('v3Library.company.areas.team_notes', 'Team notes');
    case 'playbooks':
      return t('v3Library.company.areas.playbooks', 'Playbooks');
    case 'operations':
      return t('v3Library.company.areas.operations', 'Operations');
    default:
      return area.replaceAll('_', ' ');
  }
}

export type DocumentPromotionStatus =
  | 'in_review'
  | 'changes_requested'
  | 'published'
  | 'rejected'
  | 'publish_failed'
  | 'withdrawn'
  | 'retired'
  | 'retry_required';

export interface DocumentPromotionState {
  state: DocumentPromotionStatus;
  area: string;
  intakeKey?: string;
}

export function mapIntakePromotionStatus(
  intake: Pick<CompanyKnowledgeIntake, 'status' | 'recovery' | 'reviewStatus'>,
): DocumentPromotionStatus | null {
  switch (intake.reviewStatus) {
    case 'draft':
    case 'submitted':
    case 'in_review':
    case 'approved':
    case 'publishing':
      return 'in_review';
    case 'changes_requested':
      return 'changes_requested';
    case 'published':
    case 'restored':
      return 'published';
    case 'rejected':
      return 'rejected';
    case 'publish_failed':
      return 'publish_failed';
    case 'withdrawn':
      return 'withdrawn';
    case 'retired':
    case 'superseded':
      return 'retired';
    default:
      break;
  }

  if (intake.status === 'retry_required' && intake.recovery === 'manual') {
    return 'retry_required';
  }
  if (
    intake.status === 'held'
    || intake.status === 'queued'
    || intake.status === 'processing'
    || intake.status === 'retry_scheduled'
    || intake.status === 'ready_for_review'
  ) {
    return 'in_review';
  }
  return null;
}

export function matchDocumentPromotion(
  doc: PersonalKnowledgeDocumentSummary,
  intakes: CompanyKnowledgeIntake[],
  recentSubmissions: Record<string, { title: string; area: string }>,
): DocumentPromotionState | null {
  const normalizedTitle = doc.title.trim().toLowerCase();

  // 1. Check live personal intakes first (intakes carry no document_id, so title/sourceLabel match is used)
  const matchingIntake = intakes.find(
    (intake) =>
      intake.kind === 'personal'
      && (intake.title.trim().toLowerCase() === normalizedTitle
        || intake.sourceLabel.trim().toLowerCase() === normalizedTitle),
  );
  if (matchingIntake) {
    const mapped = mapIntakePromotionStatus(matchingIntake);
    if (mapped) {
      return { state: mapped, area: matchingIntake.area, intakeKey: matchingIntake.intakeKey };
    }
  }

  // 2. Check optimistic submission state from this session while backend queue refreshes
  const recent = recentSubmissions[doc.document_id];
  if (recent) {
    return { state: 'in_review', area: recent.area };
  }

  return null;
}

export interface GroupedPersonalDocuments {
  saved: PersonalKnowledgeDocumentSummary[];
  chat: PersonalKnowledgeDocumentSummary[];
  uploads: PersonalKnowledgeDocumentSummary[];
  archived: PersonalKnowledgeDocumentSummary[];
}

export function groupPersonalDocuments(
  documents: PersonalKnowledgeDocumentSummary[],
): GroupedPersonalDocuments {
  const grouped: GroupedPersonalDocuments = {
    saved: [],
    chat: [],
    uploads: [],
    archived: [],
  };

  for (const doc of documents) {
    if (doc.status === 'archived') {
      grouped.archived.push(doc);
    } else if (doc.source_kind === 'chat_attachment') {
      grouped.chat.push(doc);
    } else if (doc.source_kind === 'upload') {
      grouped.uploads.push(doc);
    } else {
      grouped.saved.push(doc);
    }
  }

  return grouped;
}

const AREA_ORDER = ['general', 'team_notes', 'policies', 'playbooks', 'operations'];

export function groupCompanyDocumentsByArea<T extends { area: string }>(
  documents: T[],
): Array<{ area: string; items: T[] }> {
  const buckets = new Map<string, T[]>();
  for (const doc of documents) {
    const key = doc.area || 'general';
    const existing = buckets.get(key);
    if (existing) existing.push(doc);
    else buckets.set(key, [doc]);
  }

  return Array.from(buckets.entries())
    .sort(([a], [b]) => {
      const ia = AREA_ORDER.indexOf(a);
      const ib = AREA_ORDER.indexOf(b);
      if (ia !== -1 && ib !== -1) return ia - ib;
      if (ia !== -1) return -1;
      if (ib !== -1) return 1;
      return a.localeCompare(b);
    })
    .map(([area, items]) => ({ area, items }));
}
