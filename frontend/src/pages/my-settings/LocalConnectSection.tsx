import { useEffect, useMemo, useState } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { localBridgeApi, type LocalBridgeConnection } from '../../api/domains/localBridge';
import Modal from '../../components/ui/Modal';
import { useAuthStore } from '../../stores';
import { useAssistantTenant } from '../assistant/assistantScope';
import {
  DEFAULT_HIVE_CONNECT_INSTALL_GUIDE,
  activationCodeFromSearch,
  buildSetupInstruction,
  connectionPresenceStatus,
} from '../LocalAgents';
import { SettingsIcon } from './settingsIcons';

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
  const user = useAuthStore((state) => state.user);
  const tenant = useAssistantTenant(user?.tenant_id || null);

  const urlCode = useMemo(() => activationCodeFromSearch(location.search), [location.search]);

  const [showPairModal, setShowPairModal] = useState(() => Boolean(urlCode));
  const [showConnectForm, setShowConnectForm] = useState(false);
  const [showFullGuide, setShowFullGuide] = useState(false);
  const [pairCode, setPairCode] = useState(urlCode);
  const [pairBusy, setPairBusy] = useState(false);
  const [pairError, setPairError] = useState('');
  const [copied, setCopied] = useState(false);
  const [disconnectingId, setDisconnectingId] = useState<string | null>(null);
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
  const visibleConnections = connections.filter((item) => item.status === 'active' || item.status === 'expired');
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
      setPairError(t('v3Settings.local.pairCodeRequired', '请输入终端显示的配对码。'));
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
      setFeedback({ kind: 'ok', text: t('v3Settings.local.pairSuccess', '已确认连接。回到终端等待显示在线即可。') });
      await queryClient.invalidateQueries({ queryKey: ['local-bridge-connections'] });
    } catch {
      setPairError(t('v3Settings.local.pairError', '配对码无效或已过期，请核对后重试。'));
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
      setFeedback({ kind: 'ok', text: t('v3Settings.local.pairRejected', '已拒绝此次连接请求。') });
    } catch {
      setShowPairModal(false);
    } finally {
      setPairBusy(false);
    }
  };

  const handleDisconnect = async (connection: LocalBridgeConnection) => {
    if (!user?.id || !tenant) return;
    setDisconnectingId(connection.id);
    setFeedback(null);
    try {
      await localBridgeApi.revokeConnection(connection.id, {
        expected_user_id: user.id,
        expected_tenant_id: tenant,
      });
      setFeedback({ kind: 'ok', text: t('v3Settings.local.disconnected', '已断开这台电脑的连接，令牌立即作废。') });
      await queryClient.invalidateQueries({ queryKey: ['local-bridge-connections'] });
    } catch {
      setFeedback({ kind: 'error', text: t('v3Settings.local.disconnectError', '暂时无法断开这台电脑，请刷新后重试。') });
    } finally {
      setDisconnectingId(null);
    }
  };

  return (
    <>
      <div className="v3-pg-title">
        <h2>{t('v3Settings.local.title', '本机连接')}</h2>
        <p>
          {hasDevices
            ? t(
                'v3Settings.local.introDevices',
                '同事交过来的活用的是你的身份。你的电脑不在线时，同事会先问你：等它上线，还是改在云上做。',
              )
            : t(
                'v3Settings.local.introConnect',
                '让同事把活交给你电脑上的 Claude Code、Codex：跑代码、读本地文件、用只在你电脑上才有的东西。你的电脑只往外连，不开放任何端口。',
              )}
        </p>
      </div>

      {feedback && (
        <div className={`v3-banner ${feedback.kind === 'error' ? 'error' : 'ok'}`} role={feedback.kind === 'error' ? 'alert' : 'status'}>
          {feedback.text}
        </div>
      )}

      {connectionsQuery.isLoading ? (
        <p className="v3-meta">{t('common.loading', '加载中…')}</p>
      ) : hasDevices ? (
        <section className="v3-sec">
          <div className="v3-sec-head">
            <h3>{t('v3Settings.local.yourComputers', '你的电脑')}</h3>
            <span className="v3-sec-actions">
              <button type="button" className="btn btn-sm btn-ghost" onClick={() => setShowConnectForm(true)}>
                <SettingsIcon name="plus" />
                <span>{t('v3Settings.local.addAnother', '连接新电脑')}</span>
              </button>
            </span>
          </div>

          <div className="v3-list">
            {visibleConnections.map((connection) => {
              const presence = connectionPresenceStatus(connection);
              const isOnline = presence === 'online';
              const isExpired = connection.status === 'expired';
              const runtime = connection.runtime_kind || connection.client_kind || 'Hive Connect';
              const expiry = formatExpiryDate(connection.expires_at);
              const subParts = [
                t('v3Settings.local.canUseRuntime', { defaultValue: '能用 {{runtime}}', runtime }),
                ...(expiry ? [t('v3Settings.local.expiresOn', { defaultValue: '有效期到 {{date}}', date: expiry })] : []),
              ];
              return (
                <div className={`v3-li${isOnline ? '' : ' muted-row'}`} key={connection.id}>
                  <span className="v3-li-ic" aria-hidden="true">
                    <SettingsIcon name="laptop" />
                  </span>
                  <span className="v3-li-main">
                    <b>{connection.device_name}</b>
                    <span>{subParts.join(' · ')}</span>
                  </span>
                  <span className="v3-li-end">
                    <span className={`ui-presence${isOnline ? ' on' : ''}`}>
                      <i aria-hidden="true" />
                      {isExpired
                        ? t('v3Settings.local.expired', '连接已过期')
                        : isOnline
                          ? t('v3Settings.local.online', '在线')
                          : presence === 'offline'
                            ? t('v3Settings.local.offline', '离线')
                            : t('v3Settings.local.unknown', '状态未知')}
                    </span>
                    {connection.status === 'active' && (
                      <button
                        type="button"
                        className="btn btn-sm btn-ghost"
                        disabled={disconnectingId === connection.id}
                        onClick={() => void handleDisconnect(connection)}
                      >
                        {disconnectingId === connection.id
                          ? t('v3Settings.local.disconnecting', '断开中…')
                          : t('v3Settings.local.disconnect', '断开')}
                      </button>
                    )}
                  </span>
                </div>
              );
            })}
          </div>

          <div className="v3-row">
            <Link className="btn btn-sm btn-ghost" to="/local-agents">
              {t('v3Settings.local.directChannelLink', '打开本机直连工作台')}
            </Link>
          </div>
        </section>
      ) : (
        <section className="v3-sec">
          <div className="v3-sec-head">
            <h3>{t('v3Settings.local.connectSection', '连接一台电脑')}</h3>
            {visibleConnections.length > 0 && (
              <span className="v3-sec-actions">
                <button type="button" className="btn btn-sm btn-ghost" onClick={() => setShowConnectForm(false)}>
                  {t('common.cancel', '取消')}
                </button>
              </span>
            )}
          </div>

          <ol className="v3-list v3-steps-n">
            <li>
              <span className="v3-step-n">1</span>
              <span>
                <b>{t('v3Settings.local.step1Title', '在电脑上装 Hive Connect')}</b>
                {t('v3Settings.local.step1Desc', '安装命令由公司管理员给出；装好后在终端里运行：')}
                <div className="v3-copy">
                  <span>{loginCommand}</span>
                  <button
                    type="button"
                    className="ui-icon-btn"
                    aria-label={copied ? t('v3Settings.local.copied', '已复制') : t('v3Settings.local.copy', '复制')}
                    title={copied ? t('v3Settings.local.copied', '已复制') : t('v3Settings.local.copy', '复制')}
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
                <b>{t('v3Settings.local.step2Title', '记下它显示的配对码')}</b>
                {t('v3Settings.local.step2Desc', '8 位，15 分钟内有效。')}
              </span>
            </li>
            <li>
              <span className="v3-step-n">3</span>
              <span>
                <b>{t('v3Settings.local.step3Title', '回到这里确认')}</b>
                {t('v3Settings.local.step3Desc', '确认时核对配对码，一致才连。')}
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
              {t('v3Settings.local.alreadyRan', '我已经运行了')}
            </button>
            <button
              type="button"
              className="btn btn-ghost"
              onClick={() => setShowFullGuide((open) => !open)}
            >
              {t('v3Settings.local.fullGuideToggle', '查看完整安装指引')}
            </button>
          </div>

          {showFullGuide && <pre className="local-agents-pre">{fullInstruction}</pre>}
        </section>
      )}

      <Modal
        open={showPairModal}
        onClose={() => !pairBusy && setShowPairModal(false)}
        title={t('v3Settings.local.pairModalTitle', '确认这台电脑')}
        ariaLabel={t('v3Settings.local.pairModalTitle', '确认这台电脑')}
      >
        <form
          className="v3-modal-stack"
          onSubmit={(event) => {
            event.preventDefault();
            void handleConfirmPair();
          }}
        >
          <p>{t('v3Settings.local.pairModalDesc', '有一台电脑请求连到你的账号。核对它屏幕上的配对码，一致才确认。')}</p>

          {urlCode ? (
            <div className="v3-list">
              <div className="v3-li">
                <span className="v3-li-ic" aria-hidden="true">
                  <SettingsIcon name="laptop" />
                </span>
                <span className="v3-li-main">
                  <span className="v3-meta">{t('v3Settings.local.pairCodeLabel', '配对码')}</span>
                  <span className="v3-pair-code">{pairCode}</span>
                </span>
              </div>
            </div>
          ) : (
            <label className="v3-field">
              <span>{t('v3Settings.local.pairCodeLabel', '配对码')}</span>
              <input
                className="v3-field-input code"
                value={pairCode}
                disabled={pairBusy}
                placeholder={t('v3Settings.local.pairCodePlaceholder', '输入终端显示的 8 位配对码，例如 HQ7K-29PX')}
                onChange={(event) => {
                  setPairCode(event.target.value.toUpperCase());
                  setPairError('');
                }}
              />
            </label>
          )}

          <ul className="v3-bullets">
            <li>{t('v3Settings.local.pairBullet1', '同事能把活交给这台电脑上的 Claude Code、Codex')}</li>
            <li>{t('v3Settings.local.pairBullet2', '交过来的活和传的文件都会出现在对话里')}</li>
            <li>{t('v3Settings.local.pairBullet3', '连接 30 天有效，在设置里随时断开')}</li>
          </ul>

          {pairError && (
            <div className="v3-banner error" role="alert">
              {pairError}
            </div>
          )}

          <div className="v3-modal-actions">
            <button type="button" className="btn btn-secondary" disabled={pairBusy} onClick={() => void handleRejectPair()}>
              {t('v3Settings.local.notMe', '不是我')}
            </button>
            <button type="submit" className="btn btn-primary" disabled={pairBusy}>
              {pairBusy
                ? t('v3Settings.local.confirming', '确认中…')
                : t('v3Settings.local.confirmConnect', '确认连接')}
            </button>
          </div>
        </form>
      </Modal>
    </>
  );
}
