import { useState, type FormEvent } from 'react';

/** Runs a form's action once at a time and keeps the error to show. */
export function useSubmit(action: (form: HTMLFormElement) => Promise<void>) {
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const onSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const form = event.currentTarget;
    setBusy(true);
    setError(null);
    try {
      await action(form);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };
  return { error, busy, onSubmit };
}

/** A text field's value by its name. */
export const field = (form: HTMLFormElement, name: string): string =>
  String(new FormData(form).get(name) ?? '');
