import type { Database } from "bun:sqlite";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { quitApp, resetPendingQuits, type QuitOpts } from "../src/machine/apps.quit.ts";
import { auditQuit } from "../src/machine/apps.quit.audit.ts";
import type { PsRow } from "../src/machine/process.scan.ts";
import { policyAuditFilePath } from "../src/policy/policy.paths.ts";
import type { AppRow, AppsView } from "../src/server/machine.types.ts";
import { APPS_CONFIRM_TTL_MS, APPS_LIST_TTL_MS, createTelegramApps, safeName } from "../src/telegram/telegram.apps.ts";
import { createCallbacks } from "../src/telegram/telegram.callbacks.ts";
import { openTelegramDb } from "../src/telegram/telegram.db.ts";
import { createInbound, type InboundDeps } from "../src/telegram/telegram.inbound.ts";
import type { OutItem, TgApi, TgMessage, TgUpdate } from "../src/telegram/telegram.types.ts";
import { useTempHome } from "./test.home.ts";

// test-only: a fake app (fake lsappinfo and ps, a recording signal) and a fake bot. No real process is signalled.
const home = useTempHome();
const NOW = 1_800_000_000_000;
const AGE = 36_000;
const OWNER = 1001;
const GIB = 1024 ** 3;
const PID = 700;
const ASN = "0x0-0x100";
const BUNDLE = "com.example.foo";
const EXE = "/Applications/Foo.app/Contents/MacOS/Foo";

const row = (over: Partial<AppRow> = {}): AppRow => ({
  asn: ASN, pid: PID, startedAt: new Date(NOW - AGE * 1000).toISOString(), bundleId: BUNDLE, name: "Foo", memBytes: 2 * GIB, freedBytes: GIB, cpu: 0, procs: 1, idleMin: 180,
  protected: null, suggest: { score: 1, extraWorkers: 1, why: "idle" }, ...over,
});

interface Call { method: string; body: Record<string, unknown> }
let db: Database;
let clock: number;

beforeEach(() => {
  db = openTelegramDb(join(home.home,`telegram-${crypto.randomUUID()}.db`));
  clock = NOW;
  resetPendingQuits();
});
afterEach(() => db.close());

function rig() {
  const state = {
    enabled: true, owner: OWNER as number | null, privacy: false, platform: "darwin", apps: [row()] as AppRow[], front: "0x0-0x999",
    alive: true, obeys: true, appName: "Foo", bundle: BUNDLE, resets: 0,
    /** Held by a test to keep the quit waiting. */
    wait: Promise.resolve() as Promise<void>,
    /** Runs as the bot takes a call, so a test can change the world meanwhile. */
    onCall: (_text: string) => {},
  };
  const calls: Call[] = [];
  const pushed: OutItem[] = [];
  const signals: [number, string][] = [];
  const delivered: string[] = [];
  const logs: string[] = [];
  const api: TgApi = { call: async <T,>(method: string, body?: unknown) => { calls.push({ method, body: body as Record<string, unknown> }); state.onCall(String((body as { text?: string }).text)); return {} as T; } } as TgApi;
  const callbacks = createCallbacks({ db, now: () => clock });
  const run = async (argv: string[]) =>
    argv[1] === "front" ? `ASN:${state.front}:\n` : ` 1) "${state.appName}" ASN:${ASN}:\n    bundleID="${state.bundle}"\n    bundle path="/Applications/Foo.app"\n    executable path="${EXE}"\n    pid = ${PID} type="Foreground" flavor=3\n`;
  const other: PsRow = { pid: 900, ppid: 1, uid: 501, ageSec: AGE, rssKb: 100, cpu: 0, stat: "S", tty: "??", command: "/bin/other" };
  const quitOpts: QuitOpts = {
    run, platform: "darwin", selfPids: [1], now: () => clock, sleep: () => state.wait,
    rows: async () => ({ supported: true, rows: state.alive ? [other, { ...other, pid: PID, ageSec: AGE + (clock - NOW) / 1000, command: EXE }] : [other] }),
    signal: (pid, sig) => { signals.push([pid, sig]); if (state.obeys) state.alive = false; },
  };
  const view = (): AppsView => ({ supported: true, apps: state.alive ? state.apps : [], availableBytes: 3.6 * GIB, cap: 1, ratio: 1, activitySince: null, metric: "footprint", scannedAt: new Date(clock).toISOString() });
  const apps = createTelegramApps({
    enabled: () => state.enabled, ownerUserId: () => state.owner, scan: async () => view(), resetScan: () => { state.resets++; }, quit: (target, who) => quitApp(target, { ...quitOpts, who }),
    audit: (who, mode, bundleId, pid, outcome) => void auditQuit(who, mode, bundleId, pid, outcome),
    privacy: () => state.privacy, get platform() { return state.platform; }, machine: () => "office", callbacks, api: () => api, push: (i) => pushed.push(i), log: (l) => logs.push(l),
  });
  const inbound = createInbound({
    apps, callbacks, api: () => api, push: (i) => pushed.push(i), log: (l) => logs.push(l), now: () => clock,
    pairing: { owner: () => ({ userId: OWNER, chatId: OWNER }), isOwner: (from: { id: number } | undefined) => from?.id === OWNER, claim: () => null } as unknown as InboundDeps["pairing"],
    target: () => "m1", managers: () => [], nameOf: () => "Central", sessionOf: (id) => id, deliver: async (_id, text) => void delivered.push(text),
    call: (async () => ({})) as unknown as InboundDeps["call"], recordOrder: () => undefined, track: () => undefined, setAfk: () => undefined, onCandidate: () => undefined,
    listen: async () => ({ text: "close Foo", notice: null }),
  });
  let update = 0;
  const say = (over: Partial<TgMessage>) =>
    inbound.onUpdate({ update_id: ++update, message: { message_id: ++update, date: clock / 1000, chat: { id: OWNER, type: "private" }, from: { id: OWNER, is_bot: false, first_name: "O" }, ...over } } as TgUpdate);
  const tap = (data: string, o: { from?: number; messageId?: number; type?: "private" | "group" } = {}) =>
    inbound.onUpdate({ update_id: ++update, callback_query: { id: "q", data, from: { id: o.from ?? OWNER, is_bot: false, first_name: "O" }, message: { message_id: o.messageId ?? 50, chat: { id: OWNER, type: o.type ?? "private" } } } } as TgUpdate);
  /** `/apps`, with the list's buttons bound to message 50 as the outbox does. */
  const list = async () => {
    await say({ text: "/apps" });
    const item = pushed.at(-1)!;
    const nonces = (item.buttons ?? []).flat().map((b) => b.callback_data);
    callbacks.bind(nonces, OWNER, 50);
    return { item, close: nonces[0]! };
  };
  const edits = () => calls.filter((c) => c.method === "editMessageText").map((c) => c.body as { text: string; reply_markup: { inline_keyboard: { text: string; callback_data: string }[][] } });
  /** The list, then the first tap: the second question's two buttons. */
  const question = async () => {
    await tap((await list()).close);
    const [yes, no] = edits().at(-1)!.reply_markup.inline_keyboard[0]!;
    return { yes: yes!.callback_data, no: no!.callback_data };
  };
  const lastText = () => edits().at(-1)!.text;
  return { state, calls, pushed, signals, delivered, logs, say, tap, list, question, edits, lastText };
}

const settled = () => Bun.sleep(5);
const audit = () => {
  try {
    return readFileSync(policyAuditFilePath(), "utf8").trim().split("\n").map((l) => JSON.parse(l) as { session_id: string; detail: { command: string } });
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw err;
  }
};
/** The audit lines written since `from`, as "<who> <what>". */
const auditSince = (from: number) => audit().slice(from).map((a) => `${a.session_id} ${a.detail.command}`);
const line = (outcome: string) => `telegram:${OWNER} ${BUNDLE} pid ${PID} ${outcome}`;

describe("two taps", () => {
  test("list, question, then the app is asked to quit and the message says so", async () => {
    const r = rig();
    const from = audit().length;
    const { item } = await r.list();
    expect(item.text).toContain("Foo · 2.0 GB · idle 3 h");
    expect(item.buttons!.map((b) => b[0]!.text)).toEqual(["Close Foo…"]);
    const { yes } = await r.question();
    expect(r.lastText()).toBe("Close Foo on office? The app may close right away without offering to save, so unsaved work can be lost.");
    expect(r.signals).toEqual([]);
    await r.tap(yes);
    await settled();
    expect(r.signals).toEqual([[PID, "SIGTERM"]]);
    expect(r.lastText()).toBe("Foo closed, about 3.6 GB free.");
    expect(r.edits().at(-1)!.reply_markup.inline_keyboard).toEqual([]);
    expect(auditSince(from)).toEqual([line("quit")]);
  });

  test("at most three apps, only suggested ones", async () => {
    const r = rig();
    r.state.apps = [1, 2, 3, 4].map((n) => row({ pid: n, name: `App${n}` })).concat(row({ pid: 9, name: "Busy", suggest: null }));
    const { item } = await r.list();
    expect(item.buttons).toHaveLength(3);
    expect(item.text).not.toContain("Busy");
  });

  test("Keep it open closes nothing and spends the other button", async () => {
    const r = rig();
    const { yes, no } = await r.question();
    await r.tap(no);
    expect(r.lastText()).toBe("Left open.");
    await r.tap(yes);
    await settled();
    expect(r.signals).toEqual([]);
  });

  test("an ignored quit is reported as such", async () => {
    const r = rig();
    r.state.obeys = false;
    const from = audit().length;
    await r.tap((await r.question()).yes);
    await settled();
    expect(r.lastText()).toBe("Foo did not close; it may be asking to save. Nothing was forced.");
    expect(r.signals).toEqual([[PID, "SIGTERM"]]);
    expect(auditSince(from)).toEqual([line("still-running")]);
  });
});

describe("refused", () => {
  test("switch off: a list without buttons, and an old button answers switched off", async () => {
    const r = rig();
    const { close } = await r.list();
    r.state.enabled = false;
    const off = await r.list();
    expect(off.item.buttons).toBeUndefined();
    expect(off.item.text).toContain("Foo");
    const from = audit().length;
    await r.tap(close);
    expect(r.lastText()).toBe("This is switched off.");
    expect(r.calls.find((c) => c.method === "answerCallbackQuery")!.body.text).toBe("This is switched off.");
    expect(auditSince(from)).toEqual([line("refused")]);
  });

  test("switched off between the two taps", async () => {
    const r = rig();
    const { yes } = await r.question();
    r.state.enabled = false;
    await r.tap(yes);
    await settled();
    expect(r.lastText()).toBe("This is switched off.");
    expect(r.signals).toEqual([]);
  });

  test("a stranger, a group chat, another message and a replay do nothing", async () => {
    const r = rig();
    const { yes } = await r.question();
    const before = r.edits().length;
    await r.tap(yes, { from: 2002 });
    await r.tap(yes, { type: "group" });
    await r.tap(yes, { messageId: 51 });
    await settled();
    expect(r.signals).toEqual([]);
    await r.tap(yes);
    await settled();
    await r.tap(yes);
    await settled();
    expect(r.signals).toHaveLength(1);
    expect(r.edits().length).toBe(before + 2); // "Closing…" and the outcome, once
  });

  test("expired buttons: the list after 10 minutes, the question after 2", async () => {
    const r = rig();
    const { close } = await r.list();
    clock += APPS_LIST_TTL_MS;
    await r.tap(close);
    expect(r.edits()).toEqual([]);
    const { yes } = await r.question();
    clock += APPS_CONFIRM_TTL_MS;
    await r.tap(yes);
    await settled();
    expect(r.signals).toEqual([]);
  });

  for (const [name, change] of [
    ["restarted under the same name", row({ pid: 701, asn: "0x0-0x200", startedAt: new Date(NOW).toISOString() })],
    ["used again", row({ idleMin: 0, suggest: null })],
    ["in front or protected", row({ protected: "in front", suggest: null })],
  ] as const) {
    test(`at the second tap the app was ${name}`, async () => {
      const r = rig();
      const { yes } = await r.question();
      r.state.apps = [change];
      const from = audit().length;
      const resets = r.state.resets;
      await r.tap(yes);
      await settled();
      expect(r.state.resets).toBeGreaterThan(resets);
      expect(r.lastText()).toContain("Nothing was closed");
      expect(r.signals).toEqual([]);
      expect(auditSince(from)).toEqual([line("refused")]);
    });
  }

  for (const [name, state] of [["came to the front", { front: ASN }], ["is protected", { bundle: "com.anthropic.claudefordesktop" }]] as const) {
    test(`the quit itself refuses an app that ${name} after the scan`, async () => {
      const r = rig();
      if ("bundle" in state) r.state.apps = [row({ bundleId: state.bundle })];
      Object.assign(r.state, state);
      const from = audit().length;
      await r.tap((await r.question()).yes);
      await settled();
      expect(r.lastText()).toBe("Foo was not closed: it changed or is protected.");
      expect(r.signals).toEqual([]);
      expect(auditSince(from)[0]).toEndWith("refused");
    });
  }

  test("privacy mode: no names, no buttons, and an old button closes nothing", async () => {
    const r = rig();
    const { close } = await r.list();
    r.state.privacy = true;
    const hidden = await r.list();
    expect(hidden.item.text).not.toContain("Foo");
    expect(hidden.item.buttons).toBeUndefined();
    await r.tap(close);
    expect(r.lastText()).toContain("Privacy mode");
  });

  test("not macOS: says it is not available", async () => {
    const r = rig();
    r.state.platform = "linux";
    const { item } = await r.list();
    expect(item.text).toBe("/apps is not available on this computer.");
    expect(item.buttons).toBeUndefined();
  });

  test("typed, spoken and forwarded words close nothing", async () => {
    const r = rig();
    await r.list();
    await r.say({ text: "close it" });
    await r.say({ text: "/apps", forward_origin: { type: "user" } } as Partial<TgMessage>);
    await r.say({ voice: { file_id: "f", duration: 1 } } as Partial<TgMessage>);
    await settled();
    expect(r.delivered).toHaveLength(3);
    expect(r.signals).toEqual([]);
    expect(r.edits()).toEqual([]);
  });
});

describe("refused late or not redeemed", () => {
  for (const [name, change, said] of [["switched off", { enabled: false }, "This is switched off."], ["put in privacy mode", { privacy: true }, "Privacy mode"], ["unpaired", { owner: null }, "This is switched off."], ["paired with another account", { owner: 2002 }, "This is switched off."]] as const) {
    test(`${name} while "Closing…" is shown: nothing is closed`, async () => {
      const r = rig();
      const { yes } = await r.question();
      r.state.onCall = (text) => { if (text.startsWith("Closing")) Object.assign(r.state, change); };
      const from = audit().length;
      await r.tap(yes);
      await settled();
      expect(r.signals).toEqual([]);
      expect(r.lastText()).toContain(said);
      expect(auditSince(from)).toEqual([line("refused")]);
    });
  }

  test("expired, replayed, moved and stranger's taps are audited; Keep it open is not", async () => {
    const r = rig();
    const { close } = await r.list();
    clock += APPS_LIST_TTL_MS;
    let from = audit().length;
    await r.tap(close);
    expect(auditSince(from)).toEqual([line("refused")]);
    const { yes, no } = await r.question();
    from = audit().length;
    await r.tap(yes, { messageId: 51 });
    const calls = r.calls.length;
    await r.tap(yes, { from: 2002 });
    expect(r.calls).toHaveLength(calls);
    expect(auditSince(from)).toEqual([line("refused"), `telegram:2002 ${BUNDLE} pid ${PID} refused`]);
    await r.tap(no);
    from = audit().length;
    await r.tap(no);
    expect(auditSince(from)).toEqual([]);
    await r.tap(yes);
    expect(auditSince(from)).toEqual([line("refused")]);
    expect(r.signals).toEqual([]);
  });

  test("presses over the rate limit add at most one line a minute", async () => {
    const r = rig();
    const { close } = await r.list();
    for (let i = 0; i < 20; i++) await r.tap("x".repeat(22));
    const from = audit().length;
    await r.tap(close);
    await r.tap(close);
    expect(auditSince(from)).toEqual([line("refused")]);
  });
});

test("the list names the computer, breaks dotted names and tells twins apart", async () => {
  const r = rig();
  r.state.apps = [row({ name: "evil.com" }), row({ pid: 1, name: "Twin", bundleId: "a.one" }), row({ pid: 2, name: "Twin", bundleId: "a.two" })];
  const { item } = await r.list();
  expect(item.text.split("\n")[0]).toBe("Apps on office not used for a while:");
  expect(item.text).not.toMatch(/\p{L}\.\p{L}/u);
  expect(item.buttons!.map((b) => b[0]!.text)).toEqual(["Close evil․com…", "Close Twin (a․one)…", "Close Twin (a․two)…"]);
});

describe("while a close waits", () => {
  test("other messages are handled and a second close is refused", async () => {
    const r = rig();
    const first = await r.question();
    let release!: () => void;
    r.state.wait = new Promise<void>((resolve) => { release = resolve; });
    r.state.obeys = false;
    // Two questions open at once, on two messages.
    await r.say({ text: "/apps" });
    const again = r.pushed.at(-1)!.buttons![0]![0]!.callback_data;
    createCallbacks({ db, now: () => clock }).bind([again], OWNER, 60);
    await r.tap(again, { messageId: 60 });
    const second = r.edits().at(-1)!.reply_markup.inline_keyboard[0]![0]!.callback_data;
    const from = audit().length;
    await r.tap(first.yes);
    await r.tap(second, { messageId: 60 });
    expect(r.lastText()).toContain("Another app is being closed");
    await r.say({ text: "hello" });
    expect(r.delivered.at(-1)).toContain("hello");
    await settled();
    expect(r.signals).toEqual([[PID, "SIGTERM"]]);
    release();
    await settled();
    expect(r.lastText()).toContain("did not close");
    expect(auditSince(from)).toEqual([line("refused"), line("still-running")]);
  });
});

test("an app name is one short line without markup or commands", async () => {
  const name = "Evil\n/stop <b>*bold*</b> [x](http://a.b) ‮" + "y".repeat(80);
  const safe = safeName(name);
  expect(safe).not.toMatch(/[\n/<>*[\]‮]/);
  expect(safe.length).toBeLessThanOrEqual(40);
  const r = rig();
  r.state.apps = [row({ name })];
  const { item } = await r.list();
  expect(item.text.split("\n")).toHaveLength(2);
  expect(item.buttons![0]![0]!.text).toBe(`Close ${safe}…`);
});
