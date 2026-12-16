import { createContext, useContext } from "react";

/** A failed API call: the HTTP status, the server's `code` when it sent one, and its message. */
export class ApiError extends Error {
  constructor(readonly status: number, message: string, readonly code?: string) {
    super(message);
  }
}

export interface Api {
  /** JSON in, JSON out. Throws ApiError; a 401 also calls onUnauthorized first. */
  call<T>(method: string, path: string, body?: unknown): Promise<T>;
  /** A GET whose answer is a file (the export): the raw text. */
  text(path: string): Promise<string>;
  /** A POST of a raw text body (the import). */
  post<T>(path: string, text: string): Promise<T>;
}

interface Options { token: () => string | null; onUnauthorized: () => void; fetchFn?: typeof fetch }

async function failure(res: Response): Promise<ApiError> {
  const data = (await res.json().catch(() => null)) as { error?: string; code?: string } | null;
  return new ApiError(res.status, data?.error ?? `request failed (${res.status})`, data?.code);
}

/** The admin API client. The token goes in Authorization on every call; a 401 hands control to onUnauthorized (which clears it). */
export function createApi({ token, onUnauthorized, fetchFn = fetch }: Options): Api {
  const send = async (method: string, path: string, init: { body?: string; json?: boolean }): Promise<Response> => {
    const headers: Record<string, string> = { authorization: `Bearer ${token() ?? ""}` };
    if (init.json) headers["content-type"] = "application/json";
    const res = await fetchFn(path, { method, headers, body: init.body });
    if (res.status === 401) onUnauthorized();
    if (!res.ok) throw await failure(res);
    return res;
  };
  return {
    call: async <T,>(method: string, path: string, body?: unknown) => (await send(method, path, { body: body === undefined ? undefined : JSON.stringify(body), json: true })).json() as Promise<T>,
    text: async (path) => (await send("GET", path, {})).text(),
    post: async <T,>(path: string, text: string) => (await send("POST", path, { body: text })).json() as Promise<T>,
  };
}

export const ApiContext = createContext<Api | null>(null);

/** The API client of the signed-in session. */
export function useApi(): Api {
  const api = useContext(ApiContext);
  if (!api) throw new Error("useApi needs an ApiContext provider");
  return api;
}

/** Text for an error shown in the UI. */
export const errorText = (e: unknown): string => (e instanceof Error ? e.message : "something went wrong");
