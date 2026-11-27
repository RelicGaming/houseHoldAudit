/** What the notes panel works out, kept apart from the markup. */

export interface Note {
  id: string;
  parentNoteId: string | null;
  authorUserId: string;
  kind: 'comment' | 'question' | 'condition' | 'change_request';
  body: string;
  resolution: 'open' | 'resolved' | 'wont_do' | null;
  edited: boolean;
  retracted: boolean;
  createdAt: string;
}

export function threadNotes<T extends { id: string; parentNoteId: string | null }>(notes: T[]) {
  return notes
    .filter((n) => !n.parentNoteId)
    .map((note) => ({ note, replies: notes.filter((n) => n.parentNoteId === note.id) }));
}

type Standing = Pick<Note, 'kind' | 'resolution' | 'retracted' | 'authorUserId'>;

const RESOLUTIONS = { open: 'open', resolved: 'resolved', wont_do: 'won’t do' };
const KINDS = {
  comment: 'Comment',
  question: 'Question',
  condition: 'Condition',
  change_request: 'Change request',
};

export function noteStatus(note: Omit<Standing, 'authorUserId'>): string {
  if (note.retracted) return 'Taken back';
  return note.resolution
    ? `${KINDS[note.kind]} · ${RESOLUTIONS[note.resolution]}`
    : KINDS[note.kind];
}

export type NoteAction = 'resolve' | 'reopen' | 'edit' | 'retract';

export function noteActions(note: Standing, me: { id: string; role: string }): NoteAction[] {
  if (note.retracted) return [];
  const mine = note.authorUserId === me.id;
  const actions: NoteAction[] = [];
  if (note.resolution === 'open') actions.push('resolve');
  else if (note.resolution) actions.push('reopen');
  if (mine) actions.push('edit');
  if (mine || me.role === 'admin') actions.push('retract');
  return actions;
}
