import type { ReactNode } from 'react';

import { useTranslation } from 'react-i18next';
import { Link } from 'react-router-dom';

import './WorkspaceInfoSection.css';
import WorkspaceStorageSection from './WorkspaceStorageSection';

interface WorkspaceInfoSectionProps {
  selectedTenantId: string;
  canManageCompanyContent: boolean;
  canEditCompanyIntro: boolean;
  companyNameEditor: ReactNode;
  companyTimezoneEditor: ReactNode;
  companyIntro: string;
  onCompanyIntroChange: (value: string) => void;
  onSaveCompanyIntro: () => void;
  companyIntroSaving: boolean;
  companyIntroSaved: boolean;
  legacyCompanyFilesCard: ReactNode;
  themeColorPicker: ReactNode;
  broadcastSection: ReactNode;
  onDeleteCompany: () => void;
}

export default function WorkspaceInfoSection({
  selectedTenantId,
  canManageCompanyContent,
  canEditCompanyIntro,
  companyNameEditor,
  companyTimezoneEditor,
  companyIntro,
  onCompanyIntroChange,
  onSaveCompanyIntro,
  companyIntroSaving,
  companyIntroSaved,
  legacyCompanyFilesCard,
  themeColorPicker,
  broadcastSection,
  onDeleteCompany,
}: WorkspaceInfoSectionProps) {
  const { t } = useTranslation();

  return (
    <div className="v3a-sec v3a-col-narrow" style={{ gap: 22 }}>
      <div className="v3a-pg-title">
        <h2>{t('v3Admin.info.title', 'Company Info')}</h2>
        <p>{t('v3Admin.info.subtitle', 'Company name, timezone, file retention, and closing the company.')}</p>
      </div>

      <section className="v3a-sec">
        <div className="v3a-sec-head">
          <h3>{t('v3Admin.info.sectionBasic', 'Basic information')}</h3>
        </div>
        <div key={`name-${selectedTenantId}`}>{companyNameEditor}</div>
        <div key={`tz-${selectedTenantId}`}>{companyTimezoneEditor}</div>
      </section>

      {canManageCompanyContent ? (
        <>
          {canEditCompanyIntro && (
            <section className="v3a-sec">
              <div className="v3a-sec-head">
                <h3>{t('enterprise.companyIntro.title', 'Company Intro')}</h3>
                <p>
                  {t('enterprise.companyIntro.description', 'Describe your company\'s mission, products, and culture. This information is included in every agent conversation as context.')}
                </p>
              </div>
              <div className="card ws-info-card">
                <textarea
                  className="form-input ws-info-textarea"
                  value={companyIntro}
                  onChange={(event) => onCompanyIntroChange(event.target.value)}
                  placeholder={t(
                    'enterprise.companyIntro.placeholder',
                    'Describe your company, main products, and working conventions so digital employees share the right context.',
                  )}
                />
                <div className="ws-info-actions">
                  <button type="button" className="btn btn-primary btn-sm" onClick={onSaveCompanyIntro} disabled={companyIntroSaving}>
                    {companyIntroSaving ? t('common.loading') : t('common.save', 'Save')}
                  </button>
                  {companyIntroSaved ? <span className="ws-info-saved">{t('enterprise.config.saved', 'Saved')}</span> : null}
                  <span className="v3a-meta">
                    {t('enterprise.companyIntro.hint', 'This content appears in every agent\'s system prompt')}
                  </span>
                </div>
              </div>
            </section>
          )}

          <section className="v3a-sec">
            <div className="v3a-sec-head">
              <h3>{t('v3Admin.info.sectionRetention', 'File retention & archive')}</h3>
            </div>
            <WorkspaceStorageSection key={selectedTenantId} selectedTenantId={selectedTenantId} />
            {legacyCompanyFilesCard}
          </section>

          <section className="v3a-sec">
            <div className="v3a-sec-head">
              <h3>{t('v3Admin.info.sectionExtras', 'Notifications & appearance')}</h3>
            </div>
            <div className="v3a-list">
              <div className="v3a-li">
                <div className="v3a-li-main">
                  <b>{t('enterprise.tools.companyMcpConnections', 'Application connections')}</b>
                </div>
                <div className="v3a-li-end">
                  <Link className="btn btn-sm" to="/enterprise/extensions?view=mcp">
                    {t('enterprise.tools.openMcpConnections', 'Connect applications and review tools')}
                  </Link>
                </div>
              </div>
              <div className="v3a-li">
                <div className="v3a-li-main">
                  <b>{t('enterprise.companyKnowledge.title', 'Company knowledge')}</b>
                </div>
                <div className="v3a-li-end">
                  <Link className="btn btn-sm" to="/enterprise/knowledge">
                    {t('enterprise.companyKnowledge.open', 'Upload and import')}
                  </Link>
                </div>
              </div>
            </div>
            {broadcastSection}
          </section>
        </>
      ) : (
        <div className="card ws-info-card" role="status">
          <h3 className="ws-info-heading">
            {t('enterprise.platformAdminBoundary.title', 'Tenant configuration only')}
          </h3>
          <p className="ws-info-desc">
            {t('enterprise.platformAdminBoundary.description', 'Company content and communication actions are available only to organization administrators.')}
          </p>
        </div>
      )}

      {themeColorPicker}

      <section className="v3a-sec">
        <div className="ws-info-danger">
          <h3 className="ws-info-danger-title">{t('enterprise.dangerZone', 'Danger Zone')}</h3>
          <p className="ws-info-desc">
            {t('enterprise.deleteCompanyDesc', 'Permanently delete this company and all its data including agents, models, tools, and skills. This action cannot be undone.')}
          </p>
          <button
            type="button"
            className="btn btn-danger btn-sm"
            onClick={onDeleteCompany}
          >
            {t('enterprise.deleteCompany', 'Delete This Company')}
          </button>
        </div>
      </section>
    </div>
  );
}
