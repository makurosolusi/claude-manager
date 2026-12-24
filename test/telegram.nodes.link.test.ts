import { afterEach, describe, expect, test } from "bun:test";
import type { HandlerContext } from "../src/host/host.socket.ts";
import { sshArgv, type SshOpts, type SshResult } from "../src/nodes/nodes.ssh.ts";
import { TELEGRAM_DEFAULTS } from "../src/telegram/telegram.config.ts";
import type { PairedOwner, TgStateKey } from "../src/telegram/telegram.contracts.ts";
import { startTelegram, type TelegramHost, type TelegramServices } from "../src/telegram/telegram.host.ts";
import { useTempHome } from "./test.home.ts";

// Settings › Telegram › Remotes over fake ssh: the bot token reaches a remote on stdin only, never in argv, a log or an answer.

const CTX = {} as HandlerContext;
const TOKEN = `123456789:${"Q".repeat(35)}`; // test-only, not a real token
const KEY = "dashboard-key-for-tests"; // test-only
const OWNER: PairedOwner = { userId: 42, chatId: 42, name: "Owner", username: null, pairedAt: 1 }; // test-only
const NODES = [{ name: "box", alias: "box.lan" }, { name: "old", alias: "old.lan" }];

type SshCall = { alias: string; remote: string[]; opts: SshOpts };
const ok = (stdout: string): SshResult => ({ code: 0, stdout, stderr: "", timedOut: false, authFailed: false });

useTempHome();
let host: TelegramHost | undefined;
afterEach(() => host?.dispose());

function start(o: { token?: string | null; paired?: boolean; reply?: (c: SshCall) => SshResult } = {}) {
  const state = new Map<TgStateKey, string>([["botId", "123456789"], ["botUsername", "my_bot"]]);
  const calls: SshCall[] = [];
  const logs: string[] = [];
  let token = o.token === undefined ? TOKEN : o.token;
  const sent: string[] = [];
  const services = (): TelegramServices => ({
    store: { get: (k) => state.get(k) ?? null, set: (k, v) => void (v === null ? state.delete(k) : state.set(k, v)), offset: () => 0, setOffset: () => undefined,
      enqueue: () => 1, due: () => [], retry: () => undefined, finish: () => undefined, sent: () => null, size: () => 0, prune: () => undefined, close: () => undefined },
    pairing: { open: () => { throw new Error("not used"); }, offer: () => null, claim: () => null, candidate: () => null, confirm: () => OWNER,
      owner: () => (o.paired === false ? null : OWNER), unpair: () => null, isOwner: () => false },
    callbacks: { issue: (a, t) => `${a}:${t}`, bind: () => undefined, redeem: () => null, peek: () => null },
    token: { state: () => (token ? "ok" : "missing"), read: async () => token,
      set: async (raw) => ((token = raw.trim()), { id: 123456789, username: "my_bot", name: "Bot" }), remove: async () => ((token = null), true), markDead: () => undefined },
    outbox: { push: () => true, start: () => undefined, stop: async () => undefined, size: () => 0 },
    poller: { start: () => undefined, stop: async () => undefined, lastPollAt: () => null, conflict: () => false },
  });
  const ssh = async (alias: string, remote: string[], opts: SshOpts) => {
    const c = { alias, remote, opts };
    calls.push(c);
    return o.reply ? o.reply(c) : ok(remote[1] === "telegram-link" ? '{"stored":true,"reachable":true}' : '{"removed":true}');
  };
  host = startTelegram({
    reg: { list: () => [], send: async () => undefined }, handlers: () => ({}), watching: () => false, log: (l) => void logs.push(l), osNotify: () => undefined,
    settings: () => TELEGRAM_DEFAULTS, services, apiFor: () => ({ call: async (_m: string, p: unknown) => (sent.push(String((p as { text?: unknown }).text)), { message_id: 1 }) as never }), secrets: async () => [], dashboardKey: KEY, changeNoticeMs: 30,
    nodeLink: { ssh, nodes: () => NODES, laptop: "laptop" },
  });
  const verb = (v: string, args: Record<string, unknown>) => ((host!.handlers as Record<string, unknown>)[v] as (a: unknown, c: HandlerContext) => Promise<any>)(args, CTX);
  return { state, calls, logs, verb, sent, ready: host.ready };
}

describe("telegram.nodes.link", () => {
  test("the link goes on stdin only: never in argv, the ssh command line, a log or the answer", async () => {
    const s = start();
    const r = await s.verb("telegram.nodes.link", { key: KEY });
    expect(r).toEqual({ results: [{ node: "box", ok: true, reachable: true }, { node: "old", ok: true, reachable: true }] });
    expect(s.calls.map((c) => [c.alias, c.remote])).toEqual([["box.lan", ["nodes", "telegram-link"]], ["old.lan", ["nodes", "telegram-link"]]]);
    for (const c of s.calls) {
      expect(JSON.parse(c.opts.stdin!)).toMatchObject({ v: 1, token: TOKEN, chatId: 42, ownerUserId: 42, botId: 123456789, botUsername: "my_bot", laptop: "laptop" });
      expect(JSON.stringify(c.remote)).not.toContain(TOKEN);
      expect(sshArgv(c.alias, c.remote).join(" ")).not.toContain(TOKEN);
    }
    expect(JSON.stringify(r) + s.logs.join("\n")).not.toContain(TOKEN);
  });

  test("linked remotes show in status as current; a new bot makes them stale", async () => {
    const s = start();
    await s.verb("telegram.nodes.link", { key: KEY, nodes: ["box"] });
    expect(s.calls.map((c) => c.alias)).toEqual(["box.lan"]);
    const links = (await s.verb("telegram.status", {})).remoteLinks;
    expect(links).toEqual([{ node: "box", linkedAt: expect.any(String), current: true }]);
    s.state.set("botId", "999");
    expect((await s.verb("telegram.status", {})).remoteLinks[0].current).toBe(false);
  });

  test("unlink runs on the remote without the token and drops the link", async () => {
    const s = start();
    await s.verb("telegram.nodes.link", { key: KEY });
    s.calls.length = 0;
    expect(await s.verb("telegram.nodes.unlink", { key: KEY, nodes: ["box"] })).toEqual({ results: [{ node: "box", ok: true }] });
    expect(s.calls).toEqual([{ alias: "box.lan", remote: ["nodes", "telegram-unlink"], opts: { timeoutMs: 30_000 } }]);
    expect((await s.verb("telegram.status", {})).remoteLinks.map((l: { node: string }) => l.node)).toEqual(["old"]);
  });

  test("without the dashboard key: 403 and no ssh call", async () => {
    const s = start();
    for (const v of ["telegram.nodes.link", "telegram.nodes.unlink"]) await expect(s.verb(v, {})).rejects.toMatchObject({ exitCode: 403 });
    expect(s.calls).toEqual([]);
  });

  test("no token or no paired owner: 409 and no ssh call", async () => {
    await expect(start({ token: null }).verb("telegram.nodes.link", { key: KEY })).rejects.toThrow("set the bot token first");
    const s = start({ paired: false });
    await expect(s.verb("telegram.nodes.link", { key: KEY })).rejects.toThrow("pair your Telegram account first");
    expect(s.calls).toEqual([]);
  });

  test("failure reasons are cleaned of the token; an old release and an unknown name are named; nothing is recorded", async () => {
    const s = start({ reply: (c) => c.alias === "box.lan"
      ? { code: 1, stdout: "", stderr: `boom ${TOKEN}`, timedOut: false, authFailed: false }
      : { code: 2, stdout: "", stderr: "unknown nodes subcommand telegram-link", timedOut: false, authFailed: false } });
    const r = await s.verb("telegram.nodes.link", { key: KEY, nodes: ["box", "old", "ghost"] });
    expect(r.results).toEqual([
      { node: "box", ok: false, reason: "nodes telegram-link on box.lan: boom [token]" },
      { node: "old", ok: false, reason: expect.stringContaining("too old for this; update claude-manager there") },
      { node: "ghost", ok: false, reason: "not a registered remote" },
    ]);
    expect(JSON.stringify(r)).not.toContain(TOKEN);
    expect(s.state.get("nodeLinks")).toBeUndefined();
  });
});

describe("unpair and token changes take every link back", () => {
  const unlinks = (s: ReturnType<typeof start>) => s.calls.filter((c) => c.remote[1] === "telegram-unlink").map((c) => c.alias).sort();

  test("unpair unlinks every linked remote, names them in the goodbye message and reports a failure", async () => {
    const s = start({ reply: (c) => (c.remote[1] === "telegram-unlink" && c.alias === "old.lan" ? { code: 255, stdout: "", stderr: "", timedOut: true, authFailed: false } : ok(c.remote[1] === "telegram-link" ? '{"stored":true}' : '{"removed":true}')) });
    await s.ready;
    await s.verb("telegram.nodes.link", { key: KEY });
    const r = await s.verb("telegram.unpair", { key: KEY });
    expect(unlinks(s)).toEqual(["box.lan", "old.lan"]);
    expect(r.remotes).toEqual([{ node: "box", ok: true }, { node: "old", ok: false, reason: "nodes telegram-unlink on old.lan: timed out" }]);
    expect(s.sent.at(-1)).toContain("The remotes linked to this bot (box, old) are unlinked now");
    expect((await s.verb("telegram.status", {})).remoteLinks.map((l: { node: string }) => l.node)).toEqual(["old"]); // the failed one stays listed
  });

  test("a new token or a removed token unlinks; saving the same token again does not", async () => {
    const s = start();
    await s.ready;
    await s.verb("telegram.nodes.link", { key: KEY });
    expect((await s.verb("telegram.token.set", { key: KEY, token: ` "${TOKEN}" ` })).remotes).toBeUndefined();
    expect(unlinks(s)).toEqual([]);
    const other = `987654321:${"Z".repeat(35)}`; // test-only
    expect((await s.verb("telegram.token.set", { key: KEY, token: other })).remotes).toHaveLength(2);
    expect(unlinks(s)).toEqual(["box.lan", "old.lan"]);
    expect(JSON.stringify(s.calls.map((c) => c.opts.stdin ?? "").filter((x) => x.includes(other)))).toBe("[]");
    await s.verb("telegram.nodes.link", { key: KEY });
    expect((await s.verb("telegram.token.remove", { key: KEY })).remotes).toEqual([{ node: "box", ok: true }, { node: "old", ok: true }]);
  });

  test("with no remote linked nothing runs over ssh and the answer has no remotes", async () => {
    const s = start();
    await s.ready;
    expect((await s.verb("telegram.unpair", { key: KEY })).remotes).toBeUndefined();
    expect(s.calls).toEqual([]);
    expect(s.sent.at(-1)).not.toContain("remotes linked");
  });
});
