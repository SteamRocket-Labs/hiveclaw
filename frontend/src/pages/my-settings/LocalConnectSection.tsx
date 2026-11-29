import { useEffect, useMemo, useState } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { localBridgeApi, type LocalBridgeConnection } from '../../api/domains/localBridge';
import LocalAgentDeviceControls from '../../components/LocalAgentDeviceControls';
import Modal from '../../components/ui/Modal';
import {
  DEFAULT_HIVE_CONNECT_INSTALL_GUIDE,
  activationCodeFromSearch,
  buildSetupInstruction,
  connectionPresenceStatus,
} from '../LocalAgents';
import { SettingsIcon } from './settingsIcons';

const RUNTIME_LABELS: Record<string, string> = {
  claude_code: 'Claude Code',
  'claude-code': 'Claude Code',
  claude: 'Claude Code',
  codex: 'Codex',
  'hive-connect': 'Hive Connect',
  hive_connect: 'Hive Connect',
};

function formatLocalRuntimeLabel(runtimeKind?: string | null, clientKind?: string | null): string | null {
  const normalizedRuntime = (runtimeKind || '').trim().toLowerCase();
  if (normalizedRuntime) {
    if (normalizedRuntime === 'unknown') return null;
    return RUNTIME_LABELS[normalizedRuntime] ?? null;
  }
  const normalizedClient = (clientKind || '').trim().toLowerCase();
  if (!normalizedClient || normalizedClient === 'unknown') return null;
  return RUNTIME_LABELS[normalizedClient] ?? null;
}

function hasPendingReconciliation(item: LocalBridgeConnection): boolean {
  return item.status === 'revoked' && (
    !item.work_control
    || (item.work_control.request_counts?.needs_reconciliation ?? 0) > 0
  );
}

function formatExpiryDate(value?: string | null): string | null {
  if (!value) return null;
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) return null;
  const month = String(parsed.getMonth() + 1).padStart(2, '0');
  const day = String(parsed.getDate()).padStart(2, '0');
  return `${month}-${day}`;
}

export default function LocalConnectSection() {
  const { t } = useTranslation();
  const location = useLocation();
  const queryClient = useQueryClient();

  const urlCode = useMemo(() => activationCodeFromSearch(location.search), [location.search]);

  const [showPairModal, setShowPairModal] = useState(() => Boolean(urlCode));
  const [showConnectForm, setShowConnectForm] = useState(false);
  const [showFullGuide, setShowFullGuide] = useState(false);
  const [pairCode, setPairCode] = useState(urlCode);
  const [pairBusy, setPairBusy] = useState(false);
  const [pairError, setPairError] = useState('');
  const [copied, setCopied] = useState(false);
  const [disconnectTarget, setDisconnectTarget] = useState<LocalBridgeConnection | null>(null);
  const [feedback, setFeedback] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null);

  useEffect(() => {
    if (urlCode) {
      setPairCode(urlCode);
      setShowPairModal(true);
    }
  }, [urlCode]);

  const connectionsQuery = useQuery({
    queryKey: ['local-bridge-connections'],
    queryFn: () => localBridgeApi.listConnections(),
    refetchInterval: 15000,
  });

  const installGuideQuery = useQuery({
    queryKey: ['local-bridge-install-guide'],
    queryFn: () => localBridgeApi.getInstallGuide(),
    staleTime: 5 * 60 * 1000,
  });

  const installGuide = installGuideQuery.data ?? DEFAULT_HIVE_CONNECT_INSTALL_GUIDE;
  const loginCommand = installGuide.login_command || 'hive-connect login';
  const fullInstruction = useMemo(() => buildSetupInstruction(installGuide), [installGuide]);

  const connections = connectionsQuery.data?.connections ?? [];
  const visibleConnections = connections.filter(
    (item) => item.status === 'active' || item.status === 'expired' || hasPendingReconciliation(item),
  );
  const hasDevices = visibleConnections.length > 0 && !showConnectForm;

  const copyCommand = async () => {
    try {
      await navigator.clipboard?.writeText(loginCommand);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1500);
    } catch {
      // Clipboard unavailable in restricted context.
    }
  };

  const clearCodeFromUrl = () => {
    if (typeof window === 'undefined') return;
    const url = new URL(window.location.href);
    if (!url.searchParams.has('user_code')) return;
    url.searchParams.delete('user_code');
    window.history.replaceState({}, '', `${url.pathname}${url.search}${url.hash}`);
  };

  const handleConfirmPair = async () => {
    const normalized = pairCode.trim().toUpperCase();
    if (!normalized) {
      setPairError(t('v3Settings.local.pairCodeRequired', 'Enter the pairing code shown in your terminal.'));
      return;
    }
    setPairBusy(true);
    setPairError('');
    setFeedback(null);
    try {
      await localBridgeApi.approvePairing(normalized);
      clearCodeFromUrl();
      setShowPairModal(false);
      setShowConnectForm(false);
      setPairCode('');
      setFeedback({ kind: 'ok', text: t('v3Settings.local.pairSuccess', 'Connection confirmed. Return to your terminal and wait for it to show online.') });
      await queryClient.invalidateQueries({ queryKey: ['local-bridge-connections'] });
    } catch {
      setPairError(t('v3Settings.local.pairError', 'Invalid or expired pairing code. Check and try again.'));
    } finally {
      setPairBusy(false);
    }
  };

  const handleRejectPair = async () => {
    const normalized = pairCode.trim().toUpperCase();
    if (!normalized) {
      setShowPairModal(false);
      return;
    }
    setPairBusy(true);
    setPairError('');
    try {
      await localBridgeApi.rejectPairing(normalized);
      clearCodeFromUrl();
      setShowPairModal(false);
      setPairCode('');
      setFeedback({ kind: 'ok', text: t('v3Settings.local.pairRejected', 'Connection request rejected.') });
    } catch {
      setShowPairModal(false);
    } finally {
      setPairBusy(false);
    }
  };

  return (
    <>
      <div className="v3-pg-title">
        <h2>{t('v3Settings.local.title', 'Local connection')}</h2>
        <p>
          {hasDevices
            ? t('v3Settings.local.introDevices', 'Work delegated to your computer runs under your identity. When offline, colleagues ask whether to wait or run in the cloud.')
            : t('v3Settings.local.introConnect', 'Let colleagues hand work to Claude Code or Codex on your computer to run code or read local files. Your computer only connects outbound and opens no ports.')}
        </p>
      </div>

      {feedback && (
        <div className={`v3-banner ${feedback.kind === 'error' ? 'error' : 'ok'}`} role={feedback.kind === 'error' ? 'alert' : 'status'}>
          {feedback.text}
        </div>
      )}

      {connectionsQuery.isLoading ? (
        <p className="v3-meta">{t('common.loading', 'Loading...')}</p>
      ) : hasDevices ? (
        <section className="v3-sec">
          <div className="v3-sec-head">
            <h3>{t('v3Settings.local.yourComputers', 'Your computers')}</h3>
            <span className="v3-sec-actions">
              <button type="button" className="btn btn-sm btn-ghost" onClick={() => setShowConnectForm(true)}>
                <SettingsIcon name="plus" />
                <span>{t('v3Settings.local.addAnother', 'Connect computer')}</span>
              </button>
            </span>
          </div>

          <div className="v3-list">
            {visibleConnections.map((connection) => {
              const presence = connectionPresenceStatus(connection);
              const isOnline = presence === 'online';
              const isExpired = connection.status === 'expired';
              const isRevokedReconcile = hasPendingReconciliation(connection);
              const runtime = formatLocalRuntimeLabel(connection.runtime_kind, connection.client_kind);
              const expiry = formatExpiryDate(connection.expires_at);
              const subParts = [
                ...(runtime ? [t('v3Settings.local.canUseRuntime', { defaultValue: 'Supports {{runtime}}', runtime })] : []),
                ...(expiry && !isRevokedReconcile ? [t('v3Settings.local.expiresOn', { defaultValue: 'Valid until {{date}}', date: expiry })] : []),
              ];
              return (
                <div className={`v3-li${isOnline ? '' : ' muted-row'}`} key={connection.id}>
                  <span className="v3-li-ic" aria-hidden="true">
                    <SettingsIcon name="laptop" />
                  </span>
                  <span className="v3-li-main">
                    <b>{connection.device_name}</b>
                    {subParts.length > 0 && <span>{subParts.join(' · ')}</span>}
                    {isRevokedReconcile && connection.work_control && (
                      <span className="v3-meta">
                        {t('localDevices.counts', 'Cancelled before dispatch: {{cancelled}}. Execution needs review: {{unknown}}.', {
                          cancelled: connection.work_control.request_counts.cancelled_before_dispatch,
                          unknown: connection.work_control.request_counts.needs_reconciliation,
                        })}
                      </span>
                    )}
                  </span>
                  <span className="v3-li-end">
                    <span className={`ui-presence${isOnline ? ' on' : ''}`}>
                      <i aria-hidden="true" />
                      {isRevokedReconcile
                        ? t('v3Settings.local.revokedPendingReconcile', 'Revoked · Needs review')
                        : isExpired
                          ? t('v3Settings.local.expired', 'Expired')
                          : isOnline
                            ? t('v3Settings.local.online', 'Online')
                            : presence === 'offline'
                              ? t('v3Settings.local.offline', 'Offline')
                              : t('v3Settings.local.unknown', 'Status unknown')}
                    </span>
                    {(connection.status === 'active' || isRevokedReconcile) && (
                      <button
                        type="button"
                        className="btn btn-sm btn-ghost"
                        onClick={() => setDisconnectTarget(connection)}
                      >
                        {isRevokedReconcile
                          ? t('v3Settings.local.reconcileAction', 'Review work')
                          : t('v3Settings.local.disconnect', 'Disconnect')}
                      </button>
                    )}
                  </span>
                </div>
              );
            })}
          </div>

          <div className="v3-row">
            <Link className="btn btn-sm btn-ghost" to="/local-agents">
              {t('v3Settings.local.directChannelLink', 'Open local channel workbench')}
            </Link>
          </div>
        </section>
      ) : (
        <section className="v3-sec">
          <div className="v3-sec-head">
            <h3>{t('v3Settings.local.connectSection', 'Connect a computer')}</h3>
            {visibleConnections.length > 0 && (
              <span className="v3-sec-actions">
                <button type="button" className="btn btn-sm btn-ghost" onClick={() => setShowConnectForm(false)}>
                  {t('common.cancel', 'Cancel')}
                </button>
              </span>
            )}
          </div>

          <ol className="v3-list v3-steps-n">
            <li>
              <span className="v3-step-n">1</span>
              <span>
                <b>{t('v3Settings.local.step1Title', 'Install Hive Connect on your computer')}</b>
                {t('v3Settings.local.step1Desc', 'Your admin provides the install command. Once installed, run in your terminal:')}
                <div className="v3-copy">
                  <span>{loginCommand}</span>
                  <button
                    type="button"
                    className="ui-icon-btn"
                    aria-label={copied ? t('v3Settings.local.copied', 'Copied') : t('v3Settings.local.copy', 'Copy')}
                    title={copied ? t('v3Settings.local.copied', 'Copied') : t('v3Settings.local.copy', 'Copy')}
                    onClick={() => void copyCommand()}
                  >
                    <SettingsIcon name={copied ? 'check' : 'copy'} />
                  </button>
                </div>
              </span>
            </li>
            <li>
              <span className="v3-step-n">2</span>
              <span>
                <b>{t('v3Settings.local.step2Title', 'Note the pairing code')}</b>
                {t('v3Settings.local.step2Desc', 'Formatted like HIVE-XXXX-XXXX, valid for 15 minutes.')}
              </span>
            </li>
            <li>
              <span className="v3-step-n">3</span>
              <span>
                <b>{t('v3Settings.local.step3Title', 'Confirm here')}</b>
                {t('v3Settings.local.step3Desc', 'Verify the pairing code matches before confirming.')}
              </span>
            </li>
          </ol>

          <div className="v3-row">
            <button
              type="button"
              className="btn btn-primary"
              onClick={() => {
                setPairError('');
                setShowPairModal(true);
              }}
            >
              {t('v3Settings.local.alreadyRan', 'I ran it')}
            </button>
            <button
              type="button"
              className="btn btn-ghost"
              onClick={() => setShowFullGuide((open) => !open)}
            >
              {t('v3Settings.local.fullGuideToggle', 'View full setup instructions')}
            </button>
          </div>

          {showFullGuide && <pre className="local-agents-pre">{fullInstruction}</pre>}
        </section>
      )}

      <Modal
        open={showPairModal}
        onClose={() => !pairBusy && setShowPairModal(false)}
        title={t('v3Settings.local.pairModalTitle', 'Confirm this computer')}
        ariaLabel={t('v3Settings.local.pairModalTitle', 'Confirm this computer')}
      >
        <form
          className="v3-modal-stack"
          onSubmit={(event) => {
            event.preventDefault();
            void handleConfirmPair();
          }}
        >
          <p>{t('v3Settings.local.pairModalDesc', 'A computer is requesting access to your account. Check that the pairing code matches what is shown on its screen.')}</p>

          {urlCode ? (
            <div className="v3-list">
              <div className="v3-li">
                <span className="v3-li-ic" aria-hidden="true">
                  <SettingsIcon name="laptop" />
                </span>
                <span className="v3-li-main">
                  <span className="v3-meta">{t('v3Settings.local.pairCodeLabel', 'Pairing code')}</span>
                  <span className="v3-pair-code">{pairCode}</span>
                </span>
              </div>
            </div>
          ) : (
            <label className="v3-field">
              <span>{t('v3Settings.local.pairCodeLabel', 'Pairing code')}</span>
              <input
                className="v3-field-input code"
                value={pairCode}
                disabled={pairBusy}
                placeholder={t('v3Settings.local.pairCodePlaceholder', 'Enter the code shown in your terminal, e.g. HIVE-HQ7K-29PX')}
                onChange={(event) => {
                  setPairCode(event.target.value.toUpperCase());
                  setPairError('');
                }}
              />
            </label>
          )}

          <ul className="v3-bullets">
            <li>{t('v3Settings.local.pairBullet1', 'Colleagues can hand tasks to Claude Code or Codex on this computer')}</li>
            <li>{t('v3Settings.local.pairBullet2', 'Delegated tasks and files always appear in your conversation')}</li>
            <li>{t('v3Settings.local.pairBullet3', 'Valid for 30 days; disconnect any time in Settings')}</li>
          </ul>

          {pairError && (
            <div className="v3-banner error" role="alert">
              {pairError}
            </div>
          )}

          <div className="v3-modal-actions">
            <button type="button" className="btn btn-secondary" disabled={pairBusy} onClick={() => void handleRejectPair()}>
              {t('v3Settings.local.notMe', 'Not me')}
            </button>
            <button type="submit" className="btn btn-primary" disabled={pairBusy}>
              {pairBusy
                ? t('v3Settings.local.confirming', 'Confirming…')
                : t('v3Settings.local.confirmConnect', 'Confirm connection')}
            </button>
          </div>
        </form>
      </Modal>

      <Modal
        open={Boolean(disconnectTarget)}
        onClose={() => setDisconnectTarget(null)}
        title={
          disconnectTarget
            ? t('v3Settings.local.disconnectModalTitle', {
                defaultValue: 'Device access · {{name}}',
                name: disconnectTarget.device_name,
              })
            : t('localDevices.title', 'Device access')
        }
        ariaLabel={t('localDevices.title', 'Device access')}
      >
        {disconnectTarget && (
          <div className="v3-modal-stack">
            <LocalAgentDeviceControls
              embedded
              connectionId={disconnectTarget.id}
              onRevoked={() => queryClient.invalidateQueries({ queryKey: ['local-bridge-connections'] })}
            />
            <div className="v3-modal-actions">
              <button type="button" className="btn btn-secondary" onClick={() => setDisconnectTarget(null)}>
                {t('common.close', 'Close')}
              </button>
            </div>
          </div>
        )}
      </Modal>
    </>
  );
}
