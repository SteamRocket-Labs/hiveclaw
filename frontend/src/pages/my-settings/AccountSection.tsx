import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { authApi, feishuConflictMessage } from '../../api/domains/auth';
import Modal from '../../components/ui/Modal';
import { useAuthStore } from '../../stores';

export default function AccountSection() {
  const { t } = useTranslation();
  const user = useAuthStore((state) => state.user);
  const setUser = useAuthStore((state) => state.setUser);

  const [showProfileModal, setShowProfileModal] = useState(false);
  const [showPasswordModal, setShowPasswordModal] = useState(false);
  const [displayName, setDisplayName] = useState(user?.display_name || '');
  const [username, setUsername] = useState(user?.username || '');
  const [oldPassword, setOldPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [saving, setSaving] = useState(false);
  const [feishuBinding, setFeishuBinding] = useState(false);
  const [feedback, setFeedback] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null);
  const feishuPollRef = useRef(false);

  useEffect(() => () => {
    feishuPollRef.current = false;
  }, []);

  const roleLabel =
    user?.role === 'platform_admin'
      ? t('v3Settings.account.rolePlatformAdmin', 'Platform admin')
      : user?.role === 'org_admin'
        ? t('v3Settings.account.roleAdmin', 'Admin')
        : t('v3Settings.account.roleMember', 'Member');

  const feishuId = user?.feishu_user_id || user?.feishu_open_id || '';
  const loginMethodLabel = feishuId
    ? t('v3Settings.account.loginFeishuAndPassword', 'Feishu QR · Password')
    : t('v3Settings.account.loginPasswordOnly', 'Password');

  const openProfileModal = () => {
    setDisplayName(user?.display_name || '');
    setUsername(user?.username || '');
    setFeedback(null);
    setShowProfileModal(true);
  };

  const openPasswordModal = () => {
    setOldPassword('');
    setNewPassword('');
    setConfirmPassword('');
    setFeedback(null);
    setShowPasswordModal(true);
  };

  const handleSaveProfile = async () => {
    const body: Record<string, string> = {};
    if (displayName.trim() && displayName !== user?.display_name) body.display_name = displayName.trim();
    if (username.trim() && username !== user?.username) body.username = username.trim();
    if (Object.keys(body).length === 0) {
      setShowProfileModal(false);
      return;
    }
    setSaving(true);
    setFeedback(null);
    try {
      const updated = await authApi.updateMe(body);
      setUser(updated);
      setShowProfileModal(false);
      setFeedback({ kind: 'ok', text: t('v3Settings.account.profileSaved', 'Profile updated.') });
    } catch (err: any) {
      setFeedback({ kind: 'error', text: err?.message || t('v3Settings.account.saveFailed', 'Could not save changes. Please try again.') });
    } finally {
      setSaving(false);
    }
  };

  const handleChangePassword = async () => {
    if (!oldPassword || !newPassword) {
      setFeedback({ kind: 'error', text: t('account.fillAllPasswordFields', 'Please fill in all password fields') });
      return;
    }
    if (newPassword.length < 6) {
      setFeedback({ kind: 'error', text: t('account.minPasswordLength', 'Password must be at least 6 characters') });
      return;
    }
    if (newPassword !== confirmPassword) {
      setFeedback({ kind: 'error', text: t('account.passwordsDoNotMatch', 'Passwords don\'t match') });
      return;
    }
    setSaving(true);
    setFeedback(null);
    try {
      await authApi.changePassword({ old_password: oldPassword, new_password: newPassword });
      setOldPassword('');
      setNewPassword('');
      setConfirmPassword('');
      setShowPasswordModal(false);
      setFeedback({ kind: 'ok', text: t('v3Settings.account.passwordSaved', 'Password updated.') });
    } catch (err: any) {
      setFeedback({ kind: 'error', text: err?.message || t('v3Settings.account.saveFailed', 'Could not save changes. Please try again.') });
    } finally {
      setSaving(false);
    }
  };

  const handleBindFeishu = async () => {
    setFeishuBinding(true);
    setFeedback(null);
    feishuPollRef.current = true;
    try {
      const { session_id, authorize_url } = await authApi.feishuBindInit();
      if (!feishuPollRef.current) return;
      const popup = window.open(authorize_url, 'feishu_bind', 'width=600,height=700,popup=yes');
      let attempts = 0;
      while (feishuPollRef.current && attempts < 120) {
        await new Promise((resolve) => setTimeout(resolve, 1500));
        if (!feishuPollRef.current) break;
        try {
          const res = await authApi.feishuSsoPoll(session_id);
          if (!feishuPollRef.current) break;
          if (res.status === 'completed') {
            popup?.close();
            const updated = await authApi.getMe();
            if (!feishuPollRef.current) break;
            setUser(updated);
            setFeedback({ kind: 'ok', text: t('v3Settings.account.feishuBoundSuccess', 'Feishu account linked.') });
            break;
          }
          if (res.status === 'expired' || res.status === 'error') {
            popup?.close();
            setFeedback({
              kind: 'error',
              text:
                feishuConflictMessage(res.code, t, 'account')
                || res.detail
                || t('v3Settings.account.feishuBindFailed', 'Failed to link Feishu account. Please try again.'),
            });
            break;
          }
        } catch {
          // Transient polling blip; keep polling until timeout or window close.
        }
        if (popup?.closed) break;
        attempts += 1;
      }
    } catch (err: any) {
      setFeedback({
        kind: 'error',
        text: err?.message || t('v3Settings.account.feishuBindFailed', 'Failed to link Feishu account. Please try again.'),
      });
    } finally {
      feishuPollRef.current = false;
      setFeishuBinding(false);
    }
  };

  return (
    <>
      <div className="v3-pg-title">
        <h2>{t('v3Settings.account.title', 'Account')}</h2>
        <p>{t('v3Settings.account.intro', 'Your login identity and credentials belong only to you. They are revoked when you leave and never transferred.')}</p>
      </div>

      {feedback && (
        <div className={`v3-banner ${feedback.kind === 'error' ? 'error' : 'ok'}`} role={feedback.kind === 'error' ? 'alert' : 'status'}>
          {feedback.text}
        </div>
      )}

      <section className="v3-sec">
        <div className="v3-sec-head">
          <h3>{t('v3Settings.account.you', 'You')}</h3>
          <span className="v3-sec-actions">
            <button type="button" className="btn btn-sm btn-ghost" onClick={openProfileModal}>
              {t('v3Settings.account.editProfile', 'Edit profile')}
            </button>
            <button type="button" className="btn btn-sm btn-secondary" onClick={openPasswordModal}>
              {t('v3Settings.account.changePassword', 'Change password')}
            </button>
          </span>
        </div>

        <dl className="v3-list">
          <div className="v3-kv">
            <dt>{t('v3Settings.account.name', 'Name')}</dt>
            <dd>{user?.display_name || user?.username || '—'}</dd>
          </div>
          {user?.tenant_name && (
            <div className="v3-kv">
              <dt>{t('v3Settings.account.company', 'Company')}</dt>
              <dd>{user.tenant_name}</dd>
            </div>
          )}
          {user?.email && (
            <div className="v3-kv">
              <dt>{t('v3Settings.account.email', 'Email')}</dt>
              <dd>{user.email}</dd>
            </div>
          )}
          <div className="v3-kv">
            <dt>{t('v3Settings.account.role', 'Role')}</dt>
            <dd>{roleLabel}</dd>
          </div>
          <div className="v3-kv">
            <dt>{t('v3Settings.account.loginMethod', 'Sign-in method')}</dt>
            <dd>{loginMethodLabel}</dd>
          </div>
        </dl>
      </section>

      <section className="v3-sec">
        <div className="v3-sec-head">
          <h3>{t('v3Settings.account.otherApps', 'Reach colleagues in other apps')}</h3>
          <p>{t('v3Settings.account.otherAppsDesc', 'Once linked, you can chat with My Assistant in Feishu and keep results in sync.')}</p>
        </div>

        <div className="v3-list">
          <div className="v3-li">
            <span className="v3-svc" aria-hidden="true">飞</span>
            <span className="v3-li-main">
              <b>{t('v3Settings.account.feishu', 'Feishu')}</b>
              <span>
                {feishuId
                  ? t('v3Settings.account.feishuBound', {
                      defaultValue: 'Linked · {{id}}',
                      id: feishuId,
                    })
                  : t('v3Settings.account.feishuUnbound', 'Not linked · Link to sign in with Feishu and sync conversations')}
              </span>
            </span>
            <span className="v3-li-end">
              <button
                type="button"
                className={`btn btn-sm ${feishuId ? 'btn-ghost' : 'btn-secondary'}`}
                disabled={feishuBinding}
                onClick={() => void handleBindFeishu()}
              >
                {feishuBinding
                  ? t('v3Settings.account.feishuBinding', 'Linking…')
                  : feishuId
                    ? t('v3Settings.account.feishuRebindAction', 'Relink')
                    : t('v3Settings.account.feishuBindAction', 'Link')}
              </button>
            </span>
          </div>
        </div>
      </section>

      <Modal
        open={showProfileModal}
        onClose={() => !saving && setShowProfileModal(false)}
        title={t('v3Settings.account.editProfile', 'Edit profile')}
        ariaLabel={t('v3Settings.account.editProfile', 'Edit profile')}
      >
        <form
          className="v3-modal-stack"
          onSubmit={(event) => {
            event.preventDefault();
            void handleSaveProfile();
          }}
        >
          <label className="v3-field">
            <span>{t('account.displayName', 'Display Name')}</span>
            <input
              className="v3-field-input"
              value={displayName}
              disabled={saving}
              onChange={(event) => setDisplayName(event.target.value)}
            />
          </label>
          <label className="v3-field">
            <span>{t('account.username', 'Username')}</span>
            <input
              className="v3-field-input"
              value={username}
              disabled={saving}
              onChange={(event) => setUsername(event.target.value)}
            />
          </label>
          <div className="v3-modal-actions">
            <button type="button" className="btn btn-secondary" disabled={saving} onClick={() => setShowProfileModal(false)}>
              {t('common.cancel', 'Cancel')}
            </button>
            <button type="submit" className="btn btn-primary" disabled={saving}>
              {saving ? t('common.loading', 'Loading...') : t('common.save', 'Save')}
            </button>
          </div>
        </form>
      </Modal>

      <Modal
        open={showPasswordModal}
        onClose={() => !saving && setShowPasswordModal(false)}
        title={t('v3Settings.account.changePassword', 'Change password')}
        ariaLabel={t('v3Settings.account.changePassword', 'Change password')}
      >
        <form
          className="v3-modal-stack"
          onSubmit={(event) => {
            event.preventDefault();
            void handleChangePassword();
          }}
        >
          <label className="v3-field">
            <span>{t('account.currentPassword', 'Current Password')}</span>
            <input
              className="v3-field-input"
              type="password"
              autoComplete="current-password"
              value={oldPassword}
              disabled={saving}
              onChange={(event) => setOldPassword(event.target.value)}
            />
          </label>
          <label className="v3-field">
            <span>{t('account.newPassword', 'New Password')}</span>
            <input
              className="v3-field-input"
              type="password"
              autoComplete="new-password"
              value={newPassword}
              disabled={saving}
              onChange={(event) => setNewPassword(event.target.value)}
            />
          </label>
          <label className="v3-field">
            <span>{t('account.confirmNewPassword', 'Confirm New Password')}</span>
            <input
              className="v3-field-input"
              type="password"
              autoComplete="new-password"
              value={confirmPassword}
              disabled={saving}
              onChange={(event) => setConfirmPassword(event.target.value)}
            />
          </label>
          {feedback?.kind === 'error' && (
            <div className="v3-banner error" role="alert">
              {feedback.text}
            </div>
          )}
          <div className="v3-modal-actions">
            <button type="button" className="btn btn-secondary" disabled={saving} onClick={() => setShowPasswordModal(false)}>
              {t('common.cancel', 'Cancel')}
            </button>
            <button type="submit" className="btn btn-primary" disabled={saving}>
              {saving ? t('common.loading', 'Loading...') : t('v3Settings.account.changePassword', 'Change password')}
            </button>
          </div>
        </form>
      </Modal>
    </>
  );
}
