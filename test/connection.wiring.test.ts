import { describe, expect, setSystemTime, test } from "bun:test";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileCapsStore } from "../src/host/connection.caps.ts";
import { limitKey, WINDOW_TTL_MS, writeLimits } from "../src/gateway/gateway.limits.ts";
import type { RefusalRoute } from "../src/host/host.condense.ts";
import type { ConnSwitchEvent } from "../src/claude/connections.types.ts";
import { reportOnNode } from "../src/host/connection.announce.ts";
import { cloudRouted, entryEnv, stripInherited } from "../src/claude/connection.env.ts";
import { readList } from "../src/claude/connection.store.ts";
import { readHistory } from "../src/claude/connections.history.ts";
import { hostEnvFound, hostEnvIgnored, importHostEnv } from "../src/host/connection.hostenv.ts";
import { connectionFacts } from "../src/host/connection.views.ts";
import { connectionHealth } from "../src/host/health.ts";
import { expiryTick, fileReminded, useConnection, wireConnections } from "../src/host/connection.wiring.ts";
import type { ManagerRecord } from "../src/host/host.types.ts";
import { openNodesDb } from "../src/nodes/nodes.db.ts";
import { managersLine, managerTurns } from "../src/nodes/nodes.managers.ts";
import { readSince } from "../src/nodes/nodes.outbox.ts";
import { joinRole } from "../src/nodes/nodes.role.ts";
import { memPort, tokenEntry } from "./connection.port.fixture.ts";
import { useTempHome } from "./test.home.ts";

const ctx = useTempHome();
const TOKENS = { a: "sk-wire-token-AA", b: "sk-wire-token-BB" }; // test-only

const rec = (id: string, conn: string | null, pid: number | null): ManagerRecord => ({ // test-only
  id, cwd: "/p", projectKey: "k", brainKey: "k", agent: "manager", mode: "chat", pinned: true, status: "waiting", transcriptPath: null,
  createdAt: "x", lastEventAt: null, pid, exit: null, restarts: [], ...(conn ? { conn: { id: conn, name: conn.toUpperCase(), fp: null, source: "list" as const, at: "x" } } : {}),
});

function picking(current: string | null) {
  const port = memPort([tokenEntry("a", TOKENS.a), tokenEntry("b", TOKENS.b)]);
  port.current = current;
  const recs = [rec("m1", "a", 1), rec("m2", "b", 2), rec("m3", "a", null)];
  const applied: string[] = [];
  const reg = {
    list: () => recs,
    connStale: (m: ManagerRecord) => m.conn?.id !== port.pick(new Date()).entry?.id,
    applyConnections: async () => (applied.push("apply"), { restarted: 1, pending: 0 }),
  };
  const history: ConnSwitchEvent[] = [];
  const notes: string[] = [];
  const use = (id: string) => useConnection(port, reg as never, id, { notify: (t) => void notes.push(t), log: () => undefined, history: (e) => void history.push(e) });
  return { port, use, history, notes, applied };
}

describe("connections.use (the owner's pick)", () => {
  test("sets current, hot-swaps, notifies and records owner-pick with the sessions that moved", async () => {
    const w = picking(null);
    const r = await w.use("B");
    expect(w.port.current).toBe("b");
    expect(w.applied).toEqual(["apply"]);
    expect(r).toMatchObject({ restarted: 1, pending: 0 });
    expect(w.history.map((e) => [e.kind, e.from?.id, e.to?.id, e.cause, e.managers])).toEqual([["owner-pick", "a", "b", "owner", ["m1"]]]);
    expect(w.notes).toEqual(["Claude connection set to B fp-BB by the owner (from A fp-AA)"]);
  });

  test("picking the top entry after a failover records back-to-primary", async () => {
    const w = picking("b");
    await w.use("a");
    expect(w.history.map((e) => [e.kind, e.from?.id, e.to?.id, e.managers])).toEqual([["back-to-primary", "b", "a", ["m2"]]]);
  });

  test("a rejected entry is refused (409) and nothing changes", async () => {
    const w = picking(null);
    w.port.health_.set("b", { fp: "fp-BB", status: "dead" });
    await expect(w.use("b")).rejects.toThrow("was rejected");
    expect(w.port.current).toBeNull();
    expect(w.history).toEqual([]);
  });
});

describe("back to the top entry after a failover", () => {
  function failedOver() {
    const port = memPort([tokenEntry("a", TOKENS.a), tokenEntry("b", TOKENS.b)]);
    port.current = "b"; // the failover moved every chat to B
    port.health_.set("a", { fp: "fp-AA", status: "exhausted", until: new Date(Date.now() + 3_600_000).toISOString() });
    const recs = [rec("m1", "b", 1), rec("m2", "b", 2)];
    const applied: string[] = [];
    const reg = {
      useConnections: () => undefined, list: () => recs, lastTurnUuid: () => null, workerControl: () => ({ workers: { list: () => [] } }),
      connStale: (m: ManagerRecord) => m.conn?.id !== port.pick(new Date()).entry?.id,
      applyConnections: async () => (applied.push(port.current ?? "none"), { restarted: 0, pending: 0 }),
    };
    const notes: string[] = [];
    const probe = async () => ({ ok: true, message: "Connected.", fp: null, latencyMs: 1, errorClass: null });
    const w = wireConnections(reg as never, { notify: (t) => void notes.push(t), log: () => undefined, port, reminded: { read: () => ({}), write: () => undefined }, env: {}, probe });
    return { port, w, notes, applied };
  }

  test("a recheck ok on the top makes it current, restarts the stale chats and writes back-to-primary", async () => {
    const { port, w, notes, applied } = failedOver();
    await w.handlers["connections.apply"]({} as never); // the recheck after an owner change calls A, which works again
    await Bun.sleep(5);
    expect(port.current).toBe("a");
    expect(applied).toEqual(["b", "a"]); // the save's own apply, then the hot swap back
    const last = readHistory(1)[0]!;
    expect([last.kind, last.from?.id, last.to?.id, last.cause, last.managers]).toEqual(["back-to-primary", "b", "a", "429", ["m1", "m2"]]);
    expect(notes).toContain("Kembali ke A."); // told through the outage alerts' move path, not a second raw line
    w.dispose();
  });

  test("the owner's own pick of the lower entry is kept", async () => {
    const { port, w, applied } = failedOver();
    await w.handlers["connections.use"]({ id: "b" });
    await w.handlers["connections.apply"]({} as never);
    await Bun.sleep(5);
    expect(port.current).toBe("b");
    expect(port.health_.has("a")).toBe(false); // A was still rechecked and cleared
    expect(applied).toEqual(["b", "b"]);
    expect(readHistory(1)[0]!.kind).toBe("owner-pick");
    w.dispose();
  });
});

describe("expiry reminder", () => {
  test("once per entry per day, also across a host restart (the day is on disk)", () => {
    const port = memPort([tokenEntry("a", TOKENS.a)]);
    port.expiry = () => [{ id: "a", name: "A", expiresOn: "2026-12-14", daysLeft: 2 }];
    const notes: string[] = [];
    const path = join(ctx.home, "reminded.json");
    const day1 = new Date("2026-12-12T09:00:00Z");
    expiryTick(port, fileReminded(path), (t) => void notes.push(t), day1);
    expiryTick(port, fileReminded(path), (t) => void notes.push(t), new Date("2026-12-12T18:00:00Z")); // a new host run, same day
    expiryTick(port, fileReminded(path), (t) => void notes.push(t), new Date("2026-12-13T09:00:00Z"));
    expect(notes).toEqual([
      "Claude connection A expires in 2 days (2026-12-14); replace its token in Settings › Claude › Connections",
      "Claude connection A expires in 2 days (2026-12-14); replace its token in Settings › Claude › Connections",
    ]);
  });
});

describe("node report and nodes status", () => {
  const ev = (kind: ConnSwitchEvent["kind"]): ConnSwitchEvent => ({ // test-only
    at: "2026-12-12T10:00:00.000Z", host: "noc-1", from: { id: "a", name: "A", fp: "…aaaa·11111111" }, to: { id: "b", name: "B", fp: "…bbbb·22222222" },
    cause: "401", managers: ["m1"], workers: ["w1"], kind,
  });

  test("on a node a switch and a dead token land in the outbox (alert for dead, progress for a switch)", () => {
    joinRole("noc-1", { id: "laptop", name: "Laptop" });
    expect(reportOnNode(ev("dead"))).toBe(true);
    expect(reportOnNode(ev("switch"))).toBe(true);
    const db = openNodesDb();
    try {
      const items = readSince(db, { since: 0, limit: 10 }).items;
      expect(items.map((i) => i.kind)).toEqual(["alert", "progress"]);
      expect(items[0]!.title).toContain("A …aaaa·11111111 rejected (401); switched to B");
      expect(items[0]!.body).toContain("managers: m1");
    } finally {
      db.close();
    }
  });

  test("nodes status lists each manager's last turn and names the failed ones", () => {
    const failed = { ...rec("m1", "a", 1), name: "noc", lastTurnOk: false, lastError: { class: "auth" as const, message: "rejected (401)", at: "x" } };
    const turns = managerTurns([failed, { ...rec("m2", "b", 2), lastTurnOk: true }]);
    expect(turns.map((t) => [t.id, t.lastTurnOk, t.lastError?.class ?? null])).toEqual([["m1", false, "auth"], ["m2", true, null]]);
    expect(managersLine(turns)).toBe("Managers: 2 · last turn failed: noc (auth)");
    expect(managersLine(null)).toBe("Managers: unknown (host not answering)");
  });
});

describe("the host's own env", () => {
  const HOST = { PATH: "/bin", ANTHROPIC_AUTH_TOKEN: "sk-host-env-token-HH", ANTHROPIC_BASE_URL: "https://proxy.example:8443/v1", ANTHROPIC_API_KEY: "sk-host-api-key-KK", CLAUDE_CODE_USE_BEDROCK: "1", ANTHROPIC_CUSTOM_HEADERS: "x: y" }; // test-only

  test("only credentials are stripped; Bedrock/Vertex and custom headers stay, and a cloud route is detected", () => {
    expect(stripInherited(HOST)).toEqual({ PATH: "/bin", CLAUDE_CODE_USE_BEDROCK: "1", ANTHROPIC_CUSTOM_HEADERS: "x: y" });
    expect(entryEnv(HOST, tokenEntry("a", TOKENS.a))).toMatchObject({ ANTHROPIC_AUTH_TOKEN: TOKENS.a, CLAUDE_CODE_USE_BEDROCK: "1" });
    expect(entryEnv(HOST, tokenEntry("a", TOKENS.a)).ANTHROPIC_API_KEY).toBeUndefined();
    expect(cloudRouted(HOST)).toBe(true);
    expect(cloudRouted({ CLAUDE_CODE_USE_VERTEX: "0" })).toBe(false);
  });

  test("found by fingerprint only; unlisted ones raise a health hint; Move to Connections lists the token once", () => {
    const found = hostEnvFound(HOST);
    expect(found.map((f) => [f.name, f.baseUrlHost])).toEqual([["ANTHROPIC_AUTH_TOKEN", "proxy.example:8443"], ["ANTHROPIC_API_KEY", "proxy.example:8443"]]);
    expect(JSON.stringify(found)).not.toContain("sk-host");
    const port = memPort([tokenEntry("a", TOKENS.a)]);
    const ignored = hostEnvIgnored(HOST, port);
    expect(ignored).toEqual(["ANTHROPIC_AUTH_TOKEN", "ANTHROPIC_API_KEY"]);
    const w = connectionHealth(rec("m1", "a", null), connectionFacts(port, rec("m1", "a", null), new Date(), ignored));
    expect(w.map((x) => [x.code, x.primaryAction.verb])).toEqual([["connection-host-env-ignored", "connections.importHostEnv"]]);
    const made = importHostEnv(HOST);
    expect(readList().entries.map((e) => [e.id, e.baseUrl, e.token === HOST.ANTHROPIC_AUTH_TOKEN])).toEqual([[made.id, HOST.ANTHROPIC_BASE_URL, true]]);
    expect(() => importHostEnv(HOST)).toThrow("already listed as Host environment");
    expect(() => importHostEnv({ ANTHROPIC_API_KEY: "sk-host-api-key-KK" })).toThrow("an API key can't become a token connection");
  });
});

describe("connections.checked (the owner's Test, recorded by the host)", () => {
  test("an ok call clears the exhausted mark; a failed one is recorded and keeps it; an unknown id is refused", async () => {
    const port = memPort([tokenEntry("a", TOKENS.a)]);
    const mark = () => port.health_.set("a", { fp: "fp-AA", status: "exhausted", until: new Date(Date.now() + 3_600_000).toISOString() });
    mark();
    const reg = { useConnections: () => undefined, list: () => [] };
    const w = wireConnections(reg as never, { notify: () => undefined, log: () => undefined, port, reminded: { read: () => ({}), write: () => undefined }, env: {} });
    expect(await w.handlers["connections.checked"]({ id: "a", ok: false, errorClass: "rate_limit" })).toEqual({ recorded: true });
    expect(port.health_.has("a")).toBe(true);
    expect(await w.handlers["connections.checked"]({ id: "a", ok: true, errorClass: null })).toEqual({ recorded: true });
    expect(port.health_.has("a")).toBe(false);
    expect(port.results).toEqual([{ id: "a", ok: false }, { id: "a", ok: true }]);
    expect(() => w.handlers["connections.checked"]({ id: "zz", ok: true, errorClass: null })).toThrow("no connection named");
    mark();
    expect(() => w.handlers["connections.checked"]({ id: "a", ok: "false" as never, errorClass: null })).toThrow("ok: expected true or false");
    expect(() => w.handlers["connections.checked"]({ id: "a", ok: false, errorClass: "nope" as never })).toThrow("errorClass: expected one of");
    expect(port.health_.has("a")).toBe(true); // a malformed call changes nothing
    w.dispose();
  });
});

describe("the learned window of a chat's connection", () => {
  const windowOf = (record?: { failAt: number }) => {
    const port = memPort([tokenEntry("a", TOKENS.a)]);
    if (record) writeLimits({ version: 1, limits: { [limitKey("a", port.fp(port.entries[0]!), "m")]: { okTokens: null, failTokens: 40_000, ratio: null, at: record.failAt, failAt: record.failAt } } });
    let route: RefusalRoute | undefined;
    const reg = { useConnections: () => undefined, list: () => [rec("m1", "a", 1)], useRefusalRoute: (r: RefusalRoute) => void (route = r) };
    wireConnections(reg as never, { notify: () => undefined, log: () => undefined, port, reminded: { read: () => ({}), write: () => undefined }, env: {} }).dispose();
    return route!.window!("m1");
  };

  test("is what its limits record says, and nothing without a recent one", () => {
    expect(windowOf()).toBeNull();
    expect(windowOf({ failAt: Date.now() - WINDOW_TTL_MS })).toBeNull();
    expect(windowOf({ failAt: Date.now() })).toBe(34_000); // the share of the refused size that is kept clear
  });
});

describe("quota warnings in the wiring", () => {
  test("a running chat's entry: one notice and one Telegram message at 80% and at 95%, taken back by a reset", async () => {
    const port = memPort([tokenEntry("a", TOKENS.a)]);
    const recs = [rec("m1", "a", 1)];
    const reg = { useConnections: () => undefined, list: () => recs, lastTurnUuid: () => null, noteTurn: () => undefined, workerControl: () => ({ workers: { list: () => [] } }) };
    let clock = Date.parse("2026-12-25T03:00:00Z");
    let used = 0;
    const notices = new Map<string, string>();
    const raised: string[] = [];
    const tg: string[] = [];
    const w = wireConnections(reg as never, {
      notify: () => undefined, log: () => undefined, port, reminded: { read: () => ({}), write: () => undefined }, env: {},
      probe: async () => ({ ok: true, message: "", fp: null, latencyMs: 1, errorClass: null }),
      watchStore: { read: () => ({}), write: () => undefined }, reapply: async () => undefined,
      watch: { refresh: async () => ({ added: [], latestChanged: [], ran: false }), latest: () => ({}), tiers: async () => ({ tiers: { think: "a", work: "w", basic: "b" }, auto: {} }) },
      notice: (code, message) => void (notices.set(code, message), raised.push(message)),
      withdraw: (code) => void notices.delete(code),
      telegram: (_title, body) => void tg.push(body),
      quota: { fetch: (async () => new Response(JSON.stringify({ used, limit: 100, remaining: 100 - used, upstream: null }))) as unknown as typeof fetch, now: () => clock },
    });
    const at = async (pct: number) => {
      used = pct;
      clock += 5 * 60_000;
      w.expiryTick();
      await Bun.sleep(20);
    };
    await at(80);
    await at(82);
    expect([raised.length, tg.length]).toEqual([1, 1]);
    await at(95);
    await at(97);
    expect([raised.length, tg.length, notices.size]).toEqual([2, 2, 1]);
    expect(tg.map((t) => t.match(/\d+%/)![0])).toEqual(["80%", "95%"]);
    await at(5);
    expect([raised.length, tg.length, notices.size]).toEqual([2, 2, 0]);
    w.dispose();
  });
});

describe("a kept message that waits for a connection", () => {
  test("has an exhausted entry checked before its reset time, on the parked chats' spacing", async () => {
    const port = memPort([tokenEntry("a", TOKENS.a)]);
    const start = Date.parse("2026-12-25T03:00:00Z");
    port.health_.set("a", { fp: "fp-AA", status: "exhausted", until: new Date(start + 24 * 3_600_000).toISOString() });
    const reg = { useConnections: () => undefined, list: () => [], keptWaiting: () => true, pumpLine: () => undefined };
    let calls = 0;
    const w = wireConnections(reg as never, {
      notify: () => undefined, log: () => undefined, port, reminded: { read: () => ({}), write: () => undefined }, env: {},
      probe: async () => (calls++, { ok: false, message: "", fp: null, latencyMs: 1, errorClass: "rate_limit" as const }),
      watchStore: { read: () => ({}), write: () => undefined }, reapply: async () => undefined,
      watch: { refresh: async () => ({ added: [], latestChanged: [], ran: false }), latest: () => ({}), tiers: async () => ({ tiers: { think: "a", work: "w", basic: "b" }, auto: {} }) },
    });
    const at = async (seconds: number) => {
      setSystemTime(new Date(start + seconds * 1000));
      w.expiryTick();
      await Bun.sleep(10);
      return calls;
    };
    try {
      expect([await at(0), await at(30), await at(60), await at(90)]).toEqual([0, 0, 1, 1]);
    } finally {
      setSystemTime();
      w.dispose();
    }
  });
});

describe("outage alerts in the wiring", () => {
  test("an all-fail park alerts once (a second one is deduped) and the heal is told once", async () => {
    const port = memPort([tokenEntry("a", TOKENS.a)]);
    const recs = [rec("m1", "a", 1), rec("m2", "a", 2)].map((r) => ({ ...r, conn: { ...r.conn!, fp: port.fp(port.entries[0]!) } })); // stamped with A's token
    const reg = {
      useConnections: () => undefined, list: () => recs.map((r) => ({ ...r })), lastTurnUuid: () => null, noteTurn: () => undefined, childStderr: () => "",
      recordExit: () => undefined, resendTurn: async () => true, applyConnections: async () => ({ restarted: 0, pending: 0 }), sendNote: async () => undefined, workerControl: () => ({ workers: { list: () => [] } }),
      stop: async (id: string) => Object.assign(recs.find((r) => r.id === id)!, { pid: null, exit: { code: 0, signal: null, at: "x", reason: "connection" } }),
    };
    let up = false;
    const probe = async () => ({ ok: up, message: "", fp: null, latencyMs: 1, errorClass: up ? null : ("auth" as const) });
    const notes: string[] = [];
    let saved = { sent: {}, open: null } as { sent: Record<string, number>; open: string | null };
    const alertStore = { load: () => saved, save: (s: typeof saved) => void (saved = s) };
    const tg: string[][] = [];
    const w = wireConnections(reg as never, { notify: (t) => void notes.push(t), telegram: (t, b) => void tg.push([t, b]), log: () => undefined, port, reminded: { read: () => ({}), write: () => undefined }, env: {}, probe, alertStore: alertStore as never });
    const r401 = { type: "message", msgId: "x", text: "", toolUses: [], error: "authentication_failed" };
    for (const id of ["m1", "m2"]) {
      w.onEvent({ type: "ev", managerId: id, ev: r401 });
      await Bun.sleep(0);
    }
    const alertsSent = () => notes.filter((n) => n.startsWith("Every Claude connection was rejected"));
    expect(alertsSent()).toHaveLength(1);
    expect(port.health_.get("a")?.status).toBe("dead");
    expect(tg).toHaveLength(1); // one owner Telegram message for the whole outage, result first, then the one action
    expect(tg[0]![0]).toBe("Semua koneksi Claude gagal (token ditolak).");
    expect(tg[0]![1]).toContain("ganti token di Settings › Claude");
    up = true; // the token works again; the owner's save rechecks it
    await w.handlers["connections.apply"]({} as never);
    await Bun.sleep(0);
    expect(notes.filter((n) => n.startsWith("Kembali normal"))).toEqual(["Kembali normal: Claude connection A works again; 1 chat resumed."]);
    expect(alertsSent()).toHaveLength(1);
    expect(tg.slice(1)).toEqual([["Koneksi Claude kembali normal.", "Manager lanjut."]]);
    w.dispose();
  });

  test("a new model reaches the app (Open Models), Telegram and the OS notification once, and a moved tier re-applies settings", async () => {
    const port = memPort([tokenEntry("a", TOKENS.a)]);
    const reg = { useConnections: () => undefined, list: () => [], lastTurnUuid: () => null, noteTurn: () => undefined, workerControl: () => ({ workers: { list: () => [] } }) };
    const notices: [string, string, unknown][] = [];
    const os: string[] = [];
    const tg: string[][] = [];
    const reapplied: number[] = [];
    let state = {} as Record<string, { checkedAt: number; newTold: string[]; goneTold: string[] }>;
    const result = { added: [{ id: "claude-opus-5-6", family: "opus" as const, display_name: null, created_at: null, lifecycle: "active", sources: ["claude-code" as const], first_seen: "x" }], latestChanged: ["think" as const], ran: true };
    const probe = async () => ({ ok: true, message: "", fp: null, latencyMs: 1, errorClass: null });
    const w = wireConnections(reg as never, {
      notify: (t) => void os.push(t), telegram: (t, b) => void tg.push([t, b]), log: () => undefined, port, reminded: { read: () => ({}), write: () => undefined }, env: {}, probe,
      notice: (code, message, action) => void notices.push([code, message, action]),
      watchStore: { read: () => state, write: (s) => void (state = s) }, reapply: async () => void reapplied.push(1),
      watch: { refresh: async () => result, latest: () => ({ opus: "claude-opus-5-6" }), tiers: async () => ({ tiers: { think: "claude-opus-5-5", work: "w", basic: "b" }, auto: {} }) },
    });
    w.expiryTick();
    await Bun.sleep(20);
    const action = { label: "Open Models", verb: "models.page", args: {} };
    expect(notices.map((n) => n.slice(0, 2))).toEqual([
      ["model-new:claude-opus-5-6", "Model baru: claude-opus-5-6."],
      ["model-tier:think:claude-opus-5-6", "Think masih claude-opus-5-5; ada claude-opus-5-6. Ganti di Settings › Models."],
    ]);
    expect(notices.every((n) => JSON.stringify(n[2]) === JSON.stringify(action))).toBe(true);
    expect(os).toContain("Model baru: claude-opus-5-6.");
    expect(tg.map((t) => t[1])).toEqual(["Model baru: claude-opus-5-6.", "Think masih claude-opus-5-5; ada claude-opus-5-6. Ganti di Settings › Models."]);
    expect(reapplied).toEqual([1]);
    w.expiryTick(); // the same result again: told once, but the tier still moved this run
    await Bun.sleep(20);
    expect(notices).toHaveLength(2);
    expect(os.filter((l) => l.startsWith("Model baru"))).toHaveLength(1);
    w.dispose();
  });

  test("on a node the model-watch alert is filed as a report", async () => {
    joinRole("office", { id: "p1", name: "laptop" });
    const port = memPort([tokenEntry("a", TOKENS.a)]);
    const reg = { useConnections: () => undefined, list: () => [], lastTurnUuid: () => null, noteTurn: () => undefined, workerControl: () => ({ workers: { list: () => [] } }) };
    let state = {} as Record<string, { checkedAt: number; newTold: string[]; goneTold: string[] }>;
    const result = { added: [{ id: "claude-opus-5-6", family: "opus" as const, display_name: null, created_at: null, lifecycle: "active", sources: ["claude-code" as const], first_seen: "x" }], latestChanged: [], ran: true };
    const probe = async () => ({ ok: true, message: "", fp: null, latencyMs: 1, errorClass: null });
    const w = wireConnections(reg as never, {
      notify: () => undefined, telegram: () => "node", log: () => undefined, port, reminded: { read: () => ({}), write: () => undefined }, env: {}, probe,
      watchStore: { read: () => state, write: (s) => void (state = s) }, reapply: async () => undefined,
      watch: { refresh: async () => result, latest: () => ({}), tiers: async () => ({ tiers: { think: "a", work: "w", basic: "b" }, auto: {} }) },
    });
    w.expiryTick();
    await Bun.sleep(20);
    const db = openNodesDb();
    try {
      expect(db.query<{ n: number }, []>("SELECT count(*) AS n FROM outbox").get()!.n).toBe(1);
    } finally {
      db.close();
    }
    w.dispose();
  });

  test("a corrupt caps file never throws from an alert emit and the entry is still marked dead", async () => {
    const path = join(ctx.home, "connection.caps.json");
    writeFileSync(path, "{not json");
    const port = memPort([tokenEntry("a", TOKENS.a)]);
    const recs = [rec("m1", "a", 1)].map((r) => ({ ...r, conn: { ...r.conn!, fp: port.fp(port.entries[0]!) } }));
    const reg = {
      useConnections: () => undefined, list: () => recs.map((r) => ({ ...r })), lastTurnUuid: () => null, noteTurn: () => undefined, childStderr: () => "",
      recordExit: () => undefined, resendTurn: async () => true, applyConnections: async () => ({ restarted: 0, pending: 0 }), sendNote: async () => undefined, workerControl: () => ({ workers: { list: () => [] } }),
      stop: async (id: string) => Object.assign(recs.find((r) => r.id === id)!, { pid: null, exit: { code: 0, signal: null, at: "x", reason: "connection" } }),
      visionAvoid: () => { throw new Error("unexpected caps failure"); }, // even a store failing unexpectedly is ignored
    };
    const notes: string[] = [];
    const probe = async () => ({ ok: false, message: "", fp: null, latencyMs: 1, errorClass: "auth" as const });
    const w = wireConnections(reg as never, { notify: (t) => void notes.push(t), log: () => undefined, port, reminded: { read: () => ({}), write: () => undefined }, env: {}, probe, capsStore: fileCapsStore(path) });
    w.onEvent({ type: "ev", managerId: "m1", ev: { type: "message", msgId: "x", text: "", toolUses: [], error: "authentication_failed" } });
    await Bun.sleep(0);
    expect(port.health_.get("a")?.status).toBe("dead");
    expect(notes.some((n) => n.startsWith("Every Claude connection was rejected"))).toBe(true);
    w.dispose();
  });
});

describe("connections.look (the card beside a chat)", () => {
  function world() {
    const port = memPort([tokenEntry("a", TOKENS.a), tokenEntry("b", TOKENS.b)]);
    const recs = [rec("m1", "b", 1), rec("m2", "b", null)];
    const asked: string[] = [];
    const fetch = (async (_: string, init: RequestInit) => {
      asked.push((init.headers as Record<string, string>)["x-api-key"]!.slice(-2));
      return Response.json({ used: 1, limit: 10, remaining: 9, upstream: null });
    }) as unknown as typeof globalThis.fetch;
    const reg = { useConnections: () => undefined, list: () => recs };
    const w = wireConnections(reg as never, { notify: () => undefined, log: () => undefined, port, reminded: { read: () => ({}), write: () => undefined }, env: {}, quota: { fetch } });
    const look = (managerId?: string) => w.handlers["connections.look"]({ managerId });
    return { port, recs, asked, look, w };
  }

  test("the running chat's own entry, and the new one right after a switch", async () => {
    const t = world();
    expect(await t.look("m1")).toEqual({ id: "b", inUse: true, told: "quota" });
    t.recs[0]!.conn = { ...t.recs[0]!.conn!, id: "a" };
    expect(await t.look("m1")).toEqual({ id: "a", inUse: true, told: "quota" });
    expect(t.asked).toEqual(["BB", "AA"]);
    t.w.dispose();
  });

  test("no running chat, no id, an unknown or a very long one: the next pick, not in use", async () => {
    const t = world();
    for (const id of [undefined, "m2", "nope", "x".repeat(300)]) expect(await t.look(id)).toEqual({ id: "a", inUse: false, told: "quota" });
    expect(t.asked).toEqual(["AA"]);
    t.w.dispose();
  });

  test("a settings-file connection or an empty list has no entry", async () => {
    const t = world();
    t.recs[0]!.conn = { ...t.recs[0]!.conn!, source: "settings:user" };
    expect(await t.look("m1")).toEqual({ id: null, inUse: false, told: "untold" });
    t.recs[1]!.conn = { ...t.recs[1]!.conn!, source: "settings:user" }; // not running: it starts on the file again
    expect(await t.look("m2")).toEqual({ id: null, inUse: false, told: "untold" });
    t.port.entries = [];
    expect(await t.look()).toEqual({ id: null, inUse: false, told: "untold" });
    expect(t.asked).toEqual([]);
    t.w.dispose();
  });
});
