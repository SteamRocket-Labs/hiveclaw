import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';

import type { PersonalKnowledgeProposalSummary } from '../../api/domains/knowledge';
import PersonalKnowledgeQueryState from '../../components/PersonalKnowledgeQueryState';
import Avatar from '../../components/ui/Avatar';
import type { Agent } from '../../types';
import { assistantNameForDisplay } from '../assistant/assistantScope';
import { formatLibraryDate, isAssistantColleague } from './libraryHelpers';

export default function LibraryPendingTab({
  agents,
  proposals,
  isLoading,
  error,
  busyProposalId,
  proposalErrors,
  errorLabel,
  filterQuery,
  onDecision,
  onRetry,
}: {
  agents: Agent[];
  proposals: PersonalKnowledgeProposalSummary[];
  isLoading: boolean;
  error: unknown;
  busyProposalId: string | null;
  proposalErrors?: Record<string, string>;
  errorLabel?: (code: string | null) => string;
  filterQuery: string;
  onDecision: (proposalId: string, decision: 'approve' | 'reject') => void;
  onRetry: () => void;
}) {
  const { t } = useTranslation();
  const [expandedIds, setExpandedIds] = useState<Record<string, boolean>>({});

  const agentLookup = useMemo(() => {
    const map = new Map<string, { name: string; isAssistant: boolean }>();
    agents.forEach((agent, index) => {
      const displayName = assistantNameForDisplay(agent.name, t('assistant.title', 'My Assistant'));
      map.set(agent.id, { name: displayName, isAssistant: isAssistantColleague(agent, index) });
    });
    return map;
  }, [agents, t]);

  const query = filterQuery.trim().toLowerCase();
  const matchingProposals = proposals.filter((proposal) => {
    if (!query) return true;
    return (
      proposal.title.toLowerCase().includes(query)
      || proposal.purpose.toLowerCase().includes(query)
      || proposal.content.toLowerCase().includes(query)
    );
  });

  const pendingProposals = matchingProposals.filter((proposal) => proposal.status === 'pending');
  const handledProposals = matchingProposals.filter((proposal) => proposal.status !== 'pending');

  const toggleExpand = (proposalId: string) => {
    setExpandedIds((prev) => ({ ...prev, [proposalId]: !prev[proposalId] }));
  };

  return (
    <div className="v3-lib-col">
      <div className="v3-lib-pg-title">
        <h2>{t('v3Library.pending.title', 'Waiting for you')}</h2>
        <p>
          {t('v3Library.pending.intro', 'Items a colleague wants to save for you. Nothing is saved until you confirm; once saved, all your colleagues can reference it privately.',
          )}
        </p>
      </div>

      {error ? (
        <PersonalKnowledgeQueryState error={error} onRetry={onRetry} />
      ) : isLoading ? (
        <div className="v3-lib-list">
          <div className="v3-lib-empty-row">{t('common.loading', 'Loading...')}</div>
        </div>
      ) : pendingProposals.length === 0 ? (
        <div className="v3-lib-list">
          <div className="v3-lib-empty-row">
            {t('v3Library.pending.empty', 'Nothing waiting for you. Proposals from colleagues in chat will show up here.',
            )}
          </div>
        </div>
      ) : (
        <div className="v3-lib-list">
          {pendingProposals.map((proposal) => {
            const colleague = agentLookup.get(proposal.proposed_by_agent_id);
            const colleagueName =
              colleague?.name || t('v3Library.pending.colleagueFallback', 'Colleague');
            const expanded = Boolean(expandedIds[proposal.proposal_id]);
            const dateLabel = formatLibraryDate(proposal.created_at);
            const subParts = [colleagueName, proposal.purpose || null, dateLabel || null].filter(
              Boolean,
            );
            const isBusy = busyProposalId === proposal.proposal_id;
            const proposalError = proposalErrors?.[proposal.proposal_id] ?? null;

            return (
              <div
                key={proposal.proposal_id}
                className={`v3-lib-row is-top${proposalError ? ' has-row-error' : ''}`}
                aria-busy={isBusy || undefined}
              >
                <Avatar
                  id={proposal.proposed_by_agent_id}
                  name={colleagueName}
                  tone={colleague?.isAssistant ? 'ink' : undefined}
                  size="md"
                  className="v3-lib-row-av"
                />
                <div className="v3-lib-row-main">
                  <b>
                    {t('v3Library.pending.wantToSave', 'Save: {{title}}', {
                      title: proposal.title,
                    })}
                  </b>
                  <span className="v3-lib-row-sub">{subParts.join(' · ')}</span>
                  <div className="v3-lib-pending-toggle-wrap">
                    <button
                      type="button"
                      className="v3-lib-text-link"
                      onClick={() => toggleExpand(proposal.proposal_id)}
                    >
                      {expanded
                        ? t('v3Library.pending.hideContent', 'Hide content')
                        : t('v3Library.pending.viewContent', 'View content')}
                    </button>
                  </div>
                  {expanded && (
                    <pre className="v3-lib-proposal-preview">
                      {proposal.diff_unified || proposal.content}
                    </pre>
                  )}
                  {proposalError && (
                    <div className="v3-lib-row-error" role="alert">
                      {errorLabel ? errorLabel(proposalError) : proposalError}
                    </div>
                  )}
                </div>
                <div className="v3-lib-row-end">
                  <button
                    type="button"
                    className="btn btn-ghost btn-sm"
                    disabled={isBusy}
                    onClick={() => onDecision(proposal.proposal_id, 'reject')}
                  >
                    {t('v3Library.pending.dismiss', 'Dismiss')}
                  </button>
                  <button
                    type="button"
                    className="btn btn-primary btn-sm"
                    disabled={isBusy}
                    onClick={() => onDecision(proposal.proposal_id, 'approve')}
                  >
                    {t('v3Library.pending.accept', 'Save')}
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {handledProposals.length > 0 && (
        <section className="v3-lib-sec">
          <div className="v3-lib-sec-head">
            <h3>{t('v3Library.pending.handledTitle', 'Handled')}</h3>
          </div>
          <div className="v3-lib-list">
            {handledProposals.map((proposal) => {
              const colleague = agentLookup.get(proposal.proposed_by_agent_id);
              const colleagueName =
                colleague?.name || t('v3Library.pending.colleagueFallback', 'Colleague');
              const statusText =
                proposal.status === 'rejected'
                  ? t('personalKnowledge.proposalStatus.rejected', 'Rejected')
                  : t('personalKnowledge.proposalStatus.committed', 'Saved to your library');
              return (
                <div key={proposal.proposal_id} className="v3-lib-row is-muted">
                  <Avatar
                    id={proposal.proposed_by_agent_id}
                    name={colleagueName}
                    tone={colleague?.isAssistant ? 'ink' : undefined}
                    size="md"
                    className="v3-lib-row-av"
                  />
                  <div className="v3-lib-row-main">
                    <b>{proposal.title}</b>
                    <span className="v3-lib-row-sub">
                      {colleagueName} · {statusText}
                    </span>
                  </div>
                </div>
              );
            })}
          </div>
        </section>
      )}
    </div>
  );
}
