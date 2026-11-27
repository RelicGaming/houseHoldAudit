/** The one way the web app calls the server. */
export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

export type Method = 'GET' | 'POST' | 'PATCH' | 'DELETE';

export function createApi(fetchFn: typeof fetch = (...args) => fetch(...args)) {
  return async function api<T = unknown>(method: Method, url: string, body?: object): Promise<T> {
    const res = await fetchFn(url, {
      method,
      headers: {
        accept: 'application/json',
        ...(body ? { 'content-type': 'application/json' } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
    });
    const text = await res.text();
    let data: unknown = null;
    try {
      data = text ? JSON.parse(text) : null;
    } catch {
      // Not from our server (a proxy's error page, say); the status says enough.
    }
    if (!res.ok) {
      const problem = data as { error?: string; message?: string } | null;
      throw new ApiError(
        res.status,
        problem?.error ?? 'request_failed',
        problem?.message ?? `The server answered HTTP ${res.status}`,
      );
    }
    return data as T;
  };
}

export const api = createApi();
