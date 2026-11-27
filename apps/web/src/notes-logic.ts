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
  taskId: string | null;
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

/** The kinds that may be added to this target ("<type>:<id>"). */
export function kindsFor(on: string): Partial<typeof KINDS> {
  if (on.startsWith('project:') || on.startsWith('task:')) return KINDS;
  return { comment: KINDS.comment, question: KINDS.question };
}

/** "2 questions · 1 change request open", or null when nothing is. */
export function pinnedSummary(open: { kind: Note['kind'] }[]): string | null {
  const parts = (Object.keys(KINDS) as Note['kind'][]).flatMap((kind) => {
    const count = open.filter((n) => n.kind === kind).length;
    const word = KINDS[kind].toLowerCase();
    return count ? [`${count} ${word}${count === 1 ? '' : 's'}`] : [];
  });
  return parts.length ? `${parts.join(' · ')} open` : null;
}

/** The Notes button, saying what is behind it. */
export function notesLabel(counts: { total: number; open: number } | undefined): string {
  if (!counts?.total) return 'Notes';
  const open = counts.open ? `, ${counts.open} open` : '';
  return `Notes (${counts.total}${open})`;
}
