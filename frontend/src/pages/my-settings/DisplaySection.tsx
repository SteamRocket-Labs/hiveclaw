import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import Switch from '../../components/ui/Switch';
import { isChineseLanguage } from '../../i18n/language';
import { saveShowProcessDetail, useShowProcessDetail } from '../../utils/processDetailPreference';
import { readThemePreference, saveThemePreference, type ThemePreference } from '../../utils/themeMode';

export default function DisplaySection() {
  const { t, i18n } = useTranslation();
  const showProcessDetail = useShowProcessDetail();
  const [themePreference, setThemePreference] = useState<ThemePreference>(readThemePreference);

  const currentLang = isChineseLanguage(i18n.language) ? 'zh' : 'en';

  const handleThemeChange = (next: ThemePreference) => {
    setThemePreference(next);
    saveThemePreference(next);
  };

  const handleLanguageChange = (next: 'zh' | 'en') => {
    try {
      localStorage.setItem('i18nextLng', next);
    } catch {
      // Ignore storage failures in restricted browsers.
    }
    void i18n.changeLanguage(next);
  };

  return (
    <>
      <div className="v3-pg-title">
        <h2>{t('v3Settings.display.title', 'Display')}</h2>
        <p>{t('v3Settings.display.intro', 'Only affects how things look for you.')}</p>
      </div>

      <div className="v3-list">
        <div className="v3-li">
          <span className="v3-li-main">
            <b>{t('v3Settings.display.processDetailTitle', 'Show detailed process')}</b>
            <span>
              {t('v3Settings.display.processDetailDesc', 'Adds a Detailed Log link under each summary with tool names, arguments, and timing.')}
            </span>
          </span>
          <span className="v3-li-end">
            <Switch
              checked={showProcessDetail}
              onChange={(checked) => saveShowProcessDetail(checked)}
              aria-label={t('v3Settings.display.processDetailTitle', 'Show detailed process')}
            />
          </span>
        </div>

        <div className="v3-li">
          <span className="v3-li-main">
            <b>{t('v3Settings.display.appearanceTitle', 'Appearance')}</b>
            <span>{t('v3Settings.display.appearanceDesc', 'Light, dark, or follow system')}</span>
          </span>
          <span className="v3-li-end">
            <select
              className="v3-valselect"
              aria-label={t('v3Settings.display.appearanceTitle', 'Appearance')}
              value={themePreference}
              onChange={(event) => handleThemeChange(event.target.value as ThemePreference)}
            >
              <option value="system">{t('v3Settings.display.themeSystem', 'Follow system')}</option>
              <option value="light">{t('v3Settings.display.themeLight', 'Light')}</option>
              <option value="dark">{t('v3Settings.display.themeDark', 'Dark')}</option>
            </select>
          </span>
        </div>

        <div className="v3-li">
          <span className="v3-li-main">
            <b>{t('v3Settings.display.languageTitle', 'Language')}</b>
            <span>{t('v3Settings.display.languageDesc', 'Colleagues reply in your chosen language')}</span>
          </span>
          <span className="v3-li-end">
            <select
              className="v3-valselect"
              aria-label={t('v3Settings.display.languageTitle', 'Language')}
              value={currentLang}
              onChange={(event) => handleLanguageChange(event.target.value as 'zh' | 'en')}
            >
              <option value="zh">{t('v3Settings.display.langZh', 'Simplified Chinese')}</option>
              <option value="en">{t('v3Settings.display.langEn', 'English')}</option>
            </select>
          </span>
        </div>
      </div>
    </>
  );
}
