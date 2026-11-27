import { useCallback, useEffect, useState } from 'react';
import type { createApi } from './api.js';

export type Api = ReturnType<typeof createApi>;

/** Fetches `url` (nothing while it is null) and again whenever `reload` is called. */
export function useLoad<T>(api: Api, url: string | null) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [version, setVersion] = useState(0);
  useEffect(() => {
    if (!url) return;
    let current = true;
    api<T>('GET', url)
      .then((res) => {
        if (!current) return;
        setData(res);
        setError(null);
      })
      .catch((e: Error) => current && setError(e.message));
    return () => {
      current = false;
    };
  }, [api, url, version]);
  const reload = useCallback(() => setVersion((v) => v + 1), []);
  return { data, error, reload };
}

/** Runs a button's action, reloading after it and keeping whatever goes wrong. */
export function useAction(reload: () => void) {
  const [error, setError] = useState<string | null>(null);
  const act = (action: () => Promise<unknown>) => {
    setError(null);
    action()
      .then(reload)
      .catch((e: Error) => setError(e.message));
  };
  return { error, act };
}
