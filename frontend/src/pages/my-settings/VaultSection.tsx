import { useTranslation } from 'react-i18next';
import Connections from '../Connections';

const VAULT_KINDS = ['api', 'email', 'bot', 'company'] as const;

export default function VaultSection() {
  const { t } = useTranslation();

  return (
    <>
      <div className="v3-pg-title">
        <h2>{t('v3Settings.vault.title', 'Vault')}</h2>
        <p>
          {t('v3Settings.vault.intro', 'Passwords and keys you gave to colleagues live here. Once saved, nobody—including you—can read the value back.')}
        </p>
      </div>

      <Connections embedded kinds={VAULT_KINDS} />

      <p className="v3-meta">
        {t('v3Settings.vault.footerHint', 'You do not need to add new secrets here: colleagues will prompt you in chat when needed.')}
      </p>
    </>
  );
}
