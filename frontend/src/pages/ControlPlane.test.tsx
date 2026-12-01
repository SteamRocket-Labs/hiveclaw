import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const auth = vi.hoisted(() => ({ role: 'org_admin' }));

vi.mock('../stores', () => ({
  useAuthStore: (selector: (state: any) => unknown) => selector({
    user: { id: `${auth.role}-1`, role: auth.role, tenant_id: 'tenant-1' },
  }),
}));

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, fallback?: string) => fallback ?? key,
  }),
}));

vi.mock('react-router-dom', () => ({
  Navigate: ({ to }: { to: string }) => <div data-navigate={to} />,
}));

vi.mock('./EnterpriseSettings', () => ({
  default: ({ forcedTab, chrome }: { forcedTab: string; chrome?: string }) => (
    <div>
      Enterprise section {forcedTab} chrome={chrome}
    </div>
  ),
}));

import ControlPlane from './ControlPlane';

describe('ControlPlane', () => {
  beforeEach(() => {
    auth.role = 'org_admin';
  });

  it('embeds legacy workspace sections inside the new control-plane shell', () => {
    // v3: extensions is a primary v3 admin page (公司连接) and owns its own page title inside WorkspaceExtensionsSection.
    const markup = renderToStaticMarkup(<ControlPlane tab="extensions" />);

    expect(markup).toContain('Enterprise section extensions chrome=embedded');
    expect(markup).not.toContain('Company Admin');
  });

  it('labels runtime budgets as runtime protection rather than a technical budget page', () => {
    const markup = renderToStaticMarkup(<ControlPlane tab="runtime_budgets" />);

    expect(markup).toContain('Runtime Protection');
    expect(markup).toContain('Company-level limits that take priority over the platform defaults.');
    expect(markup).toContain('Enterprise section runtime_budgets chrome=embedded');
  });

  it('mounts a direct platform-admin company section URL inside the selected company', () => {
    auth.role = 'platform_admin';

    const markup = renderToStaticMarkup(<ControlPlane tab="users" />);

    expect(markup).not.toContain('data-navigate="/enterprise/users"');
    expect(markup).toContain('Enterprise section users');
  });

  it('redirects members away from workspace sections', () => {
    auth.role = 'member';

    const markup = renderToStaticMarkup(<ControlPlane tab="users" />);

    expect(markup).toContain('data-navigate="/enterprise/users"');
    expect(markup).not.toContain('Enterprise section users');
  });

});
