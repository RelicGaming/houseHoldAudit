/** What people can be told about. */
export const EVENTS = [
  'vote_needed',
  'vote_decided',
  'bill_due',
  'bill_overdue',
  'note_question',
  'note_change_request',
  'chain_verify_failed',
] as const;
export type NotificationEvent = (typeof EVENTS)[number];
