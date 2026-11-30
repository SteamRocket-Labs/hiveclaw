import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';

import { enterpriseApi } from '../../api/domains/enterprise';
import ApprovalRequestSummary from '../../components/ApprovalRequestSummary';
import { Button } from '../../components/ui';
import { approvalContinuationPresentation, approvalExecutionPresentation } from '../../utils/approvalExecution';
import type { ApprovalRequestLike } from '../../utils/approvalRequestPresentation';
import { useAuthStore } from '../../stores';
import ApprovalReviewerControls from '../../components/ApprovalReviewerControls';
import { useSharedAssistantName } from '../assistant/assistantScope';

interface WorkspaceApprovalsSectionProps {
  selectedTenantId: string;
  businessTeamId?: string;
}

interface WorkspaceApproval extends ApprovalRequestLike {
  id: string;
  action_type: string;
  agent_id: string;
  agent_name?: string | null;
  created_at: string;
  status: 'pending' | 'approved' | 'rejected';
  expired?: boolean;
  expires_at?: string | null;
  tool_name?: string | null;
  execution_status?: string | null;
  execution_receipt?: { continuation_status?: string | null } | null;
  team_reviewers?: Array<{ user_id: string; name: string; grant_id: string | null }> | null;
}

export function pairedComputerShortName(name: string): string {
  const trimmed = name.trim();
  const stripped = trimmed.replace(/\.local$/i, '');
  return stripped || trimmed;
}

export default function WorkspaceApprovalsSection({
  selectedTenantId,
  businessTeamId,
}: WorkspaceApprovalsSectionProps) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const userId = useAuthStore((state) => state.user?.id);
  const assistantName = useSharedAssistantName(selectedTenantId || undefined);
  const queryKey = ['approvals', selectedTenantId, businessTeamId ?? null, userId];
  const list = useQuery({
    queryKey,
    queryFn: () => enterpriseApi.listApprovals(selectedTenantId || undefined, businessTeamId),
    refetchInterval: 5000,
  });
  const approvals = list.isError ? [] : list.data ?? [];

  const resolveApproval = useMutation({
    mutationFn: ({ id, action }: { id: string; action: 'approve' | 'reject' }) =>
      enterpriseApi.resolveApproval(id, { action }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey });
      queryClient.invalidateQueries({ queryKey: ['notifications-unread'] });
      queryClient.invalidateQueries({ queryKey: ['admin-pending-counts'] });
    },
  });


  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
      {(list.isError || resolveApproval.isError) && (
        <div role="alert">
          <p>{t('featureHub.businessTeams.retry', 'Could not save this change. Refresh and try again.')}</p>
          <Button variant="ghost" size="sm" onClick={() => { resolveApproval.reset(); void list.refetch(); }}>
            {t('featureHub.businessTeams.refresh', 'Refresh')}
          </Button>
        </div>
      )}
      {(approvals as WorkspaceApproval[]).map((approval) => {
        const presentation = approvalExecutionPresentation(approval);
        const continuation = approvalContinuationPresentation(approval);
        const label = t(`approvalExecution.${presentation.key}`, presentation.label);
        // An expired row stays listed as history; it gets no 确认 / 拒绝, so the buttons match the nav number.
        const waiting = approval.status === 'pending' && !approval.expired;
        const colleague = assistantName(approval.agent_name || '', approval.agent_id) || t('approvalRequest.unknownColleague', 'A colleague');
        // A tool row past its deadline is still decided (the backend keeps it waiting), but 确认 now makes the assistant ask
        // again instead of running it, so say so. The browser's clock decides only this hint and whether the reviewer control
        // shows; the server decides what 确认 / 拒绝 do.
        const askAgain = waiting && Boolean(approval.tool_name) && Boolean(approval.expires_at)
          && Date.parse(approval.expires_at as string) <= Date.now();
        return <div
          key={approval.id}
          className="card"
          style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}
        >
          <div>
            <ApprovalRequestSummary
              approval={approval}
              showDetails={waiting}
              foldDetails
            />
            <div style={{ fontSize: '12px', color: 'var(--text-tertiary)' }}>
              {approval.action_type === 'local_agent.execute' && approval.agent_name
                // For this action the row's employee is the paired computer, named without any .local host suffix.
                ? t('approvalRequest.onComputer', 'Paired computer "{{name}}"', { name: pairedComputerShortName(approval.agent_name) })
                : colleague} · {new Date(approval.created_at).toLocaleString()}
            </div>
            {askAgain ? (
              <div style={{ fontSize: '12px', color: 'var(--text-secondary)', marginTop: '4px' }}>
                {t('approvalRequest.askAgain', 'This request is past its time limit. Confirming now does not run it; {{name}} will ask you again.', { name: colleague })}
              </div>
            ) : null}
            {continuation ? (
              <div className={`badge badge-${continuation.tone}`} style={{ marginTop: '4px' }}>
                {t(`approvalContinuation.${continuation.reasonKey || continuation.status}`, continuation.label)}
              </div>
            ) : null}
            {/* grant_approval_reviewer refuses a row already past its deadline, so the control would only ever fail there. */}
            {waiting && !askAgain ? <ApprovalReviewerControls approval={approval} onChanged={() => { void list.refetch(); }} /> : null}
          </div>
          {waiting ? (
            <div style={{ display: 'flex', gap: '8px' }}>
              <Button
                variant="primary"
                size="sm"
                onClick={() => resolveApproval.mutate({ id: approval.id, action: 'approve' })}
                disabled={resolveApproval.isPending}
              >
                {t('common.confirm', 'Confirm')}
              </Button>
              <Button
                variant="secondary"
                size="sm"
                onClick={() => resolveApproval.mutate({ id: approval.id, action: 'reject' })}
                disabled={resolveApproval.isPending}
              >
                {t('common.reject', 'Reject')}
              </Button>
            </div>
          ) : (
            <span className={`badge badge-${presentation.tone}`}>
              {label}
            </span>
          )}
        </div>;
      })}
      {approvals.length === 0 && !list.isError && !list.isLoading ? (
        <div style={{ textAlign: 'center', padding: '40px', color: 'var(--text-tertiary)' }}>
          {t('common.noData', 'No data')}
        </div>
      ) : null}
    </div>
  );
}
