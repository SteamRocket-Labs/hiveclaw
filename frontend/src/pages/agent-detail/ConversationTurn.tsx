import React from 'react';

import Avatar from '../../components/ui/Avatar';
import type { AvatarTone } from '../../components/ui/Avatar';

/** One colleague (or one person, in a shared conversation) speaking: a face, a
 * name and a time once, then everything they said in this turn — the process
 * line, the answer, the cards. The column is 44rem wide like the user's side. */
export interface ConversationTurnProps {
  id: string;
  name: string;
  tone?: AvatarTone;
  /** A human, not a colleague: plain disc, no gradient. */
  person?: boolean;
  time?: string;
  children: React.ReactNode;
}

export function ConversationTurn({ id, name, tone, person, time, children }: ConversationTurnProps) {
  return (
    <div className="v3-turn" data-testid="conversation-turn">
      <Avatar id={id} name={name} tone={tone} person={person} />
      <div className="v3-turn-body">
        <div className="v3-turn-head">
          <b className="session-tui-message-sender">{name}</b>
          {time ? <span className="v3-turn-time">{time}</span> : null}
        </div>
        {children}
      </div>
    </div>
  );
}

interface TurnMessage {
  role?: string;
  sender_name?: string | null;
  id?: string | number | null;
  timestamp?: string | null;
}

/** Groups consecutive rows by speaker: `join` adds a row to the open turn (a
 * new speaker closes it first), `flush` pushes the open turn into `nodes`. */
export function createTurnGrouper(
  nodes: React.ReactNode[],
  colleague: { id: string; name: string; tone?: AvatarTone },
) {
  let turn: { key: string; time: string; children: React.ReactNode[]; person?: { id: string; name: string } } | null = null;
  const flush = () => {
    if (turn && turn.children.some(Boolean)) {
      nodes.push(
        <ConversationTurn
          key={turn.key}
          id={turn.person?.id || colleague.id}
          name={turn.person?.name || colleague.name}
          tone={turn.person ? undefined : colleague.tone}
          person={Boolean(turn.person)}
          time={turn.time}
        >
          {turn.children}
        </ConversationTurn>,
      );
    }
    turn = null;
  };
  const join = (key: string, child: React.ReactNode, message?: TurnMessage) => {
    const peer = message && message.role !== 'assistant'
      ? { id: String(message.sender_name || message.id || key), name: String(message.sender_name || '') } : undefined;
    if (turn && Boolean(turn.person) !== Boolean(peer)) flush();
    if (!turn) turn = { key: `turn:${key}`, time: '', children: [], person: peer };
    turn.children.push(child);
    if (message?.timestamp) turn.time = formatMessageTime(message.timestamp);
  };
  return { join, flush };
}

/** "09:19" today, "周三 09:19" within a week, "11月3日 09:19" before. */
export function formatMessageTime(timestamp?: string): string {
  if (!timestamp) return '';
  const date = new Date(timestamp);
  if (Number.isNaN(date.getTime())) return '';
  const now = new Date();
  const clock = date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hour12: false });
  if (date.toDateString() === now.toDateString()) return clock;
  if (now.getTime() - date.getTime() < 7 * 86400000) {
    return `${date.toLocaleDateString([], { weekday: 'short' })} ${clock}`;
  }
  return `${date.toLocaleDateString([], { month: 'short', day: 'numeric' })} ${clock}`;
}
