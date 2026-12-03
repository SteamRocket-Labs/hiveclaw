import { createContext, useContext } from 'react';

/**
 * One colleague's conversation that is running or waiting for the member (from the sidebar read), or one task the open conversation
 * handed to a colleague and that is still in hand (`taskId` set, no `sessionId`: the colleague's own session is not the member's).
 */
export interface InflightItem {
  agentId: string;
  agentName: string;
  isAssistant: boolean;
  sessionId: string;
  taskId?: string;
  /** A handed-off task's colleague session; the sidebar row for that session is this task, not another item. */
  childSessionId?: string | null;
  state: 'running' | 'waiting';
  preview: string | null;
  lastMessageAt: string | null;
}

export interface InflightSummary {
  running: number;
  waiting: number;
  /** Waiting items first, then running ones. */
  items: InflightItem[];
}

export interface ShellContextValue {
  /**
   * What the leading control of the conversation header does:
   * - 'list': phones, back to the colleague list;
   * - 'menu': one colleague and no sidebar, opens the side panel (资料, 新同事, 设置 live there);
   * - null: nothing to open.
   */
  rosterEntry: 'list' | 'menu' | null;
  /** Opens the list / panel. Pass the control that asked, so focus can go back to it when the panel closes. */
  openRoster: (opener?: HTMLElement | null) => void;
  inflight: InflightSummary;
}

/** Provided by Layout. Null when a conversation part is mounted on its own (unit tests). */
export const ShellContext = createContext<ShellContextValue | null>(null);

export function useShell(): ShellContextValue | null {
  return useContext(ShellContext);
}
