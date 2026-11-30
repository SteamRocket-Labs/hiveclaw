import React from 'react';
import type { SessionPermissionRequest } from './chatRuntime';
import { approvalDecisionWords } from '../session-workbench/approvalActionPresentation';

import './v3Cards.css';

export function permissionOnceOnlyMessageKey(request: SessionPermissionRequest): string {
  return request.risk_class === 'destructive_delete'
    ? 'agent.chat.permission.deleteOnceOnly' : 'agent.chat.permission.onceOnly';
}

export default function SessionPermissionActions({
  permissionRequest,
  onResolveSessionPermission,
  readOnly = false,
  showArgumentDetails = true,
  keepApplying = true,
  decisionAccepted = false,
  rejectionSequence,
  t,
}: {
  permissionRequest: SessionPermissionRequest;
  onResolveSessionPermission?: (request: SessionPermissionRequest, action: 'allow_once' | 'allow_session' | 'deny') => void | Promise<unknown>;
  readOnly?: boolean;
  /** False on the approval card, whose own 详情 disclosure is the single
   * details affordance there (B2 r2); standalone permission rows keep the
   * requester's "inspect the exact proposal" disclosure. */
  showArgumentDetails?: boolean;
  keepApplying?: boolean;
  decisionAccepted?: boolean;
  rejectionSequence?: number;
  t: (key: string, fallback: string) => string;
}) {
  const [pending, setPending] = React.useState(false);
  const [error, setError] = React.useState('');
  const applying = keepApplying && (pending || decisionAccepted);
  React.useEffect(() => {
    if (pending && !keepApplying) setPending(false);
  }, [pending, keepApplying]);
  // An old rejection must not cancel a new attempt on the same card.
  React.useEffect(() => { setPending(false); }, [rejectionSequence]);
  const resolve = async (action: 'allow_once' | 'allow_session' | 'deny') => {
    if (applying || readOnly || !onResolveSessionPermission) return;
    setPending(true);
    setError('');
    try {
      await onResolveSessionPermission(permissionRequest, action);
      // Keep applying until the run's events replace this request card.
    } catch (err) {
      setError(err instanceof Error ? err.message : t('agent.chat.permission.resolveFailed', 'Failed to resolve permission request'));
      setPending(false);
    }
  };
  if (readOnly) return <p role="status">{t('agent.chat.permission.waitingForRequester', 'Waiting for the original requester to decide.')}</p>;
  const words = approvalDecisionWords(permissionRequest, t);
  // A delete tool is once only even when an older request does not say so: the second choice would read the same as the first.
  const allowSession =
    permissionRequest.allow_session_allowed !== false
    && permissionRequest.risk_class !== 'destructive_delete'
    && permissionRequest.confirmation_kind !== 'destructive_once'
    && !words.onceOnly
    && Boolean(words.allowSession);
  return (
    <>
      {showArgumentDetails && permissionRequest.arguments && (
        <details style={{ marginTop: '10px', fontSize: '12px' }}>
          <summary>{t('agent.chat.permission.actionDetails', 'Action details')}</summary>
          <pre
            aria-label={t('agent.chat.permission.actionDetails', 'Action details')}
            style={{ maxHeight: '320px', overflow: 'auto', whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}
          >{JSON.stringify(permissionRequest.arguments, null, 2)}</pre>
        </details>
      )}
      <div className="v3c-ask-actions">
        <button
          type="button"
          className="btn btn-primary"
          disabled={applying || !onResolveSessionPermission}
          onClick={() => void resolve('allow_once')}
        >
          {words.allow}
        </button>
        {allowSession && (
          <button
            type="button"
            className="btn btn-secondary"
            disabled={applying || !onResolveSessionPermission}
            onClick={() => void resolve('allow_session')}
          >
            {words.allowSession || words.allow}
          </button>
        )}
        <button
          type="button"
          className="btn btn-secondary"
          disabled={applying || !onResolveSessionPermission}
          onClick={() => void resolve('deny')}
        >
          {words.deny}
        </button>
      </div>
      {applying && <p role="status">{t('agent.chat.permission.applying', 'Applying decision…')}</p>}
      {error && <p role="alert">{error}</p>}
      {!allowSession && (
        <div className="v3c-ask-why">
          {permissionOnceOnlyMessageKey(permissionRequest) === 'agent.chat.permission.deleteOnceOnly'
            ? t('agent.chat.permission.deleteOnceOnly', 'Delete actions can only be allowed once.')
            : t('agent.chat.permission.onceOnly', 'This action can only be allowed once.')}
        </div>
      )}
      <p className="v3c-ask-why">{t('v3Cards.approval.why', 'Why we ask: your permission settings need your yes before this step.')}</p>
    </>
  );
}
