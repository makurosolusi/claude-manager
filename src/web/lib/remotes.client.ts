import { useEffect, useState } from "react";
import type { TunnelView } from "../../nodes/nodes.view.types.ts";
import { getSession, loadSession, sendJson } from "./api.write.ts";
import type { ToneKey } from "./color.tokens.ts";

export type { TunnelView };
export const REMOTES_PATH = "/api/remotes";
export const REMOTES_EVENTS_PATH = `${REMOTES_PATH}/events`;
export const RECONNECT_MIN_MS = 1_000;
export const RECONNECT_MAX_MS = 15_000;

/** The store has no etag, so If-Match is the wildcard the header check needs (as in nodes.client). */
const write = <T>(path: string, body: unknown) => sendJson<T>("POST", path, body, "*");

/** Adds a node together with its dashboard tunnel (`alias` empty: the server uses the name). */
export const addRemote = (name: string, alias?: string) => write<{ remote: unknown; warning: string | null }>(REMOTES_PATH, { name, ...(alias ? { alias } : {}) });
/** Starts or stops the managed tunnel of a node; a node without one gets it. */
export const setTunnel = (name: string, on: boolean) => write<{ name: string; tunnelOn: boolean }>(`${REMOTES_PATH}/${encodeURIComponent(name)}/tunnel`, { on });

/** Local dashboard address of a tunnel; the only thing "Open dashboard" links to. */
export const dashboardUrl = (localPort: number): string => `http://127.0.0.1:${localPort}/`;

/** "retry at hh:mm:ss" as a fixed local time, so it needs no timer to stay right. */
export function retryAtText(at: number): string {
  const d = new Date(at);
  const p = (n: number) => String(n).padStart(2, "0");
  return `retry at ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}

/** The badge word and tone for a tunnel state. */
export function tunnelBadge(t: Pick<TunnelView, "state">): { text: string; tone: ToneKey } {
  switch (t.state) {
    case "connected": return { text: "Connected", tone: "success" };
    case "connecting": return { text: "Connecting", tone: "neutral" };
    case "reconnecting": return { text: "Reconnecting", tone: "warning" };
    case "down": return { text: "Down", tone: "danger" };
    default: return { text: "Stopped", tone: "neutral" };
  }
}

/** Splits an NDJSON buffer into the tunnel lists it holds and the unfinished tail; lines that are not a remotes message are skipped. */
export function parseRemoteLines(buffer: string): { lists: TunnelView[][]; rest: string } {
  const parts = buffer.split("\n");
  const rest = parts.pop() ?? "";
  const lists: TunnelView[][] = [];
  for (const line of parts) {
    if (!line.trim()) continue;
    try {
      const msg = JSON.parse(line) as { type?: string; remotes?: TunnelView[] };
      if (msg.type === "remotes" && Array.isArray(msg.remotes)) lists.push(msg.remotes);
    } catch {
      // A malformed line is dropped; the next push carries the full state anyway.
    }
  }
  return { lists, rest };
}

/** Reads one stream until it ends; resolves true when at least one message arrived. Throws on a refused request. */
export async function readRemotesStream(onList: (l: TunnelView[]) => void, signal: AbortSignal): Promise<boolean> {
  const token = (getSession() ?? (await loadSession())).token;
  const res = await fetch(REMOTES_EVENTS_PATH, { cache: "no-store", signal, headers: token ? { "X-CM-Token": token } : {} });
  if (!res.ok || !res.body) throw new Error(`GET ${REMOTES_EVENTS_PATH} failed (${res.status})`);
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "", got = false;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return got;
    const parsed = parseRemoteLines(buffer + decoder.decode(value, { stream: true }));
    buffer = parsed.rest;
    for (const l of parsed.lists) { got = true; onList(l); }
  }
}

/** Live tunnels by node name. The server pushes on every change; the only timer is the reconnect wait after the stream ends (1 s doubling to 15 s). */
export function useRemotesStream(): { tunnels: Map<string, TunnelView>; live: boolean } {
  const [tunnels, setTunnels] = useState<Map<string, TunnelView>>(new Map());
  const [live, setLive] = useState(false);
  useEffect(() => {
    const ctl = new AbortController();
    let wait = RECONNECT_MIN_MS;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const run = async () => {
      try {
        setLive(true);
        await readRemotesStream((l) => { wait = RECONNECT_MIN_MS; setTunnels(new Map(l.map((t) => [t.name, t]))); }, ctl.signal);
      } catch {
        // Refused or dropped: the reconnect below is the handling.
      }
      if (ctl.signal.aborted) return;
      setLive(false);
      timer = setTimeout(() => void run(), wait);
      wait = Math.min(wait * 2, RECONNECT_MAX_MS);
    };
    void run();
    return () => { ctl.abort(); clearTimeout(timer); };
  }, []);
  return { tunnels, live };
}
