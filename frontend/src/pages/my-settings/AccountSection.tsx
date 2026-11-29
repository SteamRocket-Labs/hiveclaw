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
      ? t('v3Settings.account.rolePlatformAdmin', '平台管理员')
      : user?.role === 'org_admin'
        ? t('v3Settings.account.roleAdmin', '管理员')
        : t('v3Settings.account.roleMember', '成员');

  const feishuId = user?.feishu_user_id || user?.feishu_open_id || '';
  const loginMethodLabel = feishuId
    ? t('v3Settings.account.loginFeishuAndPassword', '飞书扫码 · 账号密码')
    : t('v3Settings.account.loginPasswordOnly', '账号密码');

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
      setFeedback({ kind: 'ok', text: t('v3Settings.account.profileSaved', '资料已保存。') });
    } catch (err: any) {
      setFeedback({ kind: 'error', text: err?.message || t('v3Settings.account.saveFailed', '保存失败，请稍后重试。') });
    } finally {
      setSaving(false);
    }
  };

  const handleChangePassword = async () => {
    if (!oldPassword || !newPassword) {
      setFeedback({ kind: 'error', text: t('account.fillAllPasswordFields', '请填写所有密码字段') });
      return;
    }
    if (newPassword.length < 6) {
      setFeedback({ kind: 'error', text: t('account.minPasswordLength', '新密码至少 6 位') });
      return;
    }
    if (newPassword !== confirmPassword) {
      setFeedback({ kind: 'error', text: t('account.passwordsDoNotMatch', '两次输入的新密码不一致') });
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
      setFeedback({ kind: 'ok', text: t('v3Settings.account.passwordSaved', '密码已修改。') });
    } catch (err: any) {
      setFeedback({ kind: 'error', text: err?.message || t('v3Settings.account.saveFailed', '保存失败，请稍后重试。') });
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
            setFeedback({ kind: 'ok', text: t('v3Settings.account.feishuBoundSuccess', '飞书账号绑定成功。') });
            break;
          }
          if (res.status === 'expired' || res.status === 'error') {
            popup?.close();
            setFeedback({
              kind: 'error',
              text:
                feishuConflictMessage(res.code, t, 'account')
                || res.detail
                || t('v3Settings.account.feishuBindFailed', '飞书账号绑定失败，请重试。'),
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
        text: err?.message || t('v3Settings.account.feishuBindFailed', '飞书账号绑定失败，请重试。'),
      });
    } finally {
      feishuPollRef.current = false;
      setFeishuBinding(false);
    }
  };

  return (
    <>
      <div className="v3-pg-title">
        <h2>{t('v3Settings.account.title', '账户')}</h2>
        <p>{t('v3Settings.account.intro', '你的登录身份和凭据只属于你：离开公司时一律作废，不转给任何人。')}</p>
      </div>

      {feedback && (
        <div className={`v3-banner ${feedback.kind === 'error' ? 'error' : 'ok'}`} role={feedback.kind === 'error' ? 'alert' : 'status'}>
          {feedback.text}
        </div>
      )}

      <section className="v3-sec">
        <div className="v3-sec-head">
          <h3>{t('v3Settings.account.you', '你')}</h3>
          <span className="v3-sec-actions">
            <button type="button" className="btn btn-sm btn-ghost" onClick={openProfileModal}>
              {t('v3Settings.account.editProfile', '编辑资料')}
            </button>
            <button type="button" className="btn btn-sm btn-secondary" onClick={openPasswordModal}>
              {t('v3Settings.account.changePassword', '改密码')}
            </button>
          </span>
        </div>

        <dl className="v3-list">
          <div className="v3-kv">
            <dt>{t('v3Settings.account.name', '名字')}</dt>
            <dd>{user?.display_name || user?.username || '—'}</dd>
          </div>
          {user?.tenant_name && (
            <div className="v3-kv">
              <dt>{t('v3Settings.account.company', '公司')}</dt>
              <dd>{user.tenant_name}</dd>
            </div>
          )}
          {user?.email && (
            <div className="v3-kv">
              <dt>{t('v3Settings.account.email', '邮箱')}</dt>
              <dd>{user.email}</dd>
            </div>
          )}
          <div className="v3-kv">
            <dt>{t('v3Settings.account.role', '角色')}</dt>
            <dd>{roleLabel}</dd>
          </div>
          <div className="v3-kv">
            <dt>{t('v3Settings.account.loginMethod', '登录方式')}</dt>
            <dd>{loginMethodLabel}</dd>
          </div>
        </dl>
      </section>

      <section className="v3-sec">
        <div className="v3-sec-head">
          <h3>{t('v3Settings.account.otherApps', '在别的应用里找同事')}</h3>
          <p>{t('v3Settings.account.otherAppsDesc', '绑定后，你在飞书里也能和我的助理说话，结果和这里同步。')}</p>
        </div>

        <div className="v3-list">
          <div className="v3-li">
            <span className="v3-svc" aria-hidden="true">飞</span>
            <span className="v3-li-main">
              <b>{t('v3Settings.account.feishu', '飞书')}</b>
              <span>
                {feishuId
                  ? t('v3Settings.account.feishuBound', {
                      defaultValue: '已绑定 · {{id}}',
                      id: feishuId,
                    })
                  : t('v3Settings.account.feishuUnbound', '未绑定 · 绑定后可用飞书登录并同步对话')}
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
                  ? t('v3Settings.account.feishuBinding', '绑定中…')
                  : feishuId
                    ? t('v3Settings.account.feishuRebindAction', '重新绑定')
                    : t('v3Settings.account.feishuBindAction', '绑定')}
              </button>
            </span>
          </div>
        </div>
      </section>

      <Modal
        open={showProfileModal}
        onClose={() => !saving && setShowProfileModal(false)}
        title={t('v3Settings.account.editProfile', '编辑资料')}
        ariaLabel={t('v3Settings.account.editProfile', '编辑资料')}
      >
        <form
          className="v3-modal-stack"
          onSubmit={(event) => {
            event.preventDefault();
            void handleSaveProfile();
          }}
        >
          <label className="v3-field">
            <span>{t('account.displayName', '显示名称')}</span>
            <input
              className="v3-field-input"
              value={displayName}
              disabled={saving}
              onChange={(event) => setDisplayName(event.target.value)}
            />
          </label>
          <label className="v3-field">
            <span>{t('account.username', '用户名')}</span>
            <input
              className="v3-field-input"
              value={username}
              disabled={saving}
              onChange={(event) => setUsername(event.target.value)}
            />
          </label>
          <div className="v3-modal-actions">
            <button type="button" className="btn btn-secondary" disabled={saving} onClick={() => setShowProfileModal(false)}>
              {t('common.cancel', '取消')}
            </button>
            <button type="submit" className="btn btn-primary" disabled={saving}>
              {saving ? t('common.loading', '加载中…') : t('common.save', '保存')}
            </button>
          </div>
        </form>
      </Modal>

      <Modal
        open={showPasswordModal}
        onClose={() => !saving && setShowPasswordModal(false)}
        title={t('v3Settings.account.changePassword', '改密码')}
        ariaLabel={t('v3Settings.account.changePassword', '改密码')}
      >
        <form
          className="v3-modal-stack"
          onSubmit={(event) => {
            event.preventDefault();
            void handleChangePassword();
          }}
        >
          <label className="v3-field">
            <span>{t('account.currentPassword', '当前密码')}</span>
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
            <span>{t('account.newPassword', '新密码')}</span>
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
            <span>{t('account.confirmNewPassword', '确认新密码')}</span>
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
              {t('common.cancel', '取消')}
            </button>
            <button type="submit" className="btn btn-primary" disabled={saving}>
              {saving ? t('common.loading', '加载中…') : t('v3Settings.account.changePassword', '改密码')}
            </button>
          </div>
        </form>
      </Modal>
    </>
  );
}
