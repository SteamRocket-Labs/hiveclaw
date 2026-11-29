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
        <h2>{t('v3Settings.display.title', '显示')}</h2>
        <p>{t('v3Settings.display.intro', '只影响你自己看到的样子。')}</p>
      </div>

      <div className="v3-list">
        <div className="v3-li">
          <span className="v3-li-main">
            <b>{t('v3Settings.display.processDetailTitle', '显示详细过程')}</b>
            <span>
              {t(
                'v3Settings.display.processDetailDesc',
                '每条摘要下面多一个“详细记录”，能看到每一步用了什么工具、参数和耗时。给想深究的人。',
              )}
            </span>
          </span>
          <span className="v3-li-end">
            <Switch
              checked={showProcessDetail}
              onChange={(checked) => saveShowProcessDetail(checked)}
              aria-label={t('v3Settings.display.processDetailTitle', '显示详细过程')}
            />
          </span>
        </div>

        <div className="v3-li">
          <span className="v3-li-main">
            <b>{t('v3Settings.display.appearanceTitle', '外观')}</b>
            <span>{t('v3Settings.display.appearanceDesc', '浅色、深色或跟随系统')}</span>
          </span>
          <span className="v3-li-end">
            <select
              className="v3-valselect"
              aria-label={t('v3Settings.display.appearanceTitle', '外观')}
              value={themePreference}
              onChange={(event) => handleThemeChange(event.target.value as ThemePreference)}
            >
              <option value="system">{t('v3Settings.display.themeSystem', '跟随系统')}</option>
              <option value="light">{t('v3Settings.display.themeLight', '浅色')}</option>
              <option value="dark">{t('v3Settings.display.themeDark', '深色')}</option>
            </select>
          </span>
        </div>

        <div className="v3-li">
          <span className="v3-li-main">
            <b>{t('v3Settings.display.languageTitle', '语言')}</b>
            <span>{t('v3Settings.display.languageDesc', '同事会跟着你的语言回复')}</span>
          </span>
          <span className="v3-li-end">
            <select
              className="v3-valselect"
              aria-label={t('v3Settings.display.languageTitle', '语言')}
              value={currentLang}
              onChange={(event) => handleLanguageChange(event.target.value as 'zh' | 'en')}
            >
              <option value="zh">{t('v3Settings.display.langZh', '简体中文')}</option>
              <option value="en">{t('v3Settings.display.langEn', 'English')}</option>
            </select>
          </span>
        </div>
      </div>
    </>
  );
}
