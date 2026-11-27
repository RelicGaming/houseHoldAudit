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

/** The reply's data, or the server's reason as an error. */
async function readReply<T>(res: Response): Promise<T> {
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
}

/** The request, or a plain explanation when it never got there. */
async function reach(fetchFn: typeof fetch, url: string, init: RequestInit): Promise<Response> {
  try {
    return await fetchFn(url, init);
  } catch {
    throw new ApiError(
      0,
      'unreachable',
      'Can’t reach the server. Check your connection and try again.',
    );
  }
}

export type Method = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';

export function createApi(fetchFn: typeof fetch = (...args) => fetch(...args)) {
  return async function api<T = unknown>(method: Method, url: string, body?: object): Promise<T> {
    const res = await reach(fetchFn, url, {
      method,
      headers: {
        accept: 'application/json',
        ...(body ? { 'content-type': 'application/json' } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
    });
    return readReply<T>(res);
  };
}

export const api = createApi();

/** Sends a file as the whole request body; the server works out what it is. */
export function createUpload(fetchFn: typeof fetch = (...args) => fetch(...args)) {
  return async function upload(name: string, file: Blob) {
    const res = await reach(fetchFn, `/api/v1/attachments?${new URLSearchParams({ name })}`, {
      method: 'POST',
      headers: { accept: 'application/json', 'content-type': 'application/octet-stream' },
      body: file,
    });
    return readReply<{ attachment: { id: string } }>(res);
  };
}

export const upload = createUpload();
