/** Comments and questions on one entry or bill. */
import { useState } from 'react';
import { formatDateTimeAU } from '@hha/shared';
import type { Member } from '../money-logic.js';
import {
  kindsFor,
  noteActions,
  noteStatus,
  threadNotes,
  type Note,
  type NoteAction,
} from '../notes-logic.js';
import type { User } from '../screens.js';
import { Button, ErrorText, Field, Select } from '../ui.js';
import { useAction, useLoad, type Api } from '../use-load.js';
import { field, useSubmit } from '../use-submit.js';

export interface NoteContext {
  api: Api;
  me: User;
  members: Member[];
  timezone: string;
}

const LABELS: Record<NoteAction, string> = {
  resolve: 'Resolve',
  reopen: 'Reopen',
  edit: 'Edit',
  retract: 'Take back',
};

function NoteForm(props: {
  context: NoteContext;
  on: string;
  parentNoteId?: string;
  onDone: () => void;
}) {
  const { error, busy, onSubmit } = useSubmit(async (form) => {
    await props.context.api('POST', '/api/v1/notes', {
      on: props.on,
      kind: props.parentNoteId ? 'comment' : field(form, 'kind'),
      body: field(form, 'body'),
      parentNoteId: props.parentNoteId ?? null,
    });
    form.reset();
    props.onDone();
  });
  return (
    <form onSubmit={onSubmit} className="flex flex-wrap items-end gap-2">
      {!props.parentNoteId && (
        <Select label="Kind" name="kind">
          {Object.entries(kindsFor(props.on)).map(([value, label]) => (
            <option key={value} value={value}>
              {label}
            </option>
          ))}
        </Select>
      )}
      <Field label={props.parentNoteId ? 'Reply' : 'Note'} name="body" required maxLength={5000} />
      <Button type="submit" kind="quiet" disabled={busy}>
        {props.parentNoteId ? 'Send reply' : 'Add note'}
      </Button>
      <ErrorText>{error}</ErrorText>
    </form>
  );
}

function OneNote(props: { context: NoteContext; note: Note; reload: () => void }) {
  const { context, note, reload } = props;
  const { api, me, members, timezone } = context;
  const { error, act } = useAction(reload);
  const author = members.find((m) => m.id === note.authorUserId)?.displayName ?? 'Someone';
  const url = `/api/v1/notes/${note.id}`;
  const run = (action: NoteAction) => {
    if (action === 'edit') {
      const body = window.prompt('Your note', note.body);
      if (body) act(() => api('PATCH', url, { body }));
    } else if (action !== 'retract' || window.confirm('Take this note back?')) {
      act(() => api('POST', `${url}/${action}`, {}));
    }
  };
  return (
    <div className="space-y-1">
      <p>
        <span className="font-medium">{author}</span>{' '}
        <span className="text-muted">
          {noteStatus(note)} · {formatDateTimeAU(note.createdAt, timezone)}
          {note.edited ? ' · edited' : ''}
        </span>
      </p>
      {!note.retracted && <p className="text-sm whitespace-pre-wrap">{note.body}</p>}
      <div className="flex gap-3">
        {noteActions(note, me).map((action) => (
          <button key={action} type="button" className="underline" onClick={() => run(action)}>
            {LABELS[action]}
          </button>
        ))}
      </div>
      <ErrorText>{error}</ErrorText>
    </div>
  );
}

/** `on` is "entry:<id>" or "bill:<id>". */
export function Notes(props: { context: NoteContext; on: string; onChange?: () => void }) {
  const { context, on } = props;
  const list = useLoad<{ notes: Note[] }>(context.api, `/api/v1/notes?on=${on}`);
  const { data, error } = list;
  // The pins above a project follow what happens here.
  const reload = () => {
    list.reload();
    props.onChange?.();
  };
  const [replyingTo, setReplyingTo] = useState<string | null>(null);
  return (
    <div className="space-y-3 rounded-md bg-slate-100 p-3 text-xs dark:bg-slate-800">
      <ErrorText>{error}</ErrorText>
      {data?.notes.length === 0 && <p>No notes yet.</p>}
      {threadNotes(data?.notes ?? []).map(({ note, replies }) => (
        <div key={note.id} className="space-y-2">
          <OneNote context={context} note={note} reload={reload} />
          <div className="ml-4 space-y-2 border-l border-slate-300 pl-3 dark:border-slate-700">
            {replies.map((reply) => (
              <OneNote key={reply.id} context={context} note={reply} reload={reload} />
            ))}
            {replyingTo === note.id ? (
              <NoteForm
                context={context}
                on={on}
                parentNoteId={note.id}
                onDone={() => {
                  setReplyingTo(null);
                  reload();
                }}
              />
            ) : (
              <button type="button" className="underline" onClick={() => setReplyingTo(note.id)}>
                Reply
              </button>
            )}
          </div>
        </div>
      ))}
      <NoteForm context={context} on={on} onDone={reload} />
    </div>
  );
}
