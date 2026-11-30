import React from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';

import { agentApi } from '../../api/domains/agents';
import { useAuthStore } from '../../stores';
import ApprovalRequestSummary from '../../components/ApprovalRequestSummary';
import ApprovalReviewerControls, { type ApprovalReviewerState } from '../../components/ApprovalReviewerControls';
import {
  approvalContinuationPresentation,
  approvalExecutionPresentation,
  type ApprovalExecutionLike,
} from '../../utils/approvalExecution';
import type { ApprovalRequestLike } from '../../utils/approvalRequestPresentation';
import './AgentApprovalsSection.css';

type AgentApprovalsSectionProps = {
  agentId: string;
};

type AgentApproval = ApprovalExecutionLike & ApprovalRequestLike & ApprovalReviewerState & {
  id: string;
  status: string;
  created_at?: string | null;
  resolved_at?: string | null;
  expires_at?: string | null;
  // Whether this caller may decide the row (list_agent_approvals: can_resolve_approval, the check resolve answers with).
  can_decide?: boolean;
};

export default function AgentApprovalsSection({ agentId }: AgentApprovalsSectionProps) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  // The list says which rows this caller can decide, so its cache entry is theirs (the key names the user, as RulesSection's does).
  const userId = useAuthStore((state) => state.user?.id);
  const { data: approvals = [], refetch: refetchApprovals } = useQuery({
    queryKey: ['agent-approvals', userId, agentId],
    queryFn: () => agentApi.getApprovals(agentId),
    enabled: !!agentId,
    refetchInterval: 15000,
  });

  const resolveMutation = useMutation({
    mutationFn: async ({ approvalId, action }: { approvalId: string; action: string }) => {
      return agentApi.resolveApproval(agentId, approvalId, { action });
    },
    onSuccess: () => {
      refetchApprovals();
      queryClient.invalidateQueries({ queryKey: ['notifications-unread'] });
    },
  });

  const approvalRecords = approvals as AgentApproval[];
  // v3 w4: only a pending row that is not flagged `expired` and that this person can decide (`can_decide`; a delegated manager can
  // read the list but not decide) is offered 批准 / 拒绝 and counted. An expired one is history, labelled as such; one only someone
  // else can decide stays listed, reading as waiting for them.
  const decidable = (approval: AgentApproval) => approval.status === 'pending' && !approval.expired && approval.can_decide !== false;
  const pending = approvalRecords.filter(decidable);
  const resolved = approvalRecords.filter((approval) => !decidable(approval));

  const renderStatus = (approval: AgentApproval) => {
    const presentation = approvalExecutionPresentation(approval);
    const forSomeoneElse = approval.status === 'pending' && !approval.expired && approval.can_decide === false;
    return {
      ...presentation,
      text: forSomeoneElse ? t('agent.approvals.waitingForOthers', 'Waiting for someone else to decide') : t(`approvalExecution.${presentation.key}`, presentation.label),
    };
  };
  // A history row says when it was decided; an expired one, when it ran out; any other, when it was asked.
  const historyTime = (approval: AgentApproval) => {
    const when = approval.resolved_at || (approval.expired ? approval.expires_at : null) || approval.created_at;
    return when ? new Date(when).toLocaleString() : '';
  };

  return (
    <div className="agent-approvals">
      {pending.length > 0 && (
        <>
          <h4 className="agent-approvals-heading is-alert">
            {t('agent.approvals.pendingCount', { count: pending.length })}
          </h4>
          {pending.map((approval) => {
            const presentation = renderStatus(approval);
            return <div key={approval.id} className="card agent-approvals-item">
              <div className="agent-approvals-row agent-approvals-row-head">
                <span className={`agent-approvals-status ${presentation.agentClassName}`}>{presentation.text}</span>
                <ApprovalRequestSummary approval={approval} />
                <span className="agent-approvals-spacer" />
                <span className="agent-approvals-time">
                  {approval.created_at ? new Date(approval.created_at).toLocaleString() : ''}
                </span>
              </div>
              <ApprovalRequestSummary approval={approval} showDetails showTitle={false} />
              <ApprovalReviewerControls approval={approval} onChanged={() => { void refetchApprovals(); }} />
              <div className="agent-approvals-actions">
                <button
                  className="btn btn-primary"
                  onClick={() => resolveMutation.mutate({ approvalId: approval.id, action: 'approve' })}
                  disabled={resolveMutation.isPending}
                >
                  {t('agent.approvals.approve')}
                </button>
                <button
                  className="btn btn-danger"
                  onClick={() => resolveMutation.mutate({ approvalId: approval.id, action: 'reject' })}
                  disabled={resolveMutation.isPending}
                >
                  {t('agent.approvals.reject')}
                </button>
              </div>
            </div>;
          })}
          <div className="agent-approvals-divider" />
        </>
      )}

      <h4 className="agent-approvals-heading">
        {t('agent.approvals.history')}
      </h4>
      {resolved.length === 0 && pending.length === 0 && (
        <div className="agent-approvals-empty">
          {t('agent.approvals.noRecords')}
        </div>
      )}
      {resolved.map((approval) => {
        const presentation = renderStatus(approval);
        const continuation = approvalContinuationPresentation(approval);
        return <div key={approval.id} className="card card-pad-sm agent-approvals-item-resolved">
          <div className="agent-approvals-row">
            <span className={`agent-approvals-status ${presentation.agentClassName}`}>{presentation.text}</span>
            <ApprovalRequestSummary approval={approval} />
            <span className="agent-approvals-spacer" />
            <span className="agent-approvals-time-sm">
              {historyTime(approval)}
            </span>
          </div>
          {continuation && (
            <div className={`agent-approvals-continuation is-${continuation.tone}`}>
              {t(`approvalContinuation.${continuation.reasonKey || continuation.status}`, continuation.label)}
            </div>
          )}
        </div>;
      })}
    </div>
  );
}
