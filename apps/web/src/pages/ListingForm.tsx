/** Adding or correcting a listing. */
import {
  BODY_CORP_LABELS,
  listingBody,
  toTyped,
  type Saved,
  type Typed,
} from '../listings-logic.js';
import { Button, ErrorText, Field, Select } from '../ui.js';
import { field, useSubmit } from '../use-submit.js';

function Area({ label, name, value }: { label: string; name: string; value: string }) {
  return (
    <label className="block text-sm sm:col-span-2">
      <span className="mb-1 block font-medium">{label}</span>
      <textarea
        name={name}
        defaultValue={value}
        rows={4}
        className="w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-base dark:border-slate-700 dark:bg-slate-950"
      />
    </label>
  );
}

export function ListingForm(props: {
  initial?: Saved;
  submitLabel: string;
  onSubmit: (body: ReturnType<typeof listingBody>) => Promise<void>;
  onCancel?: () => void;
}) {
  const typed = toTyped(props.initial ?? {});
  const { error, busy, onSubmit } = useSubmit(async (form) => {
    const read = Object.fromEntries(
      Object.keys(typed).map((key) => [key, field(form, key)]),
    ) as Typed;
    await props.onSubmit(listingBody(read));
  });
  const input = (name: keyof Typed, label: string, extra: object = {}) => (
    <Field label={label} name={name} defaultValue={typed[name]} {...extra} />
  );
  return (
    <form onSubmit={onSubmit} className="grid gap-3 sm:grid-cols-2">
      {input('address', 'Address', { required: true, maxLength: 300 })}
      {input('url', 'Link to the listing', { type: 'url', maxLength: 2000 })}
      {input('priceText', 'Price as listed', { maxLength: 200, placeholder: 'Offers over $850k' })}
      {input('price', 'Price figure ($) for repayments', { inputMode: 'decimal' })}
      {input('bedrooms', 'Bedrooms', { inputMode: 'numeric' })}
      {input('bathrooms', 'Bathrooms', { inputMode: 'numeric' })}
      {input('carSpaces', 'Car spaces', { inputMode: 'numeric' })}
      {input('landSizeM2', 'Land size (m²)', { inputMode: 'numeric' })}
      {input('propertyType', 'Property type', { maxLength: 100, placeholder: 'House' })}
      {input('agent', 'Agent', { maxLength: 300 })}
      {input('inspections', 'Inspections or auction', { maxLength: 1000 })}
      {input('bodyCorp', 'Body corp fee ($), if there is one', { inputMode: 'decimal' })}
      <Select label="Body corp charged" name="bodyCorpPeriod" defaultValue={typed.bodyCorpPeriod}>
        {Object.entries(BODY_CORP_LABELS).map(([value, { choice }]) => (
          <option key={value} value={value}>
            {choice}
          </option>
        ))}
      </Select>
      <div className="sm:col-span-2">
        {input('bodyCorpText', 'What the listing says about body corp', { maxLength: 500 })}
      </div>
      <Area label="Description" name="description" value={typed.description} />
      <Area label="Features (one per line)" name="features" value={typed.features} />
      <Area label="Photo links (one per line, https)" name="photos" value={typed.photos} />
      <div className="flex flex-wrap items-center gap-2 sm:col-span-2">
        <Button type="submit" disabled={busy}>
          {props.submitLabel}
        </Button>
        {props.onCancel && (
          <Button kind="quiet" onClick={props.onCancel}>
            Cancel
          </Button>
        )}
        <ErrorText>{error}</ErrorText>
      </div>
    </form>
  );
}
