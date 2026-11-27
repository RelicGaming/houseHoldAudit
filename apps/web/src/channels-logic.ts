/** What the notification settings work out, kept apart from the markup. */

export interface Channel {
  id: string;
  type: 'ntfy' | 'home_assistant';
  name: string;
  userId: string | null;
  enabled: boolean;
  target: string;
}

export const CHANNEL_TYPES = { ntfy: 'ntfy', home_assistant: 'Home Assistant' };

export const EVENT_LABELS = {
  vote_needed: 'A vote needs you',
  vote_decided: 'A vote is decided',
  bill_due: 'A bill is due soon',
  bill_overdue: 'A bill is overdue',
  note_question: 'Someone asks a question',
  note_change_request: 'Someone asks for a change',
  chain_verify_failed: 'The audit log does not check out',
};

export interface Pref {
  event: keyof typeof EVENT_LABELS;
  inApp: boolean;
  ntfy: boolean;
  homeAssistant: boolean;
}

type Typed = Record<
  'type' | 'name' | 'userId' | 'serverUrl' | 'topic' | 'token' | 'webhookId',
  string
>;

export function channelBody(typed: Typed) {
  const shared = {
    type: typed.type,
    name: typed.name.trim(),
    userId: typed.userId || null,
    serverUrl: typed.serverUrl.trim(),
  };
  if (typed.type === 'home_assistant') return { ...shared, webhookId: typed.webhookId.trim() };
  const token = typed.token.trim();
  return { ...shared, topic: typed.topic.trim(), ...(token ? { token } : {}) };
}

export const whoFor = (
  userId: string | null,
  people: { id: string; displayName: string }[],
): string =>
  userId === null ? 'Everyone' : (people.find((p) => p.id === userId)?.displayName ?? 'Someone');

export const withChoice = (
  prefs: Pref[],
  event: Pref['event'],
  where: 'inApp' | 'ntfy' | 'homeAssistant',
  on: boolean,
): Pref[] => prefs.map((p) => (p.event === event ? { ...p, [where]: on } : p));
