import { useTranslation } from 'react-i18next';
import Connections from '../Connections';

const CONNECTION_KINDS = ['mcp', 'company_mcp'] as const;

export default function ConnectionsSection() {
  const { t } = useTranslation();

  return (
    <>
      <div className="v3-pg-title">
        <h2>{t('v3Settings.connections.title', 'Connections')}</h2>
        <p>
          {t('v3Settings.connections.intro', 'External accounts your colleagues can use. Company connections work by default; your own accounts are used only when you ask.')}
        </p>
      </div>

      <Connections embedded variant="connections" kinds={CONNECTION_KINDS} />
    </>
  );
}
