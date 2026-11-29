import { useTranslation } from 'react-i18next';
import ScheduledWork from '../ScheduledWork';

export default function ScheduledSection() {
  const { t } = useTranslation();

  return (
    <>
      <div className="v3-pg-title">
        <h2>{t('v3Settings.scheduled.title', 'Scheduled tasks')}</h2>
        <p>
          {t('v3Settings.scheduled.intro', 'Recurring work colleagues run on your behalf. Ask in chat to create one; pause or resume here.')}
        </p>
      </div>

      <ScheduledWork embedded />
    </>
  );
}
