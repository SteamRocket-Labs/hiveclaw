import { useEffect, type RefObject } from 'react';

/**
 * Heuristic window (ms) after a pointer/key interaction inside the scroll container
 * during which growth is treated as the member's own expansion (e.g. opening 完整设定
 * or 做了 N 步) rather than an incoming assistant update. Replaceable once interactive
 * disclosures emit an explicit user-expansion signal (or incoming arrivals signal follow).
 */
const USER_INTERACTION_SUPPRESS_MS = 800;

/**
 * Follows the chat's own bottom rule (`isNearBottomRef`): while the member is at
 * the bottom, keeps the scroll container pinned when content grows asynchronously
 * (lazy cards, draft footers, images, late layout) or the container shrinks
 * (e.g. InflightBar appearing). Never moves when the member has scrolled up,
 * never undoes the member's own tap/key expansion inside the conversation, and
 * ignores height reductions or initial observation so smooth scrolls are undisturbed.
 */
export function useChatAutoFollow(
  containerRef: RefObject<HTMLDivElement | null>,
  isNearBottomRef: RefObject<boolean>,
  rebindKey: string,
): void {
  useEffect(() => {
    if (typeof ResizeObserver === 'undefined') return undefined;
    let resizeObserver: ResizeObserver | null = null;
    let mountObserver: MutationObserver | null = null;
    let detachListeners: (() => void) | null = null;

    const attach = () => {
      const container = containerRef.current;
      if (!container) return false;
      const content = container.querySelector<HTMLElement>('.session-tui-history-content') ?? container.firstElementChild;
      if (!content) return false;

      let lastScrollHeight = container.scrollHeight;
      let lastClientHeight = container.clientHeight;
      let lastUserInteractionAt = -Infinity;
      const noteUserInteraction = () => {
        lastUserInteractionAt = Date.now();
      };
      container.addEventListener('pointerdown', noteUserInteraction, { passive: true });
      container.addEventListener('keydown', noteUserInteraction, { passive: true });
      detachListeners = () => {
        container.removeEventListener('pointerdown', noteUserInteraction);
        container.removeEventListener('keydown', noteUserInteraction);
      };

      resizeObserver = new ResizeObserver(() => {
        const nextScrollHeight = container.scrollHeight;
        const nextClientHeight = container.clientHeight;
        const grew = nextScrollHeight > lastScrollHeight || nextClientHeight < lastClientHeight;
        lastScrollHeight = nextScrollHeight;
        lastClientHeight = nextClientHeight;
        if (!grew || !isNearBottomRef.current) return;
        if (Date.now() - lastUserInteractionAt < USER_INTERACTION_SUPPRESS_MS) return;
        if (nextScrollHeight - container.scrollTop - nextClientHeight > 1) {
          container.scrollTop = nextScrollHeight;
        }
      });
      resizeObserver.observe(content);
      resizeObserver.observe(container);
      return true;
    };

    // AgentChatSection is lazy-loaded, so containerRef.current may mount after this effect runs.
    if (!attach() && typeof MutationObserver !== 'undefined' && document.body) {
      mountObserver = new MutationObserver(() => {
        if (attach()) {
          mountObserver?.disconnect();
          mountObserver = null;
        }
      });
      mountObserver.observe(document.body, { childList: true, subtree: true });
    }

    return () => {
      mountObserver?.disconnect();
      resizeObserver?.disconnect();
      detachListeners?.();
    };
  }, [containerRef, isNearBottomRef, rebindKey]);
}
