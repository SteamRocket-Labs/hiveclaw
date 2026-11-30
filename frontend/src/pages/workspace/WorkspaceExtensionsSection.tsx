import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { useSearchParams } from 'react-router-dom';

import { extensionsApi } from '../../api/domains/extensions';
import TenantFeishuSettings from '../../components/TenantFeishuSettings';
import { CountBadge, Tabs } from '../../components/ui';
import WorkspaceAIAssetsSection from './WorkspaceAIAssetsSection';
import WorkspaceCapabilityFactorsSection from './WorkspaceCapabilityFactorsSection';
import WorkspaceExtensionCatalogSection from './WorkspaceExtensionCatalogSection';
import WorkspaceSkillsSection from './WorkspaceSkillsSection';
import WorkspaceSubagentsSection from './WorkspaceSubagentsSection';
import WorkspaceToolsSection from './WorkspaceToolsSection';
import './WorkspaceExtensionsSection.css';

type WorkspaceExtensionsSectionProps = {
  selectedTenantId: string;
};

type PrimaryConnectionTab = 'mcp' | 'catalog' | 'skills' | 'chat' | 'more';
type MoreSubview = 'assets' | 'sources' | 'subagents' | 'factors';
type WorkspaceExtensionSubview = Exclude<PrimaryConnectionTab, 'more'> | MoreSubview;

const VALID_SUBVIEWS = new Set<string>([
  'mcp',
  'catalog',
  'skills',
  'chat',
  'assets',
  'sources',
  'subagents',
  'factors',
]);

function isMoreSubview(view: WorkspaceExtensionSubview): view is MoreSubview {
  return view === 'assets' || view === 'sources' || view === 'subagents' || view === 'factors';
}

function resolveInitialSubview(raw: string | null): WorkspaceExtensionSubview {
  if (raw === 'more') return 'assets';
  if (raw && VALID_SUBVIEWS.has(raw)) return raw as WorkspaceExtensionSubview;
  return 'mcp';
}

export default function WorkspaceExtensionsSection({ selectedTenantId }: WorkspaceExtensionsSectionProps) {
  const { t } = useTranslation();
  const [searchParams] = useSearchParams();
  const initialSubview = resolveInitialSubview(searchParams.get('view'));
  const [activeSubview, setActiveSubview] = useState<WorkspaceExtensionSubview>(initialSubview);
  const [lastMoreSubview, setLastMoreSubview] = useState<MoreSubview>(
    isMoreSubview(initialSubview) ? initialSubview : 'assets',
  );

  const { data: extReviews = [] } = useQuery({
    queryKey: ['v3-admin-ext-reviews', selectedTenantId],
    queryFn: () => extensionsApi.listExternalCapabilityReviews(),
    retry: false,
  });

  const pendingReviewsCount = Array.isArray(extReviews)
    ? extReviews.filter((r) => r.status === 'review_required').length
    : 0;

  const primaryTabs: Array<{ value: PrimaryConnectionTab; label: React.ReactNode }> = [
    { value: 'mcp', label: t('v3Admin.connections.tabConnections', 'Connections') },
    {
      value: 'catalog',
      label: (
        <>
          {t('v3Admin.connections.tabPending', 'Pending Review')}
          <CountBadge count={pendingReviewsCount} />
        </>
      ),
    },
    { value: 'skills', label: t('v3Admin.connections.tabSkills', 'Skills') },
    { value: 'chat', label: t('v3Admin.connections.tabChat', 'Chat Apps') },
    { value: 'more', label: t('v3Admin.connections.tabMore', 'More') },
  ];

  const moreTabs: Array<{ value: MoreSubview; label: string }> = [
    { value: 'assets', label: t('v3Admin.connections.moreAssets', 'AI Assets') },
    { value: 'sources', label: t('v3Admin.connections.moreSources', 'Sources & catalog') },
    { value: 'subagents', label: t('v3Admin.connections.moreSubagents', 'Sub-agents') },
    { value: 'factors', label: t('v3Admin.connections.moreFactors', 'Factor Intake') },
  ];

  const showingMore = isMoreSubview(activeSubview);
  const activePrimaryTab: PrimaryConnectionTab = showingMore ? 'more' : activeSubview;

  const handlePrimaryTabChange = (next: PrimaryConnectionTab) => {
    if (next === 'more') {
      setActiveSubview(lastMoreSubview);
      return;
    }
    setActiveSubview(next);
  };

  const handleMoreTabChange = (next: MoreSubview) => {
    setLastMoreSubview(next);
    setActiveSubview(next);
  };

  return (
    <section className="v3a-sec workspace-extensions-section" style={{ gap: 18 }} data-testid="workspace-extensions-section">
      <div className="v3a-pg-title">
        <h2>{t('v3Admin.connections.title', 'Company Connections')}</h2>
        <p>{t('v3Admin.connections.subtitle', 'External systems connected to your company. Company accounts are available to all digital employees unless turned off per employee.')}</p>
      </div>

      <div className="v3a-tab-row">
        <Tabs
          items={primaryTabs}
          value={activePrimaryTab}
          onChange={handlePrimaryTabChange}
          aria-label={t('v3Admin.connections.title', 'Company Connections')}
        />
      </div>

      {showingMore && (
        <div className="v3a-tab-row" data-testid="workspace-extensions-more-tabs">
          <Tabs
            items={moreTabs}
            value={activeSubview}
            onChange={handleMoreTabChange}
            aria-label={t('v3Admin.connections.tabMore', 'More')}
          />
        </div>
      )}

      <div className="workspace-extensions-body">
        {activeSubview === 'mcp' && (
          <div className="v3a-sec" style={{ gap: 18 }} data-testid="workspace-extensions-mcp-view">
            <WorkspaceToolsSection selectedTenantId={selectedTenantId} defaultView="mcp-servers" />
          </div>
        )}

        {activeSubview === 'catalog' && (
          <div className="v3a-sec" data-testid="workspace-extensions-catalog-view">
            <p className="v3a-meta">{t('v3Admin.connections.pendingIntro', 'Member connection requests and imported skills/extensions require your approval before use.')}</p>
            <WorkspaceExtensionCatalogSection view="pending" selectedTenantId={selectedTenantId} />
          </div>
        )}

        {activeSubview === 'skills' && (
          <div data-testid="workspace-extensions-skills-view">
            <WorkspaceSkillsSection />
          </div>
        )}

        {activeSubview === 'chat' && (
          <div className="v3a-sec" data-testid="workspace-extensions-chat-view">
            <p className="v3a-meta">{t('v3Admin.connections.chatIntro', 'Configure Feishu and other chat integrations so members can reach digital employees there.')}</p>
            <TenantFeishuSettings selectedTenantId={selectedTenantId} />
          </div>
        )}

        {activeSubview === 'assets' && (
          <div data-testid="workspace-extensions-assets-view">
            <WorkspaceAIAssetsSection selectedTenantId={selectedTenantId} />
          </div>
        )}

        {activeSubview === 'sources' && (
          <div className="v3a-sec" data-testid="workspace-extensions-sources-view">
            <WorkspaceExtensionCatalogSection view="sources" />
          </div>
        )}

        {activeSubview === 'subagents' && (
          <div data-testid="workspace-extensions-subagents-view">
            <WorkspaceSubagentsSection />
          </div>
        )}

        {activeSubview === 'factors' && (
          <div data-testid="workspace-extensions-factors-view">
            <WorkspaceCapabilityFactorsSection />
          </div>
        )}
      </div>
    </section>
  );
}
