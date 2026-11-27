/** The form for a new project, or for changing one. */
import type { Category } from '../accounts-logic.js';
import type { Member } from '../money-logic.js';
import { projectRequest, type Project } from '../projects-logic.js';
import { Button, ErrorText, Field, Select, selectStyle } from '../ui.js';
import { field, useSubmit } from '../use-submit.js';

export function ProjectForm(props: {
  categories: Category[];
  members: Member[];
  meId: string;
  initial?: Project;
  submitLabel: string;
  onSubmit: (body: Record<string, unknown>) => Promise<unknown>;
  onCancel?: () => void;
}) {
  const { initial } = props;
  const { error, busy, onSubmit } = useSubmit(async (form) => {
    const request = projectRequest({
      title: field(form, 'title'),
      categoryId: field(form, 'categoryId'),
      description: field(form, 'description'),
      estimate: field(form, 'estimate'),
      targetStart: field(form, 'targetStart'),
      targetEnd: field(form, 'targetEnd'),
      priority: field(form, 'priority'),
      ownerUserId: field(form, 'ownerUserId'),
    });
    if (!request.body) throw new Error(request.problem);
    await props.onSubmit(request.body);
    if (!initial) form.reset();
  });
  const estimate = initial?.estimatedCostCents;

  return (
    <form onSubmit={onSubmit} className="grid max-w-2xl gap-3 sm:grid-cols-2">
      <Field label="Project" name="title" defaultValue={initial?.title} required maxLength={200} />
      <Select label="Category" name="categoryId" defaultValue={initial?.categoryId ?? ''}>
        <option value="">None</option>
        {props.categories
          .filter((c) => c.appliesTo === 'project' && (!c.archived || c.id === initial?.categoryId))
          .map((c) => (
            <option key={c.id} value={c.id}>
              {c.name}
            </option>
          ))}
      </Select>
      <label className="block text-sm sm:col-span-2">
        <span className="mb-1 block font-medium">Scope</span>
        <textarea
          name="description"
          rows={4}
          maxLength={20000}
          defaultValue={initial?.description}
          className={`w-full ${selectStyle}`}
        />
      </label>
      <Field
        label="Estimated cost (optional)"
        name="estimate"
        inputMode="decimal"
        defaultValue={
          estimate === null || estimate === undefined ? '' : (estimate / 100).toFixed(2)
        }
      />
      <Select label="Priority" name="priority" defaultValue={initial?.priority ?? 'normal'}>
        <option value="low">Low</option>
        <option value="normal">Normal</option>
        <option value="high">High</option>
      </Select>
      <Field
        label="Start (optional)"
        name="targetStart"
        type="date"
        defaultValue={initial?.targetStart ?? ''}
      />
      <Field
        label="Finish by (optional)"
        name="targetEnd"
        type="date"
        defaultValue={initial?.targetEnd ?? ''}
      />
      <Select
        label="Driven by"
        name="ownerUserId"
        defaultValue={initial?.ownerUserId ?? props.meId}
      >
        {props.members
          .filter((m) => m.active || m.id === initial?.ownerUserId)
          .map((m) => (
            <option key={m.id} value={m.id}>
              {m.displayName}
            </option>
          ))}
      </Select>
      <div className="space-y-2 sm:col-span-2">
        <ErrorText>{error}</ErrorText>
        <div className="flex gap-2">
          <Button type="submit" disabled={busy}>
            {props.submitLabel}
          </Button>
          {props.onCancel && (
            <Button kind="quiet" onClick={props.onCancel}>
              Cancel
            </Button>
          )}
        </div>
      </div>
    </form>
  );
}
