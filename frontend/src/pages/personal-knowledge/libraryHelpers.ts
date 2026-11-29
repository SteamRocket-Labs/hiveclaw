import type { TFunction } from 'i18next';
import type {
  CompanyKnowledgeIntake,
  CompanyLibraryDocument,
} from '../../api/domains/companyKnowledge';
import type { PersonalKnowledgeDocumentSummary } from '../../api/domains/knowledge';

export type LibraryTab = 'results' | 'mine' | 'pending' | 'company';

export function parseLibraryTab(raw: string | null | undefined): LibraryTab {
  if (raw === 'mine' || raw === 'pending' || raw === 'company' || raw === 'results') {
    return raw;
  }
  return 'results';
}

export function formatLibraryDate(value: string | null | undefined): string {
  if (!value) return '';
  const date = new Date(value);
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
      return t('v3Library.company.areas.general', 'Company-wide');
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

export function extractCitationCount(metadata: Record<string, unknown> | undefined | null): number | null {
  if (!metadata || typeof metadata !== 'object') return null;
  for (const key of ['citation_count', 'usage_count', 'reference_count']) {
    const raw = metadata[key];
    const num = typeof raw === 'number' ? raw : typeof raw === 'string' ? Number(raw) : NaN;
    if (Number.isFinite(num) && num > 0) return Math.floor(num);
  }
  return null;
}

export interface DocumentPromotionState {
  state: 'published' | 'in_review' | 'retry_required';
  area: string;
  intakeKey?: string;
}

export function matchDocumentPromotion(
  doc: PersonalKnowledgeDocumentSummary,
  intakes: CompanyKnowledgeIntake[],
  companyDocs: CompanyLibraryDocument[],
  recentSubmissions: Record<string, { title: string; area: string }>,
): DocumentPromotionState | null {
  const normalizedTitle = doc.title.trim().toLowerCase();

  // 1. Check live personal intakes first (most specific to this member's submissions)
  const matchingIntake = intakes.find(
    (intake) =>
      intake.kind === 'personal'
      && (intake.title.trim().toLowerCase() === normalizedTitle
        || intake.sourceLabel.trim().toLowerCase() === normalizedTitle),
  );
  if (matchingIntake) {
    if (matchingIntake.reviewStatus === 'published') {
      return { state: 'published', area: matchingIntake.area, intakeKey: matchingIntake.intakeKey };
    }
    if (matchingIntake.status === 'retry_required' && matchingIntake.recovery === 'manual') {
      return { state: 'retry_required', area: matchingIntake.area, intakeKey: matchingIntake.intakeKey };
    }
    if (matchingIntake.reviewStatus !== 'rejected') {
      return { state: 'in_review', area: matchingIntake.area, intakeKey: matchingIntake.intakeKey };
    }
  }

  // 2. Check optimistic submission state from this session while backend queue refreshes
  const recent = recentSubmissions[doc.document_id];
  if (recent) {
    return { state: 'in_review', area: recent.area };
  }

  // 3. Check if an identical title is published in company library
  const publishedMatch = companyDocs.find((item) => item.title.trim().toLowerCase() === normalizedTitle);
  if (publishedMatch) {
    return { state: 'published', area: publishedMatch.area };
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
