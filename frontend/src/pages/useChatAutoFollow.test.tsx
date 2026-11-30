// @vitest-environment jsdom
import { cleanup, render } from '@testing-library/react';
import { useRef } from 'react';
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

function Harness({ isNearBottom, rebindKey }: { isNearBottom: { current: boolean }; rebindKey: string }) {
  const containerRef = useRef<HTMLDivElement>(null);
  useChatAutoFollow(containerRef, isNearBottom, rebindKey);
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
  });

  it('pins to bottom when content grows or viewport shrinks while isNearBottom is true', () => {
    const isNearBottom = { current: true };
    const { container } = render(<Harness isNearBottom={isNearBottom} rebindKey="chat:s1:1" />);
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
    const { container } = render(<Harness isNearBottom={isNearBottom} rebindKey="chat:s1:1" />);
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
    const { container } = render(<Harness isNearBottom={isNearBottom} rebindKey="chat:s1:1" />);
    const scroller = container.querySelector('.session-tui-history') as HTMLElement;
    const observer = FakeResizeObserver.instances[0];

    setMetrics(scroller, 1200, 600, 600);
    observer.trigger();
    // Simulate a smooth scroll starting upward (dist > 0) while a cell shrinks.
    setMetrics(scroller, 1100, 600, 480);
    observer.trigger();
    expect(scroller.scrollTop).toBe(480);
  });

  it('attaches once containerRef mounts asynchronously (lazy AgentChatSection)', async () => {
    const isNearBottom = { current: true };
    function LazyHarness({ show }: { show: boolean }) {
      const containerRef = useRef<HTMLDivElement>(null);
      useChatAutoFollow(containerRef, isNearBottom, 'chat:s1:1');
      return show ? (
        <div ref={containerRef} className="session-tui-history">
          <div className="session-tui-history-content">messages</div>
        </div>
      ) : null;
    }

    const { container, rerender } = render(<LazyHarness show={false} />);
    expect(FakeResizeObserver.instances).toHaveLength(0);

    rerender(<LazyHarness show={true} />);
    await Promise.resolve();
    expect(FakeResizeObserver.instances).toHaveLength(1);

    const scroller = container.querySelector('.session-tui-history') as HTMLElement;
    setMetrics(scroller, 600, 600, 0);
    FakeResizeObserver.instances[0].trigger();
    setMetrics(scroller, 680, 600, 0);
    FakeResizeObserver.instances[0].trigger();
    expect(scroller.scrollTop).toBe(680);
  });

  it('disconnects on unmount and rebinds when rebindKey changes', () => {
    const isNearBottom = { current: true };
    const { rerender, unmount } = render(<Harness isNearBottom={isNearBottom} rebindKey="chat:s1:0" />);
    expect(FakeResizeObserver.instances).toHaveLength(1);
    const first = FakeResizeObserver.instances[0];

    rerender(<Harness isNearBottom={isNearBottom} rebindKey="chat:s2:1" />);
    expect(first.disconnected).toBe(true);
    expect(FakeResizeObserver.instances).toHaveLength(2);

    unmount();
    expect(FakeResizeObserver.instances[1].disconnected).toBe(true);
  });
});
