import { afterEach, beforeEach, expect, test } from "bun:test";
import { existsSync, rmSync } from "node:fs";
import { join } from "node:path";
import type { DesktopAudit } from "../src/desktop/desktop.audit.ts";
import { type Helper, HelperError, type HelperEvent, type HelperMethod } from "../src/desktop/desktop.client.ts";
import type { DisableResult, EnableResult } from "../src/desktop/desktop.install.ts";
import type { Act, ActResult, Agent, AgentCall, DesktopNote, Grants, Probe, Reason, Target } from "../src/desktop/desktop.types.ts";
import { setCurrentLang } from "../src/lang/lang.ts";
import { createDesktopBroker, desktop } from "../src/server/desktop.broker.ts";
import { type BrokerDeps, realBrokerDeps } from "../src/server/desktop.deps.ts";
import { askTitle } from "../src/server/desktop.say.ts";
import { SAY } from "../src/web/lib/desktop.ts";
import { useTempHome } from "./test.home.ts";
import { expectMode } from "./test.platform.ts";

// The broker with a fake helper, clock and Mac. "never" = the helper is dead: it takes the call and stays silent.

const home = useTempHome();
const A: Agent = { id: "agent-a", name: "Alpha" };
const B: Agent = { id: "agent-b", name: "Beta" };
const C: Agent = { id: "agent-c", name: "Gamma" };
const NEVER = new Promise<never>(() => {});
const MIN = 60_000;

const target = (name: string, over: Partial<Target> = {}): Target => ({ role: "AXButton", subrole: "", name, help: "", context: [], secure: false, trash: false, ...over });
const probeOf = (name: string, over: Partial<Probe> = {}): Probe => ({ hash: `h-${name}`, spot: `s-${name}`, pid: 1, app: "Mail", bundleId: "com.apple.mail", title: "Inbox", target: target(name), crop: "Y3JvcA==", ...over });

type Reply = Record<string, unknown> | Promise<Record<string, unknown>>;
interface Call { m: HelperMethod; fields: Record<string, unknown> }

/** Lets every promise that can settle do so; nothing in here waits for a timer. */
const settle = async () => {
  for (let i = 0; i < 60; i++) await Promise.resolve();
};

function makeRig(over: Partial<BrokerDeps> = {}) {
  let now = 1_000_000;
  let ticker: (() => void) | null = null;
  let snaps = 0;
  const rig = {
    calls: [] as Call[],
    connects: 0,
    enables: 0,
    disables: 0,
    resets: [] as string[],
    panes: [] as string[],
    audits: [] as DesktopAudit[],
    note: null as DesktopNote | null,
    noteClears: 0,
    stoppedFile: false,
    grants: { ax: true, screen: true } as Grants,
    helperVersion: "1",
    refuseConnect: false,
    config: { enabled: true, lang: "en" as "en" | "id" },
    configBroken: false,
    probe: probeOf("Reload"),
    disableResult: { ok: true } as DisableResult,
    enableResult: { ok: true } as EnableResult,
    oldRow: false as boolean | null,
    /** Replaces the helper's answer to one method. */
    on: {} as Partial<Record<HelperMethod, (fields: Record<string, unknown>) => Reply>>,
    emit: (_: HelperEvent) => {},
    /** The helper process ends: open calls fail, then the event. */
    die: () => {},
    count: (m: HelperMethod) => rig.calls.filter((c) => c.m === m).length,
    last: (m: HelperMethod) => rig.calls.findLast((c) => c.m === m)?.fields,
    async advance(ms: number, step = 1_000) {
      for (let left = ms; left > 0; left -= step) {
        now += Math.min(step, left);
        ticker?.();
        await settle();
      }
    },
    /** Time passes and nothing runs, as while the Mac sleeps. */
    skip: (ms: number) => void (now += ms),
    ticking: () => ticker !== null,
  };
  const defaults: Record<HelperMethod, () => Reply> = {
    hello: () => ({ version: rig.helperVersion, grants: { ...rig.grants } }),
    grants: () => ({ ...rig.grants }),
    see: () => ({ snap: { id: `snap-${++snaps}`, app: "Mail", bundleId: "com.apple.mail", windowId: 1, title: "Inbox", display: {}, nodes: [], image: "cGlj" } }),
    probe: () => ({ probe: rig.probe }),
    act: () => ({}),
    frame: () => ({ data: "ZnJhbWU=", w: 10, h: 5 }),
    "ask-grant": () => ({}), card: () => ({}), "card-close": () => ({}), stop: () => ({}), resume: () => ({}), quit: () => ({}),
  };
  const deps: BrokerDeps = {
    now: () => now,
    every(_ms, fn) {
      ticker = fn;
      return () => (ticker = null);
    },
    supported: () => true,
    supervised: () => true,
    config() {
      if (rig.configBroken) throw new Error("config.json: broken");
      return rig.config;
    },
    async connect(onEvent) {
      rig.connects++;
      if (rig.refuseConnect) throw new HelperError("helper", "cannot connect");
      let open = true;
      const pending = new Set<(e: Error) => void>();
      const helper: Helper = {
        call: <T>(m: HelperMethod, fields: Record<string, unknown> = {}) =>
          new Promise<T>((resolve, reject) => {
            if (!open) return reject(new HelperError("helper", "closed"));
            rig.calls.push({ m, fields });
            pending.add(reject);
            // As the real client: the reply is dropped once the connection is gone.
            Promise.resolve().then(() => (rig.on[m] ?? defaults[m])(fields)).then((v) => resolve(v as T), reject).finally(() => pending.delete(reject));
          }),
        close() {
          open = false;
          for (const reject of pending) reject(new HelperError("helper", "closed"));
        },
      };
      rig.emit = (e) => open && onEvent(e);
      rig.die = () => {
        if (!open) return;
        helper.close();
        onEvent({ ev: "gone" });
      };
      return helper;
    },
    version: () => "1",
    async enable() {
      rig.enables++;
      if (rig.enableResult.ok) rig.config = { ...rig.config, enabled: true };
      return rig.enableResult;
    },
    async disable() {
      rig.disables++;
      rig.config = { ...rig.config, enabled: false };
      return rig.disableResult;
    },
    async resetGrant(which) {
      rig.resets.push(which);
      return true;
    },
    oldRowOn: () => rig.oldRow,
    async openPane(which) {
      rig.panes.push(which);
    },
    audit: (line) => void rig.audits.push(line),
    note: { write: (n) => void (rig.note = n), clear: () => ((rig.note = null), void rig.noteClears++) },
    stopped: { read: () => rig.stoppedFile, write: () => void (rig.stoppedFile = true), clear: () => void (rig.stoppedFile = false) },
    ...over,
  };
  return { ...rig, rig, deps, broker: createDesktopBroker(deps) };
}

type Rig = ReturnType<typeof makeRig>;
const saved = { error: console.error, warn: console.warn };
let logged: string[] = [];
beforeEach(() => {
  logged = [];
  console.error = console.warn = (...a: unknown[]) => void logged.push(a.join(" "));
});
afterEach(() => {
  Object.assign(console, saved);
  setCurrentLang("en");
});

const why = (r: ActResult): Reason | "ok" | "held" => (r.ok ? "ok" : "held" in r ? "held" : r.refused);
const click = (snap: string, ref = 1): Act => ({ verb: "click", snap, at: { ref } });
const see = async (r: Rig, agent = A) => {
  const got = await r.broker.agent({ agent, do: "see", image: true });
  if (!got.ok || !got.snap) throw new Error(`see was refused: ${JSON.stringify(got)}`);
  return got.snap.id;
};
const act = (r: Rig, a: Act, agent = A) => r.broker.agent({ agent, do: "act", act: a });
const wait = (r: Rig, agent = A) => r.broker.agent({ agent, do: "wait" });
/** An open question for "Send". */
async function ask(r: Rig, agent = A) {
  r.rig.probe = probeOf("Send");
  const got = await act(r, click(await see(r, agent)), agent);
  if (got.ok || !("held" in got)) throw new Error(`not asked: ${JSON.stringify(got)}`);
  return got.held;
}

// ---- case 1, 2: the owner's answer ----

test("a Yes on the card lets the same action go once; the next time he is asked again", async () => {
  const r = makeRig();
  const held = await ask(r);
  expect(held.crop).toBeUndefined();
  expect(r.rig.last("card")).toMatchObject({ ask: held.id, kind: "ask", title: 'Click "Send" in Mail?', lang: "en", crop: "Y3JvcA==" });
  expect(r.rig.note).toMatchObject({ kind: "ask", id: held.id, verb: "click", name: "Send", app: "Mail" });
  expect(why(await wait(r))).toBe("asking");
  r.rig.emit({ ev: "card", ask: held.id, yes: true });
  r.rig.emit({ ev: "card", ask: held.id, yes: true }); // twice counts once
  expect(r.rig.note).toBeNull();
  expect(await wait(r)).toEqual({ ok: true });
  const snap = await see(r);
  expect(await act(r, click(snap))).toEqual({ ok: true });
  expect(r.rig.last("act")).toEqual({ act: click(snap), expect: "h-Send" });
  expect(why(await act(r, click(snap)))).toBe("held");
  expect(r.rig.count("act")).toBe(1);
  expect(r.rig.audits.map((a) => `${a.verb}:${a.decision}`)).toEqual(["see:allow", "click:ask", "answer:allow", "see:allow", "click:allow", "click:ask"]);
  expect(JSON.stringify(r.rig.audits)).not.toContain("Send");
});

test("a Yes serves no other agent, and is gone after two minutes", async () => {
  const r = makeRig();
  const held = await ask(r);
  expect(r.broker.answer(held.id, true)).toBe(true);
  await r.broker.agent({ agent: A, do: "release" });
  expect(why(await act(r, click(await see(r, B)), B))).toBe("held");
  await r.broker.agent({ agent: B, do: "release" });
  await r.rig.advance(2 * MIN);
  expect(why(await act(r, click(await see(r))))).toBe("held");
});

test("No: that action is denied, wait says so once, and the page has what was not done", async () => {
  const r = makeRig();
  const held = await ask(r);
  r.rig.emit({ ev: "card", ask: held.id, yes: false });
  expect(r.broker.view()).toMatchObject({ ask: null, notDone: "Send", state: "working" });
  expect(why(await wait(r))).toBe("denied");
  expect(await wait(r)).toEqual({ ok: true });
  expect(why(await act(r, click(await see(r))))).toBe("denied");
  expect(r.rig.count("act")).toBe(0);
  r.rig.probe = probeOf("Delete");
  expect(why(await act(r, click(await see(r))))).toBe("held"); // another action is asked, and the old sentence goes
  expect(r.broker.view().notDone).toBeNull();
});

test("no answer in 10 minutes is a No, without any event of the helper", async () => {
  const r = makeRig();
  const held = await ask(r);
  await r.rig.advance(10 * MIN);
  expect(r.broker.answer(held.id, true)).toBe(false);
  expect(r.broker.view().notDone).toBe("Send");
  expect(why(await wait(r))).toBe("denied");
  expect(why(await act(r, click(await see(r))))).toBe("denied");
  await r.rig.advance(10 * MIN);
  expect(why(await act(r, click(await see(r))))).toBe("held");
});

test("a Yes that comes after the 10 minutes counts for nothing, even when no timer ran", async () => {
  const r = makeRig();
  const held = await ask(r);
  r.rig.skip(10 * MIN);
  r.rig.emit({ ev: "card", ask: held.id, yes: true });
  expect(r.broker.view().notDone).toBe("Send");
});

// ---- case 3: Stop ----

test("Stop during an action answers the agent at once and is told to the helper", async () => {
  const r = makeRig();
  const snap = await see(r);
  r.rig.on.act = () => NEVER;
  const running = act(r, click(snap));
  await settle();
  expect(r.rig.count("act")).toBe(1);
  r.broker.stop();
  expect(r.broker.view()).toMatchObject({ state: "stopped", user: null, queue: [], ask: null, action: null, seen: null });
  expect(why(await running)).toBe("stopped");
  expect(r.rig.count("stop")).toBe(1);
  expect(r.rig.stoppedFile).toBe(true);
});

test("Stop closes an open question: a later Yes finds nothing", async () => {
  const r = makeRig();
  const held = await ask(r);
  r.rig.emit({ ev: "stop" }); // Esc on the Mac
  expect(r.rig.note).toBeNull();
  expect(r.broker.answer(held.id, true)).toBe(false);
  expect(why(await wait(r))).toBe("stopped");
});

test("Stop answers three waiting agents at once, with a dead helper too", async () => {
  const r = makeRig();
  await see(r);
  for (const m of ["see", "stop", "card-close"] as const) r.rig.on[m] = () => NEVER;
  const all = [A, A, A].map((agent) => r.broker.agent({ agent, do: "see", image: true }));
  expect(why(await wait(r, B))).toBe("busy");
  await settle();
  r.broker.stop();
  expect((await Promise.all(all)).map(why)).toEqual(["stopped", "stopped", "stopped"]);
  expect(why(await wait(r, B))).toBe("stopped");
  expect(r.rig.count("see")).toBe(2); // the first one and the one that hung
  expect(r.rig.audits.filter((a) => a.verb === "stop")).toHaveLength(1);
  r.broker.stop();
  expect(r.rig.audits.filter((a) => a.verb === "stop")).toHaveLength(1);
});

test("Stop answers an agent that still waits for the connection", async () => {
  const r = makeRig();
  r.rig.on.hello = () => NEVER;
  const waiting = r.broker.agent({ agent: A, do: "see", image: true });
  await settle();
  r.broker.stop();
  expect(why(await waiting)).toBe("stopped");
});

test("work begun before a Stop does not go on after it was allowed again", async () => {
  const r = makeRig();
  const snap = await see(r);
  let answer = (_: Record<string, unknown>) => {};
  r.rig.on.probe = () => new Promise((resolve) => (answer = resolve));
  const running = act(r, click(snap));
  await settle();
  r.broker.stop();
  expect(await r.broker.allow(true)).toBe("done");
  answer({ probe: r.rig.probe });
  expect(why(await running)).toBe("see-first");
  expect(r.rig.count("act")).toBe(0);
  expect(why(await act(r, click(snap)))).toBe("see-first");
});

test("a restart keeps the Stop; the new helper is told; only the owner lifts it", async () => {
  const before = makeRig();
  await see(before);
  before.broker.stop();
  const r = makeRig();
  r.rig.stoppedFile = true;
  expect(why(await r.broker.agent({ agent: A, do: "see", image: true }))).toBe("stopped");
  expect((await r.broker.status()).state).toBe("stopped");
  expect(r.rig.count("stop")).toBeGreaterThan(0);
  expect(await r.broker.allow(false)).toBe("card");
  const card = r.rig.last("card")!;
  expect(card).toMatchObject({ kind: "allow", title: "Let agents use this Mac again?" });
  expect(r.broker.view().state).toBe("stopped");
  r.rig.emit({ ev: "card", ask: "another", yes: true });
  expect(r.broker.view().state).toBe("stopped");
  r.rig.emit({ ev: "card", ask: card.ask as string, yes: true });
  expect(r.broker.view().state).toBe("ready");
  expect(r.rig.stoppedFile).toBe(false);
  expect(r.rig.count("resume")).toBe(1);
  await see(r);
});

test("the card of Allow again: No keeps the Stop, and it ends after 10 minutes", async () => {
  const r = makeRig();
  await see(r);
  r.broker.stop();
  await r.broker.allow(false);
  r.rig.emit({ ev: "card", ask: r.rig.last("card")!.ask as string, yes: false });
  expect(r.broker.view().state).toBe("stopped");
  await r.broker.allow(false);
  const late = r.rig.last("card")!.ask as string;
  r.rig.skip(10 * MIN);
  r.rig.emit({ ev: "card", ask: late, yes: true });
  expect(r.broker.view().state).toBe("stopped");
  r.rig.on.card = () => Promise.reject(new HelperError("permission", "Accessibility is off"));
  await expect(r.broker.allow(false)).rejects.toThrow("show the card on this Mac: Accessibility is off");
});

// ---- case 4: the owner has the mouse ----

test("the owner moves the mouse between probe and act: not sent, paused, then the agent looks again", async () => {
  const r = makeRig();
  const snap = await see(r);
  r.rig.on.probe = () => {
    r.rig.emit({ ev: "owner" });
    return { probe: r.rig.probe };
  };
  const got = await act(r, click(snap));
  expect(why(got)).toBe("paused");
  expect(r.rig.count("act")).toBe(0);
  expect(r.broker.view().state).toBe("paused");
  await r.rig.advance(4_000);
  r.rig.emit({ ev: "owner" });
  await r.rig.advance(4_000);
  expect(why(await wait(r))).toBe("paused");
  await r.rig.advance(1_000);
  expect(await wait(r)).toEqual({ ok: true });
  expect(why(await act(r, click(snap)))).toBe("see-first");
});

test("typing cut off by the owner says how much was typed, and is not repeated", async () => {
  const r = makeRig();
  r.rig.probe = probeOf("Subject", { target: target("Subject", { role: "AXTextField" }) });
  const snap = await see(r);
  r.rig.on.act = () => Promise.reject(new HelperError("paused", "The owner has the mouse.", 7));
  expect(await act(r, { verb: "type", snap, text: "very private words" })).toMatchObject({ refused: "paused", typed: 7 });
  expect(r.rig.count("act")).toBe(1);
  expect(r.rig.audits.at(-1)).toMatchObject({ verb: "type", decision: "allow", typed: 7, note: "paused" });
  expect(JSON.stringify([r.rig.audits, logged])).not.toContain("private");
});

test("a locked Mac: nothing is done, the holder keeps its place, the card comes back after unlocking", async () => {
  const r = makeRig();
  const held = await ask(r);
  r.rig.emit({ ev: "screen", locked: true });
  expect(r.broker.view().state).toBe("locked");
  expect(why(await wait(r))).toBe("locked");
  await r.rig.advance(5 * MIN);
  expect(r.broker.view().user).toEqual(A);
  const cards = r.rig.count("card");
  r.rig.emit({ ev: "screen", locked: false });
  expect(r.rig.count("card")).toBe(cards + 1);
  expect(r.rig.last("card")!.ask).toBe(held.id);
});

// ---- case 5: two agents ----

test("the second agent waits in line and is served after release", async () => {
  const r = makeRig();
  const snap = await see(r);
  const second = await r.broker.agent({ agent: B, do: "see", image: true });
  expect(second).toMatchObject({ refused: "busy", message: "Alpha is using the Mac. You are number 1." });
  expect(await wait(r, C)).toMatchObject({ message: "Alpha is using the Mac. You are number 2." });
  expect(r.broker.view()).toMatchObject({ user: A, queue: [B, C], state: "working" });
  expect(await r.broker.agent({ agent: A, do: "release" })).toEqual({ ok: true });
  expect(await wait(r, B)).toEqual({ ok: true });
  expect(why(await act(r, click(snap), B))).toBe("see-first");
  await see(r, B);
  expect(why(await act(r, click(snap)))).toBe("busy");
});

test("a question of 9 minutes does not cost the holder its lock; an idle holder loses it after two", async () => {
  const r = makeRig();
  const held = await ask(r);
  await wait(r, B);
  await r.rig.advance(9 * MIN);
  expect(r.broker.view()).toMatchObject({ user: A, state: "asking" });
  r.broker.answer(held.id, true);
  await r.rig.advance(2 * MIN);
  expect(r.broker.view().user).toEqual(B);
});

test("release takes its open question along", async () => {
  const r = makeRig();
  const held = await ask(r);
  await r.broker.agent({ agent: A, do: "release" });
  expect(r.rig.last("card-close")).toEqual({ ask: held.id });
  expect(r.rig.note).toBeNull();
  expect(r.broker.view()).toMatchObject({ ask: null, notDone: null, user: null });
});

// ---- case 6: permissions ----

test("a permission lost while working: refused, told, noted; back: the note goes", async () => {
  const r = makeRig();
  const snap = await see(r);
  r.rig.grants = { ax: false, screen: true };
  r.rig.on.act = () => Promise.reject(new HelperError("permission", "Accessibility is off."));
  expect(why(await act(r, click(snap)))).toBe("permission");
  await settle();
  expect(r.broker.view()).toMatchObject({ lost: "ax", state: "working" });
  expect(r.rig.note).toMatchObject({ kind: "grant", name: "ax", verb: null, agent: null });
  await r.rig.advance(1_000);
  expect(why(await wait(r))).toBe("permission");
  r.rig.emit({ ev: "grants", ax: true, screen: true });
  expect(r.broker.view().lost).toBeNull();
  expect(r.rig.note).toBeNull();
});

test("setting up: grants are asked once a second at most, a dead switch and an old row are named", async () => {
  const r = makeRig();
  r.rig.grants = { ax: false, screen: false };
  r.rig.oldRow = true;
  expect(await r.broker.status()).toMatchObject({ state: "needs-grant", hint: "old-row", lost: null });
  const asked = r.rig.count("grants");
  await r.broker.status();
  expect(r.rig.count("grants")).toBe(asked);
  await r.broker.open("ax");
  expect(r.rig.last("ask-grant")).toEqual({ which: "ax" });
  expect(r.rig.panes).toEqual(["ax"]);
  await r.rig.advance(20_000);
  expect((await r.broker.status()).hint).toBe("dead");
  await r.broker.repair("ax");
  expect(r.rig.resets).toEqual(["ax"]);
  expect(r.rig.count("quit")).toBe(1);
  expect(r.broker.view().hint).toBe("old-row");
  r.rig.grants = { ax: true, screen: false };
  await r.rig.advance(1_000);
  await r.broker.status();
  await r.broker.repair("ax"); // it works: a reset would take it away
  expect(r.rig.resets).toHaveLength(1);
  // Screen Recording: a new helper every 3 s until it is on.
  await r.broker.open("screen");
  const quits = r.rig.count("quit");
  await r.rig.advance(6_000);
  expect(r.rig.count("quit")).toBe(quits + 2);
  r.rig.grants = { ax: true, screen: true };
  await r.rig.advance(3_000);
  expect(r.broker.view()).toMatchObject({ state: "ready", hint: null });
  const after = r.rig.count("quit");
  await r.rig.advance(9_000);
  expect(r.rig.count("quit")).toBe(after);
});

// ---- case 7: the helper goes away ----

test("the connection ends during an action: refused as helper, never sent again, its Yes stays spent", async () => {
  const r = makeRig();
  const held = await ask(r);
  r.broker.answer(held.id, true);
  const snap = await see(r);
  r.rig.on.act = () => (r.rig.die(), NEVER);
  const got = await act(r, click(snap));
  expect(got).toMatchObject({ refused: "helper" });
  expect((got as { message: string }).message).toContain("part of it may be done");
  await r.rig.advance(5_000);
  expect(r.rig.count("act")).toBe(1);
  expect(r.rig.connects).toBe(2);
  expect(why(await act(r, click(snap)))).toBe("see-first");
  expect(why(await act(r, click(await see(r))))).toBe("held");
});

test("the connection ends during a question: the same card is drawn again", async () => {
  const r = makeRig();
  const held = await ask(r);
  r.rig.refuseConnect = true;
  r.rig.die();
  await settle();
  await r.rig.advance(3_000);
  expect(r.rig.connects).toBe(5); // the first, at once, and each second
  expect(r.broker.view()).toMatchObject({ state: "asking", ask: { id: held.id } });
  r.rig.refuseConnect = false;
  await r.rig.advance(1_000);
  expect(r.rig.count("card")).toBe(2);
  expect(r.rig.last("card")!.ask).toBe(held.id);
  expect(logged.filter((l) => l.includes("no connection"))).toHaveLength(1);
});

test("no helper at all: refused with a next step, and tried for 10 seconds only after a loss", async () => {
  const r = makeRig();
  r.rig.refuseConnect = true;
  expect(await r.broker.agent({ agent: A, do: "see", image: true })).toMatchObject({ refused: "helper", message: expect.stringContaining("report") });
  r.rig.refuseConnect = false;
  await see(r);
  r.rig.refuseConnect = true;
  const before = r.rig.connects;
  r.rig.die();
  await r.rig.advance(30_000);
  expect(r.rig.connects - before).toBeLessThanOrEqual(11);
});

test("another version is replaced once, when nobody holds the Mac", async () => {
  const r = makeRig();
  await see(r);
  r.rig.helperVersion = "0";
  r.rig.die(); // the new connection finds an old helper while Alpha works
  await settle();
  expect(r.rig.enables).toBe(0);
  await r.broker.agent({ agent: A, do: "release" });
  await r.rig.advance(2_000);
  expect(r.rig.enables).toBe(1);
  r.rig.die();
  await r.broker.status();
  await settle();
  expect(r.rig.enables).toBe(1);
});

test("a replacement that failed: its reason is in the log, and it is not tried again", async () => {
  const r = makeRig();
  r.rig.helperVersion = "0";
  r.rig.enableResult = { ok: false, why: "sign", detail: "no signing key" };
  await r.broker.status();
  await settle();
  expect(r.rig.enables).toBe(1);
  expect(logged.join("\n")).toContain("could not be replaced (sign): no signing key");
  expect(r.rig.count("see")).toBe(0);
  await see(r); // the old one is used as it is
  expect(r.rig.enables).toBe(1);
});

// ---- a lost connection and a Stop nobody heard ----

const losses: [string, (r: Rig) => Promise<unknown>][] = [
  ["the helper went away", async (r) => r.rig.die()],
  ["the helper was turned on anew", async (r) => {
    await r.broker.agent({ agent: A, do: "release" });
    await r.broker.enable();
  }],
  ["the helper was restarted for a permission", async (r) => {
    r.rig.emit({ ev: "grants", ax: true, screen: false });
    await r.broker.repair("screen");
    r.rig.grants = { ax: true, screen: true };
    r.rig.emit({ ev: "grants", ax: true, screen: true });
  }],
];
for (const [name, lose] of losses) {
  test(`a Yes not used yet is void once ${name}; a No stays`, async () => {
    const r = makeRig();
    const no = await ask(r);
    r.broker.answer(no.id, false);
    r.rig.probe = probeOf("Delete");
    const held = await act(r, click(await see(r)));
    if (held.ok || !("held" in held)) throw new Error("not asked");
    r.broker.answer(held.held.id, true);
    await lose(r);
    await settle();
    expect(why(await act(r, click(await see(r))))).toBe("held");
    expect(r.rig.count("act")).toBe(0);
    r.broker.answer(r.broker.view().ask!.id, true);
    r.rig.probe = probeOf("Send");
    expect(why(await act(r, click(await see(r))))).toBe("denied");
  });
}

test("Esc that no connection heard stops everything at hello, before anything else is sent", async () => {
  const r = makeRig();
  r.rig.on.hello = () => ({ version: "1", grants: r.rig.grants, stopped: true });
  expect(why(await r.broker.agent({ agent: A, do: "see", image: true }))).toBe("stopped");
  expect(r.rig.calls.map((c) => c.m)).toEqual(["hello", "stop"]);
  expect(r.rig.stoppedFile).toBe(true);
  expect(r.broker.view()).toMatchObject({ state: "stopped", user: null });
});

test("Esc told to an old helper's connection counts although that helper is replaced", async () => {
  const r = makeRig();
  let first = true;
  r.rig.on.hello = () => {
    const was = first;
    first = false;
    return was ? { version: "0", grants: r.rig.grants, stopped: true } : { version: "1", grants: r.rig.grants, stopped: false };
  };
  await r.broker.status();
  await settle();
  expect(r.rig.enables).toBe(1);
  expect(r.broker.view().state).toBe("stopped");
});

test("the connection is closed after two idle minutes, and the clock stops", async () => {
  const r = makeRig();
  await see(r);
  await r.broker.agent({ agent: A, do: "release" });
  const leave = r.broker.watching();
  await r.rig.advance(5 * MIN);
  expect(r.rig.ticking()).toBe(true);
  leave();
  leave();
  await r.rig.advance(2 * MIN + 1_000);
  expect(r.rig.ticking()).toBe(false);
  const connects = r.rig.connects;
  await see(r);
  expect(r.rig.connects).toBe(connects + 1);
});

// ---- case 8, 9: on and off ----

test("turning off while an agent works stops first, then removes", async () => {
  const order: string[] = [];
  const r = makeRig();
  const real = r.deps.disable;
  r.deps.disable = () => (order.push("disable"), real());
  const snap = await see(r);
  r.rig.on.act = () => NEVER;
  r.rig.on.stop = () => (order.push("stop"), {});
  const running = act(r, click(snap));
  await settle();
  expect(await r.broker.disable()).toEqual({ ok: true });
  expect(["stopped", "off"]).toContain(why(await running));
  expect(order.slice(0, 1)).toEqual(["stop"]);
  expect(order.at(-1)).toBe("disable");
  expect(r.rig.stoppedFile).toBe(false);
  expect(r.broker.view()).toMatchObject({ state: "off", hint: null, grants: { ax: false, screen: false } });
  expect(why(await wait(r))).toBe("off");
});

test("macOS kept a permission: off, with its hint until it is turned on again", async () => {
  const r = makeRig();
  await see(r);
  r.rig.disableResult = { ok: false, why: "reset-failed" };
  await r.broker.disable();
  expect(r.broker.view()).toMatchObject({ state: "off", hint: "reset-failed" });
  expect(await r.broker.enable()).toEqual({ ok: true });
  await settle();
  expect(r.broker.view()).toMatchObject({ state: "ready", hint: null });
});

test("hints in their order: a kept permission before the missing service, a dead switch before an old row", async () => {
  let supervised = true;
  const r = makeRig({ supervised: () => supervised });
  await see(r);
  r.rig.disableResult = { ok: false, why: "reset-failed" };
  await r.broker.disable();
  supervised = false;
  expect(r.broker.view().hint).toBe("reset-failed");
  supervised = true;
  r.rig.grants = { ax: false, screen: true };
  r.rig.oldRow = true;
  await r.broker.enable();
  await settle();
  expect(r.broker.view().hint).toBe("old-row");
  await r.broker.open("ax");
  await r.rig.advance(20_000);
  expect(r.broker.view().hint).toBe("dead");
});

test("the real Stop file: written by Stop, read by the next dashboard, removed by Allow again", async () => {
  const { stopped } = realBrokerDeps();
  const path = join(home.app, "desktop", "stopped");
  try {
    const r = makeRig({ stopped });
    await see(r);
    r.broker.stop();
    expect(existsSync(path)).toBe(true);
    expectMode(path, 0o600);
    const next = makeRig({ stopped });
    next.broker.start();
    expect(why(await wait(next))).toBe("stopped");
    expect(await next.broker.allow(true)).toBe("done");
    expect(existsSync(path)).toBe(false);
    stopped.clear(); // twice is no error
    expect(why(await wait(next))).toBe("ok");
  } finally {
    rmSync(join(home.app, "desktop"), { recursive: true, force: true });
  }
});

test("a removal that failed leaves it stopped", async () => {
  const r = makeRig();
  await see(r);
  r.deps.disable = () => Promise.reject(new Error("launchctl bootout: exit 5"));
  await expect(r.broker.disable()).rejects.toThrow("bootout");
  expect(r.broker.view().state).toBe("stopped");
});

test("without the service there is nothing to connect to, and the page can say so before he presses", async () => {
  const r = makeRig({ supervised: () => false });
  r.rig.config = { enabled: false, lang: "en" };
  expect(await r.broker.status()).toMatchObject({ state: "off", hint: "no-service" });
  expect(await r.broker.enable()).toMatchObject({ ok: false, why: "no-service" });
  r.rig.config = { enabled: true, lang: "en" };
  expect(why(await r.broker.agent({ agent: A, do: "see", image: true }))).toBe("helper");
  r.broker.start();
  expect([r.rig.connects, r.rig.enables, r.rig.noteClears]).toEqual([0, 0, 0]);
});

test("on Linux every way in ends without a helper, a file or an installer", async () => {
  const r = makeRig({ supported: () => false });
  expect(await r.broker.status()).toMatchObject({ state: "unsupported", hint: null });
  expect(await r.broker.enable()).toMatchObject({ why: "unsupported" });
  await r.broker.disable();
  r.broker.stop();
  await r.broker.allow(true);
  for (const call of [{ do: "see", image: true }, { do: "act", act: click("s") }, { do: "wait" }, { do: "release" }] as const) {
    expect(why(await r.broker.agent({ agent: A, ...call } as AgentCall))).toBe("unsupported");
  }
  await expect(r.broker.frame()).rejects.toMatchObject({ code: "off" });
  expect([r.rig.connects, r.rig.enables, r.rig.disables, r.rig.stoppedFile]).toEqual([0, 0, 0, false]);
});

test("a setting turned off elsewhere, or one that cannot be read, ends the work", async () => {
  const r = makeRig();
  const held = await ask(r);
  r.rig.config = { enabled: false, lang: "en" };
  expect(r.broker.answer(held.id, true)).toBe(false);
  expect(r.broker.view()).toMatchObject({ state: "off", user: null });
  const broken = makeRig();
  await see(broken);
  broken.rig.configBroken = true;
  expect(why(await wait(broken))).toBe("off");
  await wait(broken);
  expect(logged.filter((l) => l.includes("config.json: broken"))).toHaveLength(1);
});

// ---- case 10, 11: see and bad calls ----

test("see without a picture leaves it out of the reply only; a Stop deletes it", async () => {
  const r = makeRig();
  const got = await r.broker.agent({ agent: A, do: "see", image: false });
  expect(got.ok && got.snap && "image" in got.snap).toBe(false);
  expect(r.rig.last("see")).toEqual({ image: true });
  expect(r.broker.seen()).toMatchObject({ image: "cGlj", app: "Mail" });
  r.broker.stop();
  expect(r.broker.seen()).toBeNull();
});

test("an old, missing or foreign snap never reaches the helper", async () => {
  const r = makeRig();
  const first = await see(r);
  await see(r);
  expect(why(await act(r, click(first)))).toBe("see-first");
  expect(why(await act(r, click("nothing")))).toBe("see-first");
  expect(r.rig.count("probe")).toBe(0);
});

test("refused by rule: password field, macOS's own window, a probe nobody can read", async () => {
  const r = makeRig();
  r.rig.probe = probeOf("Password", { target: target("Password", { secure: true }) });
  expect(why(await act(r, click(await see(r))))).toBe("secure");
  r.rig.probe = probeOf("Allow", { bundleId: "com.apple.securityagent" });
  expect(why(await act(r, click(await see(r))))).toBe("never");
  r.rig.probe = { hash: "x" } as Probe;
  expect(why(await act(r, click(await see(r))))).toBe("helper");
  expect(r.rig.count("act")).toBe(0);
  expect(r.rig.audits.filter((a) => a.decision === "deny").map((a) => a.note)).toEqual(["secure", "never", "helper"]);
});

test("a Tab in the middle of a text is refused with its own sentence", async () => {
  const r = makeRig();
  r.rig.probe = probeOf("Subject", { target: target("Subject", { role: "AXTextField" }) });
  const got = await act(r, { verb: "type", snap: await see(r), text: "one\ttwo" });
  expect(got).toMatchObject({ refused: "bad-input", message: expect.stringContaining("A Tab leaves this field.") });
  expect(r.rig.count("act")).toBe(0);
});

test("every refusal says what the agent does next", async () => {
  const { refusal } = await import("../src/server/desktop.say.ts");
  const all: Reason[] = ["off", "unsupported", "permission", "locked", "busy", "paused", "asking", "stopped", "see-first", "changed", "secure", "never", "denied", "helper", "bad-input"];
  for (const reason of all) expect(refusal(reason).message).toMatch(/Wait|wait|Run|run|report|owner|You are number|Do not/);
});

// ---- the rest ----

test("the live picture: off is told by its code, and no picture leaves after turning off", async () => {
  const r = makeRig();
  expect(r.broker.enabled()).toBe(true);
  expect(await r.broker.frame()).toEqual({ data: "ZnJhbWU=", w: 10, h: 5 });
  r.rig.on.frame = () => ((r.rig.config = { enabled: false, lang: "en" }), { data: "x", w: 1, h: 1 });
  await expect(r.broker.frame()).rejects.toMatchObject({ code: "off" });
  await expect(r.broker.frame()).rejects.toMatchObject({ code: "off" });
});

test("the card says what the page says, in both languages", () => {
  for (const lang of ["en", "id"] as const) {
    setCurrentLang(lang);
    for (const verb of ["click", "drag", "scroll", "type", "key"] as const) {
      expect(askTitle({ verb, name: "Send", app: "Mail" }, lang)).toBe(SAY().question(SAY().verb[verb], "Send", "Mail"));
    }
  }
});

test("a note left by the dashboard before this one is deleted at the start", () => {
  const r = makeRig();
  r.broker.start();
  expect(r.rig.noteClears).toBe(1);
  expect(r.rig.connects).toBe(0);
});

test("a start that fails is logged and lets the dashboard go on", () => {
  const r = makeRig({ supported: () => { throw new Error("sysctl failed"); } });
  expect(() => r.broker.start()).not.toThrow();
  expect(logged).toEqual(["desktop: start: sysctl failed"]);
});

test("the one real instance wrote nothing when it was loaded", () => {
  expect(typeof desktop.enabled).toBe("function");
  expect(existsSync(join(home.app, "desktop"))).toBe(false);
});
