import { useEffect, useSyncExternalStore } from "react";
import type { AuthView } from "../../claude/claude.auth.types.ts";
import { call, ManagersApiError } from "./managers.client.ts";
import { createRetry, isPassing } from "./read.retry.ts";

// Client of /api/claude/auth*: sign-in state and the browser login. The server never returns a credential or the e-mail.

export const LOGIN_POLL_MS = 2000;
const PATH = "/api/claude/auth";

export const getAuth = () => call<AuthView>("GET", PATH);
/** Starts the browser sign-in, or joins the one already waiting. Rejects with code `local-only`, `connection` or `claude-missing`. */
export const startLogin = () => call<AuthView>("POST", `${PATH}/login`, {});
export const cancelLogin = () => call<AuthView>("POST", `${PATH}/login/cancel`, {});

/** What the sign-in sheet shows: `ready` offers [Sign in]; `local-only`, `connection` and `missing` are dead ends with their own copy. */
export type SignInStep = "ready" | "waiting" | "done" | "failed" | "timeout" | "local-only" | "connection" | "missing";

/** The sheet's step from the latest view and the last request error. Pure. */
export function signInStep(view: AuthView | null, err?: unknown): SignInStep {
  const code = err instanceof ManagersApiError ? err.code : undefined;
  if (code === "local-only" || code === "connection" || code === "claude-missing") return code === "claude-missing" ? "missing" : code;
  if (!view) return "ready";
  if (view.state === "connection") return "connection";
  if (view.state === "missing") return "missing";
  if (view.login.state === "waiting") return "waiting";
  if (view.login.state === "failed") return view.login.reason === "timeout" ? "timeout" : "failed";
  if (view.login.state === "done" || view.state === "signed-in") return "done";
  return "ready";
}

// One state for the tab, so a sign-in made anywhere (a sheet, the status bar) shows everywhere at once.
interface State { view: AuthView | null; err: unknown }
const EMPTY: State = { view: null, err: null };
let state = EMPTY;
const listeners = new Set<() => void>();
/** Only the newest request's answer counts: a slow read must not undo a sign-in started after it. */
let asked = 0;
let reading: Promise<void> | null = null;
let poll: ReturnType<typeof setInterval> | undefined;
const retry = createRetry(() => void refresh());

function set(next: State): void {
  state = next;
  const waiting = listeners.size > 0 && state.view?.login.state === "waiting";
  if (waiting) poll ??= setInterval(() => void refresh(), LOGIN_POLL_MS);
  else { clearInterval(poll); poll = undefined; }
  listeners.forEach((l) => l());
}

async function run(f: () => Promise<AuthView>): Promise<void> {
  const mine = ++asked;
  retry.busy();
  try {
    const view = await f();
    if (mine !== asked) return;
    retry.done();
    set({ view, err: null });
  } catch (err) {
    if (mine !== asked) return;
    retry.failed(listeners.size > 0 && isPassing(err));
    set({ ...state, err });
  }
}

/** Readers that ask at the same moment share one request. */
function refresh(): Promise<void> {
  if (reading) return reading;
  const own: Promise<void> = run(getAuth).finally(() => { if (reading === own) reading = null; });
  return (reading = own);
}
const signIn = () => { reading = null; return run(startLogin); };
const cancel = () => { reading = null; return run(cancelLogin); };

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
    if (listeners.size) return;
    asked++;
    reading = null;
    retry.done();
    set(EMPTY);
  };
};
const snapshot = () => state;

/** The auth view, polled every LOGIN_POLL_MS while a login waits and read again by itself when the server was away; `signIn` and `cancel` keep the last request error in `err`. */
export function useAuth() {
  const { view, err } = useSyncExternalStore(subscribe, snapshot, snapshot);
  useEffect(() => void refresh(), []);
  return { view, err, step: signInStep(view, err), refresh, signIn, cancel };
}
