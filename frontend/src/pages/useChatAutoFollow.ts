import { useEffect, type RefObject } from 'react';

/**
 * Follows the chat's own bottom rule (`isNearBottomRef`): while the member is at
 * the bottom, keeps the scroll container pinned when content grows asynchronously
 * (lazy cards, draft footers, images, late layout) or the container shrinks
 * (e.g. InflightBar appearing). Never moves when the member has scrolled up and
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

    const attach = () => {
      const container = containerRef.current;
      if (!container) return false;
      const content = container.querySelector<HTMLElement>('.session-tui-history-content') ?? container.firstElementChild;
      if (!content) return false;

      let lastScrollHeight = container.scrollHeight;
      let lastClientHeight = container.clientHeight;
      resizeObserver = new ResizeObserver(() => {
        const nextScrollHeight = container.scrollHeight;
        const nextClientHeight = container.clientHeight;
        const grew = nextScrollHeight > lastScrollHeight || nextClientHeight < lastClientHeight;
        lastScrollHeight = nextScrollHeight;
        lastClientHeight = nextClientHeight;
        if (!grew || !isNearBottomRef.current) return;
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
    };
  }, [containerRef, isNearBottomRef, rebindKey]);
}
