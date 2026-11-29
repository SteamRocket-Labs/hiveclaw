import { useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { IconBook2, IconRefresh, IconX } from '@tabler/icons-react';

import {
  companyKnowledgeApi,
  type CompanyKnowledgeIntake,
  type CompanyLibraryDocument,
  type CompanyLibrarySearchHit,
} from '../../api/domains/companyKnowledge';
import type { PersonalKnowledgeDocumentSummary } from '../../api/domains/knowledge';
import MarkdownRenderer from '../../components/MarkdownRenderer';
import { libraryResultKey } from '../CompanyKnowledgeLibrary';
import {
  companyAreaLabel,
  extractCitationCount,
  formatLibraryDate,
  groupCompanyDocumentsByArea,
} from './libraryHelpers';

type CompanyItem = CompanyLibraryDocument | CompanyLibrarySearchHit;

function isSearchHit(item: CompanyItem): item is CompanyLibrarySearchHit {
  return typeof (item as CompanyLibrarySearchHit).segmentKey === 'string'
    && (item as CompanyLibrarySearchHit).segmentKey.length > 0;
}

export default function LibraryCompanyTab({
  documents,
  isLoading,
  error,
  onRetry,
  intakes,
  personalDocuments,
}: {
  documents: CompanyItem[];
  isLoading: boolean;
  error: unknown;
  onRetry: () => void;
  intakes: CompanyKnowledgeIntake[];
  personalDocuments: PersonalKnowledgeDocumentSummary[];
}) {
  const { t } = useTranslation();
  const [selected, setSelected] = useState<CompanyItem | null>(null);

  const submittedTitles = useMemo(() => {
    const set = new Set<string>();
    for (const intake of intakes) {
      if (intake.kind === 'personal' && intake.reviewStatus === 'published') {
        set.add(intake.title.trim().toLowerCase());
      }
    }
    return set;
  }, [intakes]);

  // Cross-reference real citation metadata when a published company document
  // came from the user's personal knowledge metadata (never fabricated).
  const citationCountByTitle = useMemo(() => {
    const map = new Map<string, number>();
    for (const doc of personalDocuments) {
      const count = extractCitationCount(doc.metadata);
      if (count !== null) {
        map.set(doc.title.trim().toLowerCase(), count);
      }
    }
    return map;
  }, [personalDocuments]);

  const readQuery = useQuery({
    queryKey: ['v3-library-company-read', selected?.publicationKey, selected?.documentKey],
    queryFn: () =>
      companyKnowledgeApi.readLibrary(
        selected?.documentKey ?? '',
        selected?.publicationKey ?? '',
      ),
    enabled: Boolean(selected),
  });

  const groups = useMemo(() => groupCompanyDocumentsByArea(documents), [documents]);

  return (
    <div className="v3-lib-col">
      <div className="v3-lib-pg-title">
        <h2>{t('v3Library.company.title', 'Company knowledge')}</h2>
        <p>
          {t('v3Library.company.intro', 'Reviewed and published company knowledge. Colleagues cite it automatically within its published scope.',
          )}
        </p>
      </div>

      {error ? (
        <section className="v3-lib-state-card" role="alert">
          <h3>{t('companyKnowledge.unavailableTitle', 'Company Knowledge is temporarily unavailable')}</h3>
          <p>
            {t('companyKnowledge.unavailableDescription', 'No empty-library conclusion was made. Retry to restore the authorized result.',
            )}
          </p>
          <button type="button" className="btn btn-sm" onClick={onRetry}>
            <IconRefresh size={14} stroke={1.75} />
            {t('common.retry', 'Try Again')}
          </button>
        </section>
      ) : isLoading ? (
        <div className="v3-lib-list">
          <div className="v3-lib-empty-row">
            {t('companyKnowledge.loading', 'Loading authorized Company Knowledge...')}
          </div>
        </div>
      ) : documents.length === 0 ? (
        <section className="v3-lib-state-card">
          <h3>
            {t('companyKnowledge.safeEmptyTitle', 'No Company Knowledge is available to your account')}
          </h3>
          <p>
            {t('companyKnowledge.safeEmptyDescription', 'Your access may be limited, or no current publication matched this search.',
            )}
          </p>
        </section>
      ) : (
        groups.map(({ area, items }) => {
          const areaTitle = companyAreaLabel(area, t);
          const areaIntro =
            area === 'team_notes'
              ? t('v3Library.company.areaIntro.team_notes', 'Available to team members and their colleagues.')
              : null;

          return (
            <section key={area} className="v3-lib-sec">
              <div className="v3-lib-sec-head">
                <h3>{areaTitle}</h3>
                {areaIntro && <p>{areaIntro}</p>}
              </div>
              <div className="v3-lib-list">
                {items.map((doc) => {
                  const normalized = doc.title.trim().toLowerCase();
                  const submittedByYou = submittedTitles.has(normalized);
                  const citedCount = citationCountByTitle.get(normalized) ?? null;
                  const versionText = t('v3Library.company.version', 'Version {{version}}', {
                    version: doc.version,
                  });
                  const sourceText = submittedByYou
                    ? t('v3Library.company.submittedByYou', 'Submitted by you')
                    : t('v3Library.company.publishedScope', 'Published under {{area}}', { area: areaTitle });
                  const dateLabel = formatLibraryDate(doc.validFrom);
                  const hit = isSearchHit(doc) ? doc : null;

                  return (
                    <button
                      key={libraryResultKey(doc)}
                      type="button"
                      className="v3-lib-row v3-lib-row-btn"
                      onClick={() => setSelected(doc)}
                    >
                      <span className="v3-lib-row-ic" aria-hidden="true">
                        <IconBook2 size={16} stroke={1.75} />
                      </span>
                      <span className="v3-lib-row-main">
                        <b>{doc.title}</b>
                        <span className="v3-lib-row-sub">
                          {versionText} · {sourceText}
                        </span>
                        {hit?.snippet && (
                          <span className="v3-lib-row-snippet">{hit.snippet}</span>
                        )}
                        {dateLabel && <span className="v3-lib-meta">{dateLabel}</span>}
                      </span>
                      {citedCount !== null && (
                        <span className="v3-lib-row-end">
                          <span className="v3-lib-meta">
                            {t('v3Library.company.citedCount', 'Cited {{count}} times', {
                              count: citedCount,
                            })}
                          </span>
                        </span>
                      )}
                    </button>
                  );
                })}
              </div>
            </section>
          );
        })
      )}

      <p className="v3-lib-meta">
        {t('v3Library.company.footnote', 'Want to share one of your files? Open My files and choose "Submit to company knowledge".',
        )}
      </p>

      {selected && (
        <div
          className="v3-lib-drawer-overlay"
          role="presentation"
          onClick={() => setSelected(null)}
        >
          <aside
            className="v3-lib-drawer"
            role="dialog"
            aria-modal="true"
            aria-label={selected.title}
            onClick={(event) => event.stopPropagation()}
          >
            <div className="v3-lib-drawer-head">
              <IconBook2 size={16} stroke={1.75} className="v3-lib-muted-ic" aria-hidden="true" />
              <b>{selected.title}</b>
              <span className="v3-lib-pill line">
                {t('v3Library.company.version', 'Version {{version}}', {
                  version: selected.version,
                })}
              </span>
              <button
                type="button"
                className="ui-icon-btn"
                aria-label={t('v3Library.close', 'Close')}
                onClick={() => setSelected(null)}
              >
                <IconX size={16} stroke={1.75} />
              </button>
            </div>

            <div className="v3-lib-drawer-body">
              <div className="v3-lib-cite-row">
                <span className="v3-lib-cite">
                  <IconBook2 size={13} stroke={1.75} aria-hidden="true" />
                  {t('v3Library.company.citedBadge', 'Company knowledge · {{title}} v{{version}}', {
                    title: selected.title,
                    version: selected.version,
                  })}
                </span>
                {citationCountByTitle.get(selected.title.trim().toLowerCase()) !== undefined && (
                  <span className="v3-lib-meta">
                    {t('v3Library.company.citedCount', 'Cited {{count}} times', {
                      count: citationCountByTitle.get(selected.title.trim().toLowerCase()),
                    })}
                  </span>
                )}
              </div>

              {readQuery.isLoading ? (
                <p className="v3-lib-empty-text">
                  {t('companyKnowledge.reading', 'Opening the authorized publication...')}
                </p>
              ) : readQuery.isError ? (
                <div className="v3-lib-state-card" role="alert">
                  <p>{t('companyKnowledge.unavailableTitle', 'Company Knowledge is temporarily unavailable')}</p>
                  <button
                    type="button"
                    className="btn btn-sm"
                    onClick={() => void readQuery.refetch()}
                  >
                    {t('common.retry', 'Try Again')}
                  </button>
                </div>
              ) : readQuery.data ? (
                <>
                  <MarkdownRenderer content={readQuery.data.content} />
                  {readQuery.data.truncated && (
                    <p className="v3-lib-meta">
                      {t('companyKnowledge.truncated', 'This view reached its reading limit. Refine the search to open the relevant section.',
                      )}
                    </p>
                  )}
                </>
              ) : null}
            </div>
          </aside>
        </div>
      )}
    </div>
  );
}
