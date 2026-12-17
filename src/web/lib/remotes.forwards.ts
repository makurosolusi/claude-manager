import { useEffect, useState } from "react";
import type { ForwardInput, ForwardPatch, ForwardView, PortCheck } from "../../nodes/nodes.view.types.ts";
import { sendJson } from "./api.write.ts";
import type { ToneKey } from "./color.tokens.ts";
import { fmtRelative } from "./format.ts";
import { PORT_MAX, PORT_MIN } from "./remotes.edit.ts";
import { apiJson } from "./workspace.files.ts";

export type { ForwardInput, PortCheck };
/** How long typing must pause before the port is asked about. */
export const PORT_CHECK_DEBOUNCE_MS = 350;

const base = (node: string) => `/api/remotes/${encodeURIComponent(node)}/forwards`;
/** The store has no etag, so If-Match is the wildcard the header check needs (as in remotes.client). */
const ETAG = "*";

/** Adds a port forward (laptop port → port on the remote); the server answers 400/409 with a message (port in use, already forwarded). */
export const addForward = (node: string, input: ForwardInput) => sendJson<{ forward: ForwardView }>("POST", base(node), input, ETAG);
/** Removes the forward that listens on `localPort`. */
export const removeForward = (node: string, localPort: number) => sendJson<unknown>("DELETE", `${base(node)}/${localPort}`, undefined, ETAG);
/** Whether a laptop port is free, with a free one to suggest. */
export const checkPort = (port: number) => apiJson<PortCheck>("GET", `/api/remotes/_ports/${port}`);

/** Edits a forward (ports, host, label) or pauses/resumes it; the server answers 400/409 with a message. */
export const patchForward = (node: string, localPort: number, patch: ForwardPatch) => sendJson<{ forward: ForwardView }>("PATCH", `${base(node)}/${localPort}`, patch, ETAG);

const BYTE_UNITS = ["B", "KB", "MB", "GB", "TB"];
const BYTE_STEP = 1024;
/** Bytes in plain units: 0 → "0 B", 1536 → "1.5 KB". */
export function fmtBytes(n: number): string {
  let v = Math.max(0, n), i = 0;
  while (v >= BYTE_STEP && i < BYTE_UNITS.length - 1) { v /= BYTE_STEP; i++; }
  return `${i === 0 || v >= 10 ? Math.round(v) : v.toFixed(1)} ${BYTE_UNITS[i]}`;
}
/** Time since `at` (ms epoch) as "just now" / "5m ago", "never" when null. */
export const fmtAgo = (at: number | null, now: number): string => (at === null ? "never" : fmtRelative(new Date(at).toISOString(), now));

/** The link of a forward on this laptop; `localhost` as written, so it works for web apps and shows what the owner typed. */
export const forwardUrl = (localPort: number): string => `http://localhost:${localPort}`;

/** The state chip of a forward: ssh state, or a warning when ssh is up but nothing answers on the remote port. */
export function forwardState(f: Pick<ForwardView, "state" | "listening" | "blocked" | "paused">): { text: string; tone: ToneKey } {
  if (f.paused) return { text: "Paused", tone: "neutral" };
  if (f.blocked === "port-in-use") return { text: "Port in use", tone: "danger" };
  switch (f.state) {
    case "connected": return f.listening === false ? { text: "Not listening", tone: "warning" } : { text: "Forwarding", tone: "success" };
    case "connecting": return { text: "Connecting", tone: "neutral" };
    case "reconnecting": return { text: "Reconnecting", tone: "warning" };
    case "down": return { text: "Down", tone: "danger" };
    default: return { text: "Stopped", tone: "neutral" };
  }
}

/** The plain-words hint under a forward that is up but not answering. */
export const NOT_LISTENING_HINT = "Nothing answers on that port of the remote. Start the app there, or check the port (an app bound to ::1 only needs host localhost).";

/** A whole port in the allowed range, or null. */
export function parsePortText(text: string): number | null {
  const t = text.trim();
  const n = /^\d+$/.test(t) ? Number(t) : NaN;
  return n >= PORT_MIN && n <= PORT_MAX ? n : null;
}

/** Answer of the debounced check as the add row shows it: nothing typed, typed wrongly, asking, or the server's answer. */
export type PortCheckState = { kind: "idle" } | { kind: "invalid" } | { kind: "checking" } | { kind: "done"; check: PortCheck } | { kind: "error"; message: string };

/** Asks `/_ports` for `text` after typing pauses; a slower earlier answer never overwrites a newer one. */
export function usePortCheck(text: string, delayMs = PORT_CHECK_DEBOUNCE_MS): PortCheckState {
  const [state, setState] = useState<PortCheckState>({ kind: "idle" });
  useEffect(() => {
    if (!text.trim()) { setState({ kind: "idle" }); return; }
    const port = parsePortText(text);
    if (port === null) { setState({ kind: "invalid" }); return; }
    let live = true;
    setState({ kind: "checking" });
    const timer = setTimeout(() => {
      checkPort(port).then(
        (check) => live && setState({ kind: "done", check }),
        (e: unknown) => live && setState({ kind: "error", message: e instanceof Error ? e.message : String(e) }),
      );
    }, delayMs);
    return () => { live = false; clearTimeout(timer); };
  }, [text, delayMs]);
  return state;
}

/** The stored forwards of a remote with the host's state when it runs (what GET /forwards answers). */
export const fetchStoredForwards = (node: string) => apiJson<{ forwards: ForwardView[]; hostRunning: boolean }>("GET", base(node));

/** Live rows merged with stored ones by laptop port: a live row wins but takes the stored label when it has none; stored-only rows (host stopped, push without forwards) are kept. */
export function mergeForwards(live: ForwardView[] | null, stored: ForwardView[]): ForwardView[] {
  const byPort = new Map(stored.map((f) => [f.localPort, f]));
  const out = (live ?? []).map((f) => ({ ...f, label: f.label ?? byPort.get(f.localPort)?.label ?? null }));
  const seen = new Set(out.map((f) => f.localPort));
  for (const f of stored) if (!seen.has(f.localPort)) out.push(f);
  return out.sort((a, b) => a.localPort - b.localPort);
}

/** The stored forwards of `node`, read on mount and whenever `key` changes (a push changed the live set); a failed read keeps the last rows and is reported through `onError`. */
export function useStoredForwards(node: string, key: string, onError: (e: unknown) => void): { stored: ForwardView[]; reload: () => void } {
  const [stored, setStored] = useState<ForwardView[]>([]);
  const [tick, setTick] = useState(0);
  useEffect(() => {
    let alive = true;
    fetchStoredForwards(node).then((r) => alive && setStored(r.forwards), (e: unknown) => alive && onError(e));
    return () => { alive = false; };
    // onError is a fresh closure each render; only the node, key and tick reload.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [node, key, tick]);
  return { stored, reload: () => setTick((n) => n + 1) };
}
