import type {
  ButtonHTMLAttributes,
  InputHTMLAttributes,
  ReactNode,
  SelectHTMLAttributes,
} from 'react';

export function Card({ title, children }: { title?: string; children: ReactNode }) {
  return (
    <section className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm dark:border-slate-800 dark:bg-slate-900">
      {title && <h2 className="mb-3 text-sm font-medium text-slate-500">{title}</h2>}
      {children}
    </section>
  );
}

export function Field({
  label,
  ...input
}: { label: string } & InputHTMLAttributes<HTMLInputElement>) {
  return (
    <label className="block text-sm">
      <span className="mb-1 block font-medium">{label}</span>
      <input
        className="w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-base dark:border-slate-700 dark:bg-slate-950"
        {...input}
      />
    </label>
  );
}

export function Button({
  kind = 'primary',
  ...props
}: { kind?: 'primary' | 'quiet' } & ButtonHTMLAttributes<HTMLButtonElement>) {
  const style =
    kind === 'primary'
      ? 'bg-brand-700 text-white hover:bg-brand-800'
      : 'border border-slate-300 hover:bg-slate-100 dark:border-slate-700 dark:hover:bg-slate-800';
  return (
    <button
      type="button"
      className={`rounded-md px-3 py-2 text-sm font-medium whitespace-nowrap disabled:opacity-50 ${style}`}
      {...props}
    />
  );
}

export function ErrorText({ children }: { children: ReactNode }) {
  if (!children) return null;
  return (
    <p role="alert" className="text-sm text-red-700 dark:text-red-400">
      {children}
    </p>
  );
}

/** A narrow single-purpose page, used before anyone is signed in. */
export function CentredPage({ title, children }: { title: string; children: ReactNode }) {
  return (
    <main className="mx-auto flex min-h-dvh w-full max-w-sm flex-col justify-center gap-4 px-4 py-8">
      <img src="/icon.svg" alt="" className="h-10 w-10" />
      <h1 className="text-2xl font-semibold tracking-tight">{title}</h1>
      {children}
    </main>
  );
}

export const selectStyle =
  'rounded-md border border-slate-300 bg-white px-2 py-2 text-sm dark:border-slate-700 dark:bg-slate-950';

export function Select({
  label,
  children,
  ...select
}: { label: string } & SelectHTMLAttributes<HTMLSelectElement>) {
  return (
    <label className="block text-sm">
      <span className="mb-1 block font-medium">{label}</span>
      <select className={`w-full ${selectStyle}`} {...select}>
        {children}
      </select>
    </label>
  );
}
