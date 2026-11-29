import { useTranslation } from 'react-i18next';
import ScheduledWork from '../ScheduledWork';

export default function ScheduledSection() {
  const { t } = useTranslation();

  return (
    <>
      <div className="v3-pg-title">
        <h2>{t('v3Settings.scheduled.title', '定时任务')}</h2>
        <p>
          {t(
            'v3Settings.scheduled.intro',
            '所有同事替你定时做的事。在对话里说一句“每周一 9 点…”就能建；这里管暂停、继续和改。',
          )}
        </p>
      </div>

      <ScheduledWork embedded />
    </>
  );
}
