// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const hrCreationMock = vi.hoisted(() => ({
  get: vi.fn(),
  confirm: vi.fn(),
  reject: vi.fn(),
  retry: vi.fn(),
  cancel: vi.fn(),
}));

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (_key: string, fallback?: string) => fallback ?? _key,
  }),
}));

vi.mock('../../api/domains/hrCreation', () => ({
  hrCreationApi: hrCreationMock,
}));

vi.mock('../../stores', () => ({
  useAuthStore: (selector?: (state: { user: { id: string } }) => unknown) => {
    const state = { user: { id: 'member-1' } };
    return typeof selector === 'function' ? selector(state) : state;
  },
}));

import { HrBlueprintPreviewCard } from './HrBlueprintPreviewCard';
import type { HrPreviewToolResult } from './toolResultEnvelope';

const PREVIEW: HrPreviewToolResult = {
  kind: 'hr_preview',
  blueprintId: 'draft-w3-fit-1',
  blueprintVersion: 1,
  blueprintHash: 'sha256:fit',
  status: 'awaiting_confirmation',
  name: '[E2E] 第五十一轮助手',
  mission: '面向销售团队的周度销售数据整理数字员工',
  firstMission: null,
  primaryUsers: ['test123'],
  coreOutputs: ['周度销售数据汇总表'],
  boundaries: '仅在授权范围内工作',
  permissionScope: 'self',
  firstTaskAutostart: true,
  authorizationMode: 'policy_direct',
  explicitFirstTask: '先用一句话介绍自己能做什么。',
  sourceAttributions: [],
  riskClass: 'standard',
  missingGates: [],
  knowledgeDebt: [],
  confirmationRequirements: [],
  readyNow: [],
  willInstall: [],
  deferredCapabilities: [],
  warnings: [],
  manualSteps: [],
};

const DRAFT_RESPONSE = {
  blueprint_id: 'draft-w3-fit-1',
  blueprint_version: 1,
  blueprint_hash: 'sha256:fit',
  draft_status: 'awaiting_confirmation',
  blueprint: {},
  provisioning_steps: [],
};

function rect(top: number, bottom: number): DOMRect {
  return {
    top,
    bottom,
    left: 0,
    right: 360,
    width: 360,
    height: bottom - top,
    x: 0,
    y: top,
    toJSON: () => ({}),
  } as DOMRect;
}

describe('HrBlueprintPreviewCard arrival scroll (v3 w3 fit)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.spyOn(window, 'requestAnimationFrame').mockImplementation((cb) => {
      cb(0);
      return 1;
    });
    vi.spyOn(window, 'cancelAnimationFrame').mockImplementation(() => undefined);
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it('scrolls the container once when the action footer arrives clipped at the bottom edge', async () => {
    const frames: FrameRequestCallback[] = [];
    vi.spyOn(window, 'requestAnimationFrame').mockImplementation((cb) => {
      frames.push(cb);
      return frames.length;
    });

    let resolveDraft!: (value: typeof DRAFT_RESPONSE) => void;
    hrCreationMock.get.mockReturnValue(new Promise((resolve) => { resolveDraft = resolve; }));

    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const { container } = render(
      <QueryClientProvider client={client}>
        <MemoryRouter>
          <div className="session-tui-history" style={{ overflowY: 'auto' }}>
            <HrBlueprintPreviewCard agentId="agent-1" preview={PREVIEW} />
          </div>
        </MemoryRouter>
      </QueryClientProvider>,
    );

    const scroller = container.querySelector('.session-tui-history') as HTMLElement;
    const card = container.querySelector('.hr-blueprint-card') as HTMLElement;
    scroller.scrollTop = 0;
    vi.spyOn(scroller, 'getBoundingClientRect').mockReturnValue(rect(60, 664));
    vi.spyOn(card, 'getBoundingClientRect').mockReturnValue(rect(300, 708));

    await act(async () => {
      resolveDraft(DRAFT_RESPONSE);
    });

    await waitFor(() => {
      expect(card.querySelector('footer')).not.toBeNull();
    });

    const footer = card.querySelector('footer') as HTMLElement;
    vi.spyOn(footer, 'getBoundingClientRect').mockReturnValue(rect(650, 695));
    expect(frames.length).toBe(1);
    act(() => { frames.shift()!(0); });
    expect(scroller.scrollTop).toBe(52); // max(695 + 12, 708 + 8) - 664 = 52

    // Subsequent re-renders / polling for the same blueprint must not move scrollTop again.
    scroller.scrollTop = 10;
    await act(async () => {
      client.setQueryData(['hr-creation-draft', 'agent-1', PREVIEW.blueprintId, 'member-1'], {
        ...DRAFT_RESPONSE,
        blueprint_version: 2,
      });
    });
    expect(frames.length).toBe(0);
    expect(scroller.scrollTop).toBe(10);
  });

  it('does not scroll if the member actively scrolled up before the draft footer arrived', async () => {
    let resolveDraft!: (value: typeof DRAFT_RESPONSE) => void;
    hrCreationMock.get.mockReturnValue(new Promise((resolve) => { resolveDraft = resolve; }));

    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const { container } = render(
      <QueryClientProvider client={client}>
        <MemoryRouter>
          <div className="session-tui-history" style={{ overflowY: 'auto' }}>
            <HrBlueprintPreviewCard agentId="agent-1" preview={PREVIEW} />
          </div>
        </MemoryRouter>
      </QueryClientProvider>,
    );

    const scroller = container.querySelector('.session-tui-history') as HTMLElement;
    const card = container.querySelector('.hr-blueprint-card') as HTMLElement;
    scroller.scrollTop = 200;
    fireEvent.scroll(scroller);
    scroller.scrollTop = 80;
    fireEvent.scroll(scroller);

    vi.spyOn(scroller, 'getBoundingClientRect').mockReturnValue(rect(60, 664));
    vi.spyOn(card, 'getBoundingClientRect').mockReturnValue(rect(300, 708));

    await act(async () => {
      resolveDraft(DRAFT_RESPONSE);
    });
    await waitFor(() => {
      expect(card.querySelector('footer')).not.toBeNull();
    });

    expect(scroller.scrollTop).toBe(80);
  });

  it('does not scroll when the member has already scrolled far above the arriving card', async () => {
    hrCreationMock.get.mockResolvedValue(DRAFT_RESPONSE);
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const { container } = render(
      <QueryClientProvider client={client}>
        <MemoryRouter>
          <div className="session-tui-history" style={{ overflowY: 'auto' }}>
            <HrBlueprintPreviewCard agentId="agent-1" preview={PREVIEW} />
          </div>
        </MemoryRouter>
      </QueryClientProvider>,
    );

    const scroller = container.querySelector('.session-tui-history') as HTMLElement;
    const card = container.querySelector('.hr-blueprint-card') as HTMLElement;
    scroller.scrollTop = 40;
    vi.spyOn(scroller, 'getBoundingClientRect').mockReturnValue(rect(60, 664));
    // Card sits 400px below the visible bottom because the member is reading earlier messages.
    vi.spyOn(card, 'getBoundingClientRect').mockReturnValue(rect(1064, 1464));

    await waitFor(() => {
      expect(card.querySelector('footer')).not.toBeNull();
    });

    expect(scroller.scrollTop).toBe(40);
  });
});
