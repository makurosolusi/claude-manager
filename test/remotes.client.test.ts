import { afterEach, beforeEach, expect, test } from "bun:test";
import { resetSession } from "../src/web/lib/api.write.ts";
import { groupForwards, parseRemoteLines, testRemote, readRemotesStream, RECONNECT_MIN_MS, retryAtText, setTunnel, tunnelBadge, waitAfterPush, type TunnelView } from "../src/web/lib/remotes.client.ts";

const tv = (over: Partial<TunnelView> = {}): TunnelView => ({ name: "a", localPort: 5858, remotePort: 5858, state: "connected", reason: null, nextRetryAt: null, outageSince: null, latencyMs: 12, ...over });

const realFetch = globalThis.fetch;
let seen: { url: string; method: string; token: string | null; body: string | null }[] = [];
let streamBody = "";
beforeEach(() => {
  resetSession();
  seen = [];
  globalThis.fetch = (async (url: string | URL | Request, init?: RequestInit) => {
    const u = String(url);
    if (u === "/api/session") return Response.json({ token: "tok-1" });
    seen.push({ url: u, method: init?.method ?? "GET", token: new Headers(init?.headers).get("X-CM-Token"), body: (init?.body as string | undefined) ?? null });
    return u.endsWith("/events") ? new Response(streamBody) : Response.json({ name: "a b", tunnelOn: true });
  }) as typeof fetch;
});
afterEach(() => { globalThis.fetch = realFetch; resetSession(); });

test("tunnelBadge names each state with a tone", () => {
  expect(["connected", "connecting", "reconnecting", "down", "stopped"].map((state) => tunnelBadge({ state: state as TunnelView["state"] })))
    .toEqual([{ text: "Connected", tone: "success" }, { text: "Connecting", tone: "neutral" }, { text: "Reconnecting", tone: "warning" }, { text: "Down", tone: "danger" }, { text: "Stopped", tone: "neutral" }]);
});

test("retryAtText is a fixed hh:mm:ss local time", () => {
  const at = new Date(2026, 11, 11, 9, 5, 7).getTime();
  expect(retryAtText(at)).toBe("retry at 09:05:07");
});

test("parseRemoteLines returns whole lines, keeps the unfinished tail and skips junk", () => {
  const one = JSON.stringify({ type: "remotes", remotes: [tv()] });
  const out = parseRemoteLines(`${one}\nnot json\n{"type":"other"}\n\n${one.slice(0, 10)}`);
  expect(out.lists).toEqual([{ remotes: [tv()], hostRunning: true }]);
  expect(parseRemoteLines('{"type":"remotes","remotes":[],"hostRunning":false}\n').lists).toEqual([{ remotes: [], hostRunning: false }]);
  expect(out.rest).toBe(one.slice(0, 10));
});

test("readRemotesStream sends the page token, delivers each push and reports the end", async () => {
  streamBody = `${JSON.stringify({ type: "remotes", remotes: [tv()] })}\n${JSON.stringify({ type: "remotes", remotes: [tv({ state: "down" })] })}\n`;
  const got: string[] = [];
  const any = await readRemotesStream((p) => got.push(p.remotes.map((t) => t.state).join()), new AbortController().signal);
  expect(any).toBe(true);
  expect(got).toEqual(["connected", "down"]);
  expect(seen).toEqual([{ url: "/api/remotes/events", method: "GET", token: "tok-1", body: null }]);
});

test("setTunnel posts the on flag for the encoded node name with the token", async () => {
  await setTunnel("a b", false);
  expect(seen).toEqual([{ url: "/api/remotes/a%20b/tunnel", method: "POST", token: "tok-1", body: JSON.stringify({ on: false }) }]);
});

test("a stopped host does not reset the reconnect wait, a running one does; the badge says Host stopped", () => {
  expect(waitAfterPush(8_000, false)).toBe(8_000);
  expect(waitAfterPush(8_000, true)).toBe(RECONNECT_MIN_MS);
  expect(tunnelBadge({ state: "connected" }, false)).toEqual({ text: "Host stopped", tone: "neutral" });
  expect(tunnelBadge({ state: "connected" }, true).text).toBe("Connected");
});

test("editRemote PATCHes /api/remotes/:name with the token and the changed fields", async () => {
  const { editRemote } = await import("../src/web/lib/remotes.client.ts");
  await editRemote("a b", { alias: "h2", localPort: 5900 });
  const call = seen.find((s) => s.method === "PATCH");
  expect(call?.url).toBe("/api/remotes/a%20b");
  expect(call?.token).toBe("tok-1");
  expect(JSON.parse(call?.body ?? "{}")).toEqual({ alias: "h2", localPort: 5900 });
});

test("parseRemoteLines keeps forwards when the push has them and omits the field for an older engine", () => {
  const f = { node: "a", localPort: 3000, remoteHost: "127.0.0.1", remotePort: 3000, label: null, state: "connected", reason: null, nextRetryAt: null, listening: true, blocked: null, suggested: null } as const;
  const withF = parseRemoteLines(`${JSON.stringify({ type: "remotes", remotes: [], forwards: [f] })}\n`).lists[0]!;
  expect(withF.forwards).toEqual([f]);
  expect("forwards" in parseRemoteLines(`${JSON.stringify({ type: "remotes", remotes: [] })}\n`).lists[0]!).toBe(false);
  expect([...groupForwards([f, { ...f, localPort: 3001 }, { ...f, node: "b" }])].map(([k, v]) => [k, v.length])).toEqual([["a", 2], ["b", 1]]);
});

test("testRemote posts the alias to /api/remotes/_test with the token", async () => {
  await testRemote("me@box");
  expect(seen).toEqual([{ url: "/api/remotes/_test", method: "POST", token: "tok-1", body: JSON.stringify({ alias: "me@box" }) }]);
});
