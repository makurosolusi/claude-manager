import { useEffect, useState } from "react";
import type { ForwardInput, ForwardView, PortCheck } from "../../nodes/nodes.view.types.ts";
import { sendJson } from "./api.write.ts";
import type { ToneKey } from "./color.tokens.ts";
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

/** The link of a forward on this laptop; `localhost` as written, so it works for web apps and shows what the owner typed. */
export const forwardUrl = (localPort: number): string => `http://localhost:${localPort}`;

/** The state chip of a forward: ssh state, or a warning when ssh is up but nothing answers on the remote port. */
export function forwardState(f: Pick<ForwardView, "state" | "listening" | "blocked">): { text: string; tone: ToneKey } {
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
