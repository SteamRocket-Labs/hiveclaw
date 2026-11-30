import { useEffect, useRef, type RefObject } from 'react';

/**
 * Heuristic window (ms) after a pointer/key interaction inside the scroll container
 * during which growth is treated as the member's own expansion (e.g. opening 完整设定
 * or 做了 N 步) rather than an incoming assistant update. Replaceable once interactive
 * disclosures emit an explicit user-expansion signal (or incoming arrivals signal follow).
 */
const USER_INTERACTION_SUPPRESS_MS = 800;

/**
 * Returns a stable `RefObject<HTMLDivElement | null>` whose `.current` setter acts as
 * a callback ref: whenever React mounts `<div ref={chatContainerRef}>` it attaches a
 * `ResizeObserver` and passive interaction listeners directly to that element, and
 * whenever it unmounts (or remounts under the same session) it detaches and reattaches
 * cleanly. Watches nothing on non-chat tabs (no `MutationObserver` on `document.body`)
 * while keeping `chatContainerRef.current` working for every existing reader.
 */
export function useChatAutoFollow(
  isNearBottomRef: RefObject<boolean>,
): RefObject<HTMLDivElement | null> {
  const isNearBottomLatestRef = useRef(isNearBottomRef);
  isNearBottomLatestRef.current = isNearBottomRef;

  const stateRef = useRef<{
    node: HTMLDivElement | null;
    detach: (() => void) | null;
    bind: (container: HTMLDivElement | null) => void;
    refObject: RefObject<HTMLDivElement | null>;
  } | null>(null);

  if (!stateRef.current) {
    const detachCurrent = () => {
      stateRef.current?.detach?.();
      if (stateRef.current) stateRef.current.detach = null;
    };

    const bind = (container: HTMLDivElement | null) => {
      if (!stateRef.current) return;
      if (container === stateRef.current.node && (container === null || stateRef.current.detach !== null)) {
        return;
      }
      detachCurrent();
      stateRef.current.node = container;
      if (!container || typeof ResizeObserver === 'undefined') return;
      const content = container.querySelector<HTMLElement>('.session-tui-history-content') ?? container.firstElementChild;
      if (!content) return;

      let lastScrollHeight = container.scrollHeight;
      let lastClientHeight = container.clientHeight;
      let lastUserInteractionAt = -Infinity;
      const noteUserInteraction = () => {
        lastUserInteractionAt = Date.now();
      };
      container.addEventListener('pointerdown', noteUserInteraction, { passive: true });
      container.addEventListener('keydown', noteUserInteraction, { passive: true });

      const resizeObserver = new ResizeObserver(() => {
        const nextScrollHeight = container.scrollHeight;
        const nextClientHeight = container.clientHeight;
        const grew = nextScrollHeight > lastScrollHeight || nextClientHeight < lastClientHeight;
        lastScrollHeight = nextScrollHeight;
        lastClientHeight = nextClientHeight;
        if (!grew || !isNearBottomLatestRef.current.current) return;
        if (Date.now() - lastUserInteractionAt < USER_INTERACTION_SUPPRESS_MS) return;
        if (nextScrollHeight - container.scrollTop - nextClientHeight > 1) {
          container.scrollTop = nextScrollHeight;
        }
      });
      resizeObserver.observe(content);
      resizeObserver.observe(container);

      stateRef.current.detach = () => {
        resizeObserver.disconnect();
        container.removeEventListener('pointerdown', noteUserInteraction);
        container.removeEventListener('keydown', noteUserInteraction);
      };
    };

    const refObject = {} as { current: HTMLDivElement | null };
    Object.defineProperty(refObject, 'current', {
      enumerable: true,
      configurable: true,
      get: () => stateRef.current?.node ?? null,
      set: (node: HTMLDivElement | null) => bind(node),
    });

    stateRef.current = { node: null, detach: null, bind, refObject };
  }

  useEffect(() => {
    const state = stateRef.current;
    if (state?.node && !state.detach) {
      state.bind(state.node);
    }
    return () => {
      stateRef.current?.detach?.();
      if (stateRef.current) stateRef.current.detach = null;
    };
  }, []);

  return stateRef.current.refObject;
}
