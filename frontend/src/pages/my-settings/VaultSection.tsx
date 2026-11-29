import { useTranslation } from 'react-i18next';
import Connections from '../Connections';

export default function VaultSection() {
  const { t } = useTranslation();

  return (
    <>
      <div className="v3-pg-title">
        <h2>{t('v3Settings.vault.title', '保险箱')}</h2>
        <p>
          {t(
            'v3Settings.vault.intro',
            '同事问你要的密码和密钥存在这里。存进来以后谁都读不出来，包括你；同事用的时候只拿到使用权，看不到值。',
          )}
        </p>
      </div>

      <Connections embedded />

      <p className="v3-meta">
        {t('v3Settings.vault.footerHint', '要存新的不用来这里：同事需要时，会在对话里出一张卡问你。')}
      </p>
    </>
  );
}
