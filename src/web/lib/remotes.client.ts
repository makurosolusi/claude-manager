import { useEffect, useState } from "react";
import type { ForwardView, SshTestResult, TunnelView } from "../../nodes/nodes.view.types.ts";
import { getSession, loadSession, sendJson } from "./api.write.ts";
import type { ToneKey } from "./color.tokens.ts";
import type { RemoteEditPatch } from "./remotes.edit.ts";
import { REMOTES_SAY } from "./remotes.words.ts";

export type { ForwardView, SshTestResult, TunnelView };
export const REMOTES_PATH = "/api/remotes";
export const REMOTES_EVENTS_PATH = `${REMOTES_PATH}/events`;
export const RECONNECT_MIN_MS = 1_000;
export const RECONNECT_MAX_MS = 15_000;

/** The store has no etag, so If-Match is the wildcard the header check needs (as in nodes.client). */
const write = <T>(path: string, body: unknown) => sendJson<T>("POST", path, body, "*");

/** Adds a node together with its dashboard tunnel (`alias` empty: the server uses the name). */
export const addRemote = (name: string, alias?: string) => write<{ remote: unknown; warning: string | null }>(REMOTES_PATH, { name, ...(alias ? { alias } : {}) });
/** Tests an ssh address without saving anything: an explained error, or what the remote said about itself. */
export const testRemote = (alias: string) => write<SshTestResult>(`${REMOTES_PATH}/_test`, { alias });
/**
 * The `Host` names of this computer's ssh config, while `on`. Empty until they arrive, and when they can't be had:
 * the address is then typed, so there is nothing to tell the owner.
 */
export function useSshHosts(on: boolean, tick = 0): string[] {
  const [hosts, setHosts] = useState<string[]>([]);
  useEffect(() => {
    if (!on) return;
    write<{ hosts: string[] }>(`${REMOTES_PATH}/_hosts`, {}).then(
      (r) => setHosts(r.hosts),
      (err: Error) => { setHosts([]); console.warn(`list ssh hosts: ${err.message}`); },
    );
  }, [on, tick]);
  return on ? hosts : [];
}
/** Changes a node's name, ssh address and/or local tunnel port; the server answers 400/404/409 with a message. */
export const editRemote = (name: string, patch: RemoteEditPatch) => sendJson<{ remote: unknown; warning: string | null }>("PATCH", `${REMOTES_PATH}/${encodeURIComponent(name)}`, patch, "*");
/** Starts or stops the managed tunnel of a node; a node without one gets it. */
export const setTunnel = (name: string, on: boolean) => write<{ name: string; tunnelOn: boolean }>(`${REMOTES_PATH}/${encodeURIComponent(name)}/tunnel`, { on });

/** "retry at hh:mm:ss" as a fixed local time, so it needs no timer to stay right. */
export function retryAtText(at: number): string {
  const d = new Date(at);
  const p = (n: number) => String(n).padStart(2, "0");
  return REMOTES_SAY().retryAt(`${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`);
}

/** The badge word and tone for a tunnel state; with the host stopped no tunnel runs, whatever the last state was. */
export function tunnelBadge(t: Pick<TunnelView, "state">, hostRunning = true): { text: string; tone: ToneKey } {
  const say = REMOTES_SAY();
  if (!hostRunning) return { text: say.hostStopped, tone: "neutral" };
  switch (t.state) {
    case "connected": return { text: say.stateConnected, tone: "success" };
    case "connecting": return { text: say.stateConnecting, tone: "neutral" };
    case "reconnecting": return { text: say.stateReconnecting, tone: "warning" };
    case "down": return { text: say.stateDown, tone: "danger" };
    default: return { text: say.stateStopped, tone: "neutral" };
  }
}

/** One push of the stream; `hostRunning` is false when the server could not reach the host (it then ends the stream). `forwards` is absent while an older engine still runs (it knows no port forwards). */
export interface RemotesPush { remotes: TunnelView[]; hostRunning: boolean; forwards?: ForwardView[] }

/** Splits an NDJSON buffer into the pushes it holds and the unfinished tail; lines that are not a remotes message are skipped. */
export function parseRemoteLines(buffer: string): { lists: RemotesPush[]; rest: string } {
  const parts = buffer.split("\n");
  const rest = parts.pop() ?? "";
  const lists: RemotesPush[] = [];
  for (const line of parts) {
    if (!line.trim()) continue;
    try {
      const msg = JSON.parse(line) as { type?: string; remotes?: TunnelView[]; hostRunning?: boolean; forwards?: ForwardView[] };
      if (msg.type === "remotes" && Array.isArray(msg.remotes)) lists.push({ remotes: msg.remotes, hostRunning: msg.hostRunning !== false, ...(Array.isArray(msg.forwards) ? { forwards: msg.forwards } : {}) });
    } catch {
      // A malformed line is dropped; the next push carries the full state anyway.
    }
  }
  return { lists, rest };
}

/** Reads one stream until it ends; resolves true when at least one message arrived. Throws on a refused request. */
export async function readRemotesStream(onList: (p: RemotesPush) => void, signal: AbortSignal): Promise<boolean> {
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

/** Wait before the next reconnect: a push from a running host proves the stream works and resets it; a stopped host's one-line answer does not, so the wait keeps growing instead of polling. */
export const waitAfterPush = (wait: number, hostRunning: boolean): number => (hostRunning ? RECONNECT_MIN_MS : wait);

/** Forwards grouped by node name. */
export function groupForwards(list: readonly ForwardView[]): Map<string, ForwardView[]> {
  const by = new Map<string, ForwardView[]>();
  for (const f of list) by.set(f.node, [...(by.get(f.node) ?? []), f]);
  return by;
}

/** Live tunnels and forwards by node name (`forwards` is null until a push says, and stays null on an older engine), plus `pushes`, a counter of pushes so far. The server pushes on every change; the only timer is the reconnect wait after the stream ends (1 s doubling to 15 s). */
export function useRemotesStream(): { tunnels: Map<string, TunnelView>; forwards: Map<string, ForwardView[]> | null; pushes: number; live: boolean; hostRunning: boolean } {
  const [tunnels, setTunnels] = useState<Map<string, TunnelView>>(new Map());
  const [forwards, setForwards] = useState<Map<string, ForwardView[]> | null>(null);
  const [pushes, setPushes] = useState(0);
  const [live, setLive] = useState(false);
  const [hostRunning, setHostRunning] = useState(true);
  useEffect(() => {
    const ctl = new AbortController();
    let wait = RECONNECT_MIN_MS;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const run = async () => {
      try {
        setLive(true);
        await readRemotesStream((p) => { wait = waitAfterPush(wait, p.hostRunning); setHostRunning(p.hostRunning); setTunnels(new Map(p.remotes.map((t) => [t.name, t]))); setForwards(p.forwards ? groupForwards(p.forwards) : null); setPushes((n) => n + 1); }, ctl.signal);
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
  return { tunnels, forwards, pushes, live, hostRunning };
}
