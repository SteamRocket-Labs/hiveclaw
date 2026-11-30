import { useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { IconHandStop } from '@tabler/icons-react';
import { chatApi, type SessionApproval } from '../../api/domains/chat';
import { useAuthStore } from '../../stores';
import ApprovalRequestSummary from '../../components/ApprovalRequestSummary';
import { approvalContinuationPresentation, approvalExecutionPresentation } from '../../utils/approvalExecution';
import { formatClock, ReceiptFold } from './ReceiptFold';
import './v3Cards.css';

// The approval projection also carries who decided and when (backend session_approval_projection).
type DecidedApproval = SessionApproval & { resolved_at?: string | null; resolved_by?: string | null };

export default function InlineApprovalCard({ agentId, sessionId, approvalId, authorityKey }: {
  agentId: string; sessionId: string; approvalId: string; authorityKey?: string;
}) {
  const { t, i18n } = useTranslation();
  const viewerId = useAuthStore((state) => state.user?.id);
  const client = useQueryClient();
  const [actionError, setActionError] = useState<string | null>(null);
  const key = ['session-approval', agentId, sessionId, approvalId, authorityKey || 'session'] as const;
  const query = useQuery({
    queryKey: key,
    queryFn: () => chatApi.getApproval(agentId, sessionId, approvalId),
    retry: false,
    refetchInterval: (current) => {
      const data = current.state.data;
      if (!data) return false;
      return data.status === 'pending' || ['queued', 'executing'].includes(data.execution_status || '')
        || ['queued', 'continuing', 'retrying'].includes(data.execution_receipt?.continuation_status || '') ? 3_000 : false;
    },
  });
  const resolve = useMutation({
    mutationFn: (action: 'approve' | 'reject') => chatApi.resolveApproval(agentId, sessionId, approvalId, action),
    onSuccess: (data) => client.setQueryData(key, data),
    onError: async (error) => {
      setActionError(error.message);
      // Re-read the durable decision after a lost response before offering another action.
      await query.refetch();
    },
  });
  const executionStatus = query.data?.execution_status;
  useEffect(() => {
    if (executionStatus && ['succeeded', 'failed', 'needs_reapproval', 'needs_reconciliation'].includes(executionStatus)) {
      void client.invalidateQueries({ queryKey: ['hr-creation-draft', agentId] });
      void client.invalidateQueries({ queryKey: ['hr-recoverable-drafts'] });
    }
  }, [client, agentId, executionStatus]);

  if (!query.data) return <div role="status">
    {query.isError ? t('agent.chat.approval.loadFailed', 'Approval status could not load.') : t('common.loading', 'Loading…')}
    {query.isError && <button type="button" className="btn btn-secondary" onClick={() => void query.refetch()}>
      {t('common.retry', 'Retry')}
    </button>}
  </div>;

  const data = query.data;
  const execution = approvalExecutionPresentation(data);
  const continuation = approvalContinuationPresentation(data);
  // A failed poll must not fold a waiting card into a receipt: the card stays, its buttons wait (below) and the
  // retry note shows until the next poll succeeds.
  const canDecide = data.can_resolve && data.status === 'pending';
  // The requester is not the approver: one plain line, no approval machinery
  // (P3). Only the responsible approver sees the decision card.
  if (data.status === 'pending' && !data.can_resolve) {
    return <p role="status">{t('agent.chat.approval.waiting', 'Waiting for the responsible approver.')}</p>;
  }
  const rejected = String(data.status).toLowerCase() === 'rejected';
  const failureTone = ['failed', 'needs_reconciliation', 'needs_reapproval'].includes(data.execution_status || '');
  const inFlight = data.status === 'pending' || ['queued', 'executing'].includes(data.execution_status || '');
  const decided = data as DecidedApproval;
  const clock = formatClock(decided.resolved_at, i18n?.language || 'en');
  // "You" is written only when the decider is known to be the viewer; an unknown decider reads without a name.
  const byYou = Boolean(decided.resolved_by && viewerId && decided.resolved_by === viewerId);
  // v3 w3 (r3): when the label already states the decision (Approved / Rejected), the time part is only the clock;
  // when the label states execution status (e.g. Succeeded / Executing), keep who approved/declined in the time part.
  const labelStatesDecision = execution.key === 'approved' || execution.key === 'rejected';
  const when = clock ? (labelStatesDecision ? clock : rejected
    ? t(byYou ? 'v3Cards.approval.youDeclinedAt' : 'v3Cards.approval.declinedAt', byYou ? 'You declined at {{time}}' : 'Declined at {{time}}', { time: clock })
    : t(byYou ? 'v3Cards.approval.youApprovedAt' : 'v3Cards.approval.approvedAt', byYou ? 'You approved at {{time}}' : 'Approved at {{time}}', { time: clock })) : '';
  const details = <>
    <strong>{t('agent.chat.approval.title', 'Company approval')}</strong>
    <ApprovalRequestSummary approval={data} showDetails />
    {continuation && <div>{t(`approvalContinuation.${continuation.reasonKey || continuation.status}`, continuation.label)}</div>}
  </>;
  const problems = <>
    {actionError && <div role="alert">{actionError}</div>}
    {query.isError && <div role="alert">
      {t('agent.chat.approval.loadFailed', 'Approval status could not load.')}
      <button type="button" className="btn btn-secondary" onClick={() => void query.refetch()}>{t('common.retry', 'Retry')}</button>
    </div>}
  </>;
  // v3: a decision becomes one past-tense receipt line that opens to the exact request; a failed or stuck
  // execution stays open because it needs a look.
  if (!canDecide) {
    return <div className="v3c-receipt-wrap">
      <ReceiptFold tone={rejected ? 'no' : failureTone || inFlight ? 'wait' : 'ok'} time={when} open={failureTone}
        label={t(`approvalExecution.${execution.key}`, execution.label)}>
        {details}
      </ReceiptFold>
      {problems}
    </div>;
  }
  return <div className="v3c-ask">
    <div className="v3c-ask-head"><IconHandStop size={15} aria-hidden="true" /><strong>{t('agent.chat.approval.title', 'Company approval')}</strong></div>
    <ApprovalRequestSummary approval={data} showDetails />
    <div role="status">{t(`approvalExecution.${execution.key}`, execution.label)}</div>
    {continuation && <div>{t(`approvalContinuation.${continuation.reasonKey || continuation.status}`, continuation.label)}</div>}
    {problems}
    <div className="v3c-ask-actions">
      {(['approve', 'reject'] as const).map((action) => <button key={action} type="button"
        className={`btn ${action === 'approve' ? 'btn-primary' : 'btn-secondary'}`}
        disabled={resolve.isPending || query.isFetching || query.isError}
        onClick={() => { setActionError(null); resolve.mutate(action); }}>
        {action === 'approve' ? t('agent.approvals.approve', 'Approve') : t('agent.approvals.reject', 'Reject')}
      </button>)}
    </div>
    <p className="v3c-ask-why">{t('v3Cards.approval.whyCompany', 'Why we ask: this step needs the responsible approver before it runs.')}</p>
  </div>;
}
