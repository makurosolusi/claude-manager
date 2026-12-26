import { useCallback, useEffect, useState } from "react";
import type { AuthView } from "../../claude/claude.auth.types.ts";
import { call, ManagersApiError } from "./managers.client.ts";
import { isPassing, useRetry } from "./read.retry.ts";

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

/** The auth view, polled every LOGIN_POLL_MS while a login waits and read again by itself when the server was away; `signIn` and `cancel` keep the last request error in `err`. */
export function useAuth() {
  const [view, setView] = useState<AuthView | null>(null);
  const [err, setErr] = useState<unknown>(null);
  const retry = useRetry(() => void run(getAuth));
  const run = useCallback(async (f: () => Promise<AuthView>) => {
    retry.busy();
    try {
      setView(await f());
      setErr(null);
      retry.done();
    } catch (e) {
      setErr(e);
      retry.failed(isPassing(e));
    }
  }, [retry]);
  const waiting = view?.login.state === "waiting";
  useEffect(() => void run(getAuth), [run]);
  useEffect(() => {
    if (!waiting) return;
    const t = setInterval(() => void run(getAuth), LOGIN_POLL_MS);
    return () => clearInterval(t);
  }, [waiting, run]);
  return { view, err, step: signInStep(view, err), refresh: () => run(getAuth), signIn: () => run(startLogin), cancel: () => run(cancelLogin) };
}
