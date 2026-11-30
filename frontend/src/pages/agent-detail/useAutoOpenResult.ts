import { useEffect, useRef } from 'react';

import type { AgentChatMessage, ChatArtifactPart } from './chatRuntime';
import { getArtifactOpenMode, isUserFacingDeliveryArtifact } from './artifactPresentation';

/**
 * Only where the canvas docks beside the conversation (v3Cards.css floats it over the conversation at 1180 px and
 * below): on a phone or a narrow window it never opens by itself, tapping the result card opens it (design RESULT §7).
 */
export const DESKTOP_QUERY = '(min-width: 1181px)';

export function artifactKey(artifact: Pick<ChatArtifactPart, 'id' | 'path' | 'snapshotHash'>): string {
  return `${artifact.id || artifact.path}:${artifact.snapshotHash || ''}`;
}

/** The newest result the colleague delivered: the last artifact of the latest assistant message that has any. */
export function latestResultArtifact(messages: AgentChatMessage[]): ChatArtifactPart | null {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index];
    if (message.role !== 'assistant' || !message.artifacts?.length) continue;
    const delivered = message.artifacts.filter((artifact) => artifact.path && artifact.source !== 'human_input'
      && isUserFacingDeliveryArtifact(artifact, 'assistant'));
    if (delivered.length) return delivered[delivered.length - 1];
  }
  return null;
}

const closedStorageKey = (sessionId: string) => `hc-v3-canvas-closed:${sessionId}`;

function readClosed(sessionId: string): string[] {
  try {
    const parsed = JSON.parse(sessionStorage.getItem(closedStorageKey(sessionId)) || '[]');
    return Array.isArray(parsed) ? parsed.filter((value): value is string => typeof value === 'string') : [];
  } catch { return []; }
}

/** The member closed the canvas for this result: leave it closed when they come back to the conversation. */
export function rememberCanvasClosed(sessionId: string | null, artifact: ChatArtifactPart): void {
  if (!sessionId) return;
  try {
    const closed = new Set(readClosed(sessionId));
    closed.add(artifactKey(artifact));
    sessionStorage.setItem(closedStorageKey(sessionId), JSON.stringify([...closed].slice(-20)));
  } catch { /* a full or blocked storage only means the canvas may reopen once */ }
}

/**
 * Opens the canvas by itself when a result appears while the member is in the conversation,
 * unless they closed it. A result already there when they open the conversation is history:
 * it stays a card until tapped (controller decision 11-29, like other canvas products).
 */
export function useAutoOpenResult({ enabled, sessionId, messages, openArtifact, authorityKey = '' }: {
  enabled: boolean;
  sessionId: string | null;
  /** The preview is cleared when the reading authority changes; the same result must then open again. */
  authorityKey?: string;
  messages: AgentChatMessage[];
  openArtifact: (artifact: ChatArtifactPart) => unknown;
}): void {
  const handled = useRef<string | null>(null);
  // The latest openArtifact, so a changed callback identity alone never reopens the canvas.
  const open = useRef(openArtifact);
  open.current = openArtifact;
  const newest = enabled ? latestResultArtifact(messages) : null;
  // The newest result when this conversation was first shown with its messages loaded.
  const seen = useRef<{ sessionId: string; key: string | null } | null>(null);
  if (enabled && sessionId && seen.current?.sessionId !== sessionId) {
    seen.current = { sessionId, key: newest ? artifactKey(newest) : null };
  }
  const latest = newest && seen.current?.key !== artifactKey(newest) ? newest : null;
  const key = latest && sessionId ? `${sessionId}:${artifactKey(latest)}:${authorityKey}` : null;
  useEffect(() => {
    if (!latest || !key || !sessionId || handled.current === key) return undefined;
    if (typeof window.matchMedia !== 'function' || !window.matchMedia(DESKTOP_QUERY).matches) return undefined;
    handled.current = key;
    // openArtifact downloads a file that has no preview (a zip, a binary): never let opening a conversation do that.
    if (getArtifactOpenMode(latest) !== 'inspector_preview') return undefined;
    if (readClosed(sessionId).includes(artifactKey(latest))) return undefined;
    void open.current(latest);
    // Forget the result when this effect is torn down: a StrictMode remount (or coming back to the
    // conversation) runs it again, and the preview request of the torn-down run was dropped with it.
    return () => { handled.current = null; };
    // `latest` is derived from `key`; a new message array with the same result must not reopen it.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, sessionId]);
}
