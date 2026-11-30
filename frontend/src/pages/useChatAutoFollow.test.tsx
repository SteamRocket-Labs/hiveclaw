// @vitest-environment jsdom
import { cleanup, render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { useChatAutoFollow } from './useChatAutoFollow';

class FakeResizeObserver {
  static instances: FakeResizeObserver[] = [];
  observed: Element[] = [];
  disconnected = false;
  constructor(public callback: ResizeObserverCallback) {
    FakeResizeObserver.instances.push(this);
  }
  observe(target: Element) { this.observed.push(target); }
  unobserve() {}
  disconnect() { this.disconnected = true; }
  trigger() { this.callback([], this as unknown as ResizeObserver); }
}

function setMetrics(el: HTMLElement, scrollHeight: number, clientHeight: number, scrollTop: number) {
  Object.defineProperty(el, 'scrollHeight', { configurable: true, value: scrollHeight });
  Object.defineProperty(el, 'clientHeight', { configurable: true, value: clientHeight });
  el.scrollTop = scrollTop;
}

function Harness({ isNearBottom }: { isNearBottom: { current: boolean } }) {
  const containerRef = useChatAutoFollow(isNearBottom);
  return (
    <div ref={containerRef} className="session-tui-history">
      <div className="session-tui-history-frame">
        <div className="session-tui-history-content">messages</div>
      </div>
    </div>
  );
}

describe('useChatAutoFollow', () => {
  beforeEach(() => {
    FakeResizeObserver.instances = [];
    vi.stubGlobal('ResizeObserver', FakeResizeObserver);
  });

  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('pins to bottom when content grows or viewport shrinks while isNearBottom is true', () => {
    const isNearBottom = { current: true };
    const { container } = render(<Harness isNearBottom={isNearBottom} />);
    const scroller = container.querySelector('.session-tui-history') as HTMLElement;
    const observer = FakeResizeObserver.instances[0];
    expect(observer.observed).toHaveLength(2);

    // Initial observation with no height change does not touch scrollTop.
    setMetrics(scroller, 600, 600, 0);
    observer.trigger();
    expect(scroller.scrollTop).toBe(0);

    // Card footer mounts asynchronously (+95px): scrollTop advances to new bottom.
    setMetrics(scroller, 695, 600, 0);
    observer.trigger();
    expect(scroller.scrollTop).toBe(695);

    // InflightBar shrinks container height (-36px): scrollTop keeps bottom visible.
    setMetrics(scroller, 695, 564, 95);
    observer.trigger();
    expect(scroller.scrollTop).toBe(695);
  });

  it('never moves scrollTop when isNearBottom is false (member scrolled up)', () => {
    const isNearBottom = { current: false };
    const { container } = render(<Harness isNearBottom={isNearBottom} />);
    const scroller = container.querySelector('.session-tui-history') as HTMLElement;
    const observer = FakeResizeObserver.instances[0];

    setMetrics(scroller, 1200, 600, 500);
    observer.trigger();
    setMetrics(scroller, 1650, 600, 500);
    observer.trigger();

    expect(scroller.scrollTop).toBe(500);
  });

  it('does not touch scrollTop on height reductions (never fights smooth scrolls or collapsing folds)', () => {
    const isNearBottom = { current: true };
    const { container } = render(<Harness isNearBottom={isNearBottom} />);
    const scroller = container.querySelector('.session-tui-history') as HTMLElement;
    const observer = FakeResizeObserver.instances[0];

    setMetrics(scroller, 1200, 600, 600);
    observer.trigger();
    // Simulate a smooth scroll starting upward (dist > 0) while a cell shrinks.
    setMetrics(scroller, 1100, 600, 480);
    observer.trigger();
    expect(scroller.scrollTop).toBe(480);
  });

  it('does not follow growth within the short window after a tap or key press inside the container (Item A)', () => {
    vi.useFakeTimers();
    try {
      const isNearBottom = { current: true };
      const { container } = render(<Harness isNearBottom={isNearBottom} />);
      const scroller = container.querySelector('.session-tui-history') as HTMLElement;
      const observer = FakeResizeObserver.instances[0];

      setMetrics(scroller, 1200, 600, 600);
      observer.trigger();

      // Member taps inside the conversation (e.g. expanding 完整设定 or 做了 N 步) -> 600px growth must not move scrollTop.
      scroller.dispatchEvent(new Event('pointerdown', { bubbles: true }));
      setMetrics(scroller, 1800, 600, 600);
      observer.trigger();
      expect(scroller.scrollTop).toBe(600);

      // Same 600px growth after the suppression window (with no tap) follows to the bottom.
      vi.advanceTimersByTime(900);
      setMetrics(scroller, 2400, 600, 600);
      observer.trigger();
      expect(scroller.scrollTop).toBe(2400);
    } finally {
      vi.useRealTimers();
    }
  });

  it('uses no MutationObserver on document.body when unmounted and reattaches on remount under the same session (Item B)', () => {
    const observeSpy = vi.spyOn(MutationObserver.prototype, 'observe');
    const isNearBottom = { current: true };
    let capturedRef: { current: HTMLDivElement | null } | null = null;
    function RemountHarness({ mode }: { mode: 'none' | 'first' | 'second' }) {
      const containerRef = useChatAutoFollow(isNearBottom);
      capturedRef = containerRef;
      if (mode === 'none') return <div>settings tab</div>;
      return (
        <div key={mode} ref={containerRef} className="session-tui-history">
          <div className="session-tui-history-content">{mode}</div>
        </div>
      );
    }

    const { container, rerender, unmount } = render(<RemountHarness mode="none" />);
    expect(observeSpy).not.toHaveBeenCalled();
    expect(FakeResizeObserver.instances).toHaveLength(0);
    expect(capturedRef!.current).toBeNull();

    rerender(<RemountHarness mode="first" />);
    expect(FakeResizeObserver.instances).toHaveLength(1);
    const firstObserver = FakeResizeObserver.instances[0];
    expect(capturedRef!.current).toBe(container.querySelector('.session-tui-history'));

    // Unmount and mount a new container under the SAME session (no rebindKey at all).
    rerender(<RemountHarness mode="none" />);
    expect(firstObserver.disconnected).toBe(true);
    expect(capturedRef!.current).toBeNull();

    rerender(<RemountHarness mode="second" />);
    expect(FakeResizeObserver.instances).toHaveLength(2);
    const secondObserver = FakeResizeObserver.instances[1];
    expect(secondObserver.disconnected).toBe(false);

    const scroller = container.querySelector('.session-tui-history') as HTMLElement;
    expect(capturedRef!.current).toBe(scroller);
    setMetrics(scroller, 600, 600, 0);
    secondObserver.trigger();
    setMetrics(scroller, 1200, 600, 0);
    secondObserver.trigger();
    expect(scroller.scrollTop).toBe(1200);

    unmount();
    expect(secondObserver.disconnected).toBe(true);
  });
});
