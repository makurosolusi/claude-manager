import { afterEach, beforeEach, expect, test } from "bun:test";
import { existsSync, mkdirSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { HelperError } from "../src/desktop/desktop.client.ts";
import { OLD_HELPER, withNeeds } from "../src/desktop/desktop.controls.ts";
import { parseSteps } from "../src/desktop/desktop.steps.ts";
import { type DesktopDeps, desktopAppPath, disableDesktop, enableDesktop } from "../src/desktop/desktop.install.ts";
import { type Act, type AgentCall, type Grants, IDLE_MS, type Probe, type Reason, type Step } from "../src/desktop/desktop.types.ts";
import { unsureText } from "../src/desktop/desktop.words.ts";
import { setCurrentLang } from "../src/lang/lang.ts";
import { desktop } from "../src/server/desktop.broker.ts";
import { hostStatePath } from "../src/host/host.paths.ts";
import { realBrokerDeps } from "../src/server/desktop.deps.ts";
import { askTitle, detailLine } from "../src/server/desktop.say.ts";
import { actLimitMs } from "../src/server/desktop.step.ts";
import { askLine, SAY } from "../src/web/lib/desktop.ts";
import { A, act, ask, B, C, click, makeRig, MIN, moving, NEVER, node, NONE, probeOf, type Rig, see, settle, target, wait, why } from "./desktop.rig.ts";
import { useTempHome } from "./test.home.ts";
import { expectMode } from "./test.platform.ts";

// The broker with a fake helper, clock and Mac. "never" = the helper is dead: it takes the call and stays silent.

const home = useTempHome();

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
  expect(r.rig.last("act")).toEqual({ act: click(snap), expect: "h-Send", around: "a-Send" });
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
  expect(r.broker.view()).toMatchObject({ ask: null, notDone: { name: "Send", again: expect.any(Number) }, state: "working" });
  expect(why(await wait(r))).toBe("denied");
  expect(await wait(r)).toEqual({ ok: true });
  expect(why(await act(r, click(await see(r))))).toBe("denied");
  expect(r.rig.count("act")).toBe(0);
  r.rig.probe = probeOf("Delete");
  expect(why(await act(r, click(await see(r))))).toBe("held"); // another action is asked, and the old sentence goes
  expect(r.broker.view().notDone).toBeNull();
});

test("no answer in 10 minutes: the agent hears No once, and may ask for the same again at once", async () => {
  const r = makeRig();
  const held = await ask(r);
  await r.rig.advance(10 * MIN);
  expect(r.broker.answer(held.id, true)).toBe(false);
  expect(r.broker.view().notDone).toEqual({ name: "Send", again: null });
  expect(why(await wait(r))).toBe("denied");
  expect(await wait(r)).toEqual({ ok: true });
  expect(why(await act(r, click(await see(r))))).toBe("held");
  expect(r.rig.count("act")).toBe(0);
});

test("his No refuses that action for 10 minutes, then it is asked again", async () => {
  const r = makeRig();
  const held = await ask(r);
  r.rig.emit({ ev: "card", ask: held.id, yes: false });
  const again = r.broker.view().notDone!.again!;
  await r.rig.advance(10 * MIN - 1);
  expect(why(await act(r, click(await see(r))))).toBe("denied");
  await r.rig.advance(1);
  expect(why(await act(r, click(await see(r))))).toBe("held");
  expect(again).toBeGreaterThan(0);
});

test("a Yes that comes after the 10 minutes counts for nothing, even when no timer ran", async () => {
  const r = makeRig();
  const held = await ask(r);
  r.rig.skip(10 * MIN);
  r.rig.emit({ ev: "card", ask: held.id, yes: true });
  expect(r.broker.view().notDone).toEqual({ name: "Send", again: null });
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

test("Stop keeps who was stopped, when and which question was left; Allow again and turning off forget it", async () => {
  const r = makeRig();
  await ask(r);
  r.broker.stop();
  const first = { name: "Alpha", at: 1_000_000, undone: "Send" };
  expect(r.broker.view().halted).toEqual(first);
  r.rig.skip(MIN);
  r.broker.stop();
  expect(r.broker.view().halted).toEqual(first);
  await r.broker.allow(true);
  expect(r.broker.view().halted).toBeNull();
  await see(r);
  r.broker.stop();
  expect(r.broker.view().halted).toEqual({ name: "Alpha", at: 1_000_000 + MIN, undone: null });
  await r.broker.disable();
  expect(r.broker.view().halted).toBeNull();
});

test("Stop with nobody on the Mac stops nobody; turned off elsewhere forgets it", async () => {
  const idle = makeRig();
  idle.broker.stop();
  expect(idle.broker.view()).toMatchObject({ state: "stopped", halted: null });
  const r = makeRig();
  await see(r);
  r.broker.stop();
  r.rig.config = { ...r.rig.config, enabled: false };
  expect(r.broker.view().halted).toBeNull();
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

/** A helper that refuses every action while its card is open, as the real one does. */
function cardHelper(r: Rig) {
  let open: unknown = null;
  r.rig.on.card = (f) => ((open = f.ask), {});
  r.rig.on["card-close"] = (f) => (open === f.ask && (open = null), {});
  r.rig.on.act = () => (open ? Promise.reject(new HelperError("asking", "A question is open.")) : {});
  return { answer: (yes: boolean) => { const id = open as string; open = null; r.rig.emit({ ev: "card", ask: id, yes }); } };
}

test("allowed again from another device: the card on the Mac is closed, and the next action goes", async () => {
  const r = makeRig();
  cardHelper(r);
  await see(r);
  r.broker.stop();
  expect(await r.broker.allow(false)).toBe("card");
  const id = r.rig.last("card")!.ask;
  expect(await r.broker.allow(true)).toBe("done");
  expect(await r.broker.allow(true)).toBe("done"); // twice closes once
  expect(r.rig.calls.filter((c) => c.m === "card-close").map((c) => c.fields)).toEqual([{ ask: id }]);
  expect(r.rig.count("resume")).toBe(1);
  expect(await act(r, click(await see(r)))).toEqual({ ok: true });
});

test("a Yes on the card itself resumes once and closes no card", async () => {
  const r = makeRig();
  const card = cardHelper(r);
  await see(r);
  r.broker.stop();
  await r.broker.allow(false);
  card.answer(true);
  await settle();
  expect([r.rig.count("resume"), r.rig.count("card-close")]).toEqual([1, 0]);
  expect(await act(r, click(await see(r)))).toEqual({ ok: true });
});

test("allowed from another device while the Mac is locked, or after the card's end: no card is there to close", async () => {
  for (const end of [(r: Rig) => r.rig.emit({ ev: "screen", locked: true }), (r: Rig) => r.rig.skip(10 * MIN)]) {
    const r = makeRig();
    await see(r);
    r.broker.stop();
    await r.broker.allow(false);
    end(r);
    await r.broker.allow(true);
    expect([r.rig.count("resume"), r.rig.count("card-close")]).toEqual([1, 0]);
  }
});

// ---- the card of the choice "nothing" ----

/** The card for "nothing" is open, and how often a Yes stored it. */
async function choosing(r: Rig) {
  const seen = { stored: 0, id: "" };
  expect(await r.broker.chooseNothing(async () => void seen.stored++)).toBe("card");
  seen.id = r.rig.last("card")!.ask as string;
  expect(r.broker.view().choosing).toBe(true);
  return seen;
}

test("the card for nothing: its words in Indonesian, one card for two presses, one Yes stores once", async () => {
  const r = makeRig();
  r.rig.config = { enabled: true, lang: "id" };
  const c = await choosing(r);
  expect(r.rig.last("card")).toMatchObject({ kind: "allow", title: "Biarkan agent mengerjakan semuanya tanpa bertanya?" });
  expect(await r.broker.chooseNothing(async () => void c.stored++)).toBe("card");
  expect(r.rig.count("card")).toBe(1);
  r.rig.emit({ ev: "card", ask: c.id, yes: true });
  r.rig.emit({ ev: "card", ask: c.id, yes: true });
  expect([c.stored, r.broker.view().choosing, r.rig.count("resume")]).toEqual([1, undefined, 0]);
});

test("the card for nothing ends after a minute: a late Yes stores nothing, and the next try has a new card", async () => {
  const r = makeRig();
  const c = await choosing(r);
  await r.rig.advance(MIN);
  expect(r.broker.view().choosing).toBeUndefined();
  r.rig.emit({ ev: "card", ask: c.id, yes: true });
  expect(c.stored).toBe(0);
  expect((await choosing(r)).id).not.toBe(c.id);
});

test("Stop, turning off, a locked screen or a lost helper takes the card for nothing away; Allow again still works", async () => {
  const ends: ((r: Rig) => unknown)[] = [
    (r) => r.broker.stop(), (r) => r.broker.disable(), (r) => r.rig.emit({ ev: "screen", locked: true }), (r) => r.rig.die(),
    (r) => void (r.rig.config = { ...r.rig.config, enabled: false }),
  ];
  for (const end of ends) {
    const r = makeRig();
    await see(r);
    const c = await choosing(r);
    await end(r);
    await settle();
    expect(r.broker.view().choosing).toBeUndefined();
    r.rig.config = { ...r.rig.config, enabled: true };
    await r.broker.status();
    r.rig.emit({ ev: "screen", locked: false });
    r.rig.emit({ ev: "card", ask: c.id, yes: true });
    await r.rig.advance(2_000);
    expect([c.stored, r.rig.count("card")]).toEqual([0, 1]); // never drawn again by itself
    r.broker.stop();
    expect(await r.broker.allow(false)).toBe("card");
    expect(r.rig.last("card")!.title).toBe("Let agents use this Mac again?");
    r.rig.emit({ ev: "card", ask: r.rig.last("card")!.ask as string, yes: true });
    expect(r.broker.view().state).toBe("ready");
  }
});

test("a Stop while the card for nothing is still being drawn: no card stays, and the page hears that it was closed", async () => {
  const r = makeRig();
  let drawn = () => {};
  r.rig.on.card = () => new Promise((resolve) => (drawn = () => resolve({})));
  const going = r.broker.chooseNothing(async () => {});
  await settle();
  r.broker.stop();
  drawn();
  expect(await going).toBe("closed");
  expect(r.broker.view().choosing).toBeUndefined();
});

test("on a locked Mac there is no card for nothing", async () => {
  const r = makeRig();
  await see(r);
  r.rig.emit({ ev: "screen", locked: true });
  expect(await r.broker.chooseNothing(async () => {})).toBe("closed");
  expect([r.rig.count("card"), r.broker.view().choosing]).toEqual([0, undefined]);
});

test("Allow again takes the place of the card for nothing, from here and from another device", async () => {
  for (const elsewhere of [false, true]) {
    const r = makeRig();
    const card = cardHelper(r);
    await see(r);
    r.broker.stop();
    const c = await choosing(r);
    await r.broker.allow(elsewhere);
    expect(r.rig.calls.filter((x) => x.m === "card-close").map((x) => x.fields)).toEqual([{ ask: c.id }]);
    if (!elsewhere) card.answer(true);
    await settle();
    expect(c.stored).toBe(0);
    expect(await act(r, click(await see(r)))).toEqual({ ok: true });
  }
});

test("an agent's question takes the place of the card for nothing, and his Yes counts as ever", async () => {
  const r = makeRig();
  const card = cardHelper(r);
  r.rig.probe = probeOf("Send");
  const snap = await see(r);
  const c = await choosing(r);
  expect(await act(r, click(snap))).toMatchObject({ held: { name: "Send" } });
  expect(r.rig.last("card")).toMatchObject({ kind: "ask", name: "Send" });
  expect(r.broker.view()).toMatchObject({ state: "asking" });
  expect(r.broker.view().choosing).toBeUndefined();
  card.answer(true);
  expect(await act(r, click(snap))).toEqual({ ok: true });
  expect(c.stored).toBe(0);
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

test("hand 6: a look in front is void after his hand, also once his quiet time is over", async () => {
  const r = makeRig();
  const snap = await see(r);
  r.rig.emit({ ev: "owner" });
  expect(why(await act(r, click(snap)))).toBe("paused");
  await r.rig.advance(6_000);
  expect(why(await act(r, click(snap)))).toBe("see-first");
  expect([r.rig.count("probe"), r.rig.count("act")]).toEqual([0, 0]);
});

test("nobody holds the Mac: ready and nothing behind, also when he moved just before the release", async () => {
  const r = makeRig();
  expect(r.broker.view().behind).toBeNull();
  await see(r);
  r.rig.emit({ ev: "owner" });
  expect(r.broker.view()).toMatchObject({ state: "paused", behind: null });
  await r.broker.agent({ agent: A, do: "release" });
  expect(r.broker.view()).toMatchObject({ state: "ready", user: null, behind: null });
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

/** A helper that knows the newer fields, such as a repeated or held key. */
function newRig(): Rig {
  const r = makeRig();
  r.rig.on.hello = () => ({ version: "1", grants: { ax: true, screen: true }, speaks: 2 });
  return r;
}

const paused = (said: string) => `The owner has the mouse. ${said}Run \`desktop wait\`, then \`desktop see\`.`;

test("a text cut off by the owner after 12 characters says so", async () => {
  const r = makeRig();
  r.rig.probe = probeOf("Subject", { target: target("Subject", { role: "AXTextField" }) });
  const snap = await see(r);
  r.rig.on.act = () => Promise.reject(new HelperError("paused", "The owner has the mouse.", 12, { began: true }));
  const got = await act(r, { verb: "type", snap, text: "very private words" });
  expect(got).toMatchObject({ refused: "paused", typed: 12, message: expect.stringContaining(paused("12 characters were typed. ")) });
  expect(got).not.toHaveProperty("presses");
});

test("a key repeat cut off by the owner counts presses, never typed characters, also in the audit", async () => {
  const r = newRig();
  const snap = await see(r);
  r.rig.on.act = () => Promise.reject(new HelperError("paused", "The owner has the mouse.", 7));
  const got = await act(r, { verb: "key", snap, keys: "down", times: 20 });
  expect(got).toMatchObject({ refused: "paused", presses: 7, began: true, message: expect.stringContaining(paused("The key was pressed 7 times. ")) });
  expect(got).not.toHaveProperty("typed");
  expect(r.rig.audits.at(-1)).toMatchObject({ verb: "key", note: "paused" });
  expect(r.rig.audits.at(-1)).not.toHaveProperty("typed");
});

test("a done key repeat answers with presses and no typed", async () => {
  const r = newRig();
  const snap = await see(r);
  r.rig.on.act = () => ({ typed: 5 });
  expect(await act(r, { verb: "key", snap, keys: "right", times: 5 })).toEqual({ ok: true, presses: 5 });
  expect(r.rig.audits.at(-1)).not.toHaveProperty("typed");
});

test("a click or a drag cut off by the owner, or a text before it went out, names no count", async () => {
  for (const verb of ["click", "drag", "type"] as const) {
    const r = newRig();
    if (verb === "type") r.rig.probe = probeOf("Subject", { target: target("Subject", { role: "AXTextField" }) });
    if (verb === "drag") r.rig.probe = probeOf("Photo", { to: target("Folder") });
    const snap = await see(r);
    r.rig.on.act = () => Promise.reject(new HelperError("paused", "The owner has the mouse."));
    const given: Act = verb === "type" ? { verb, snap, text: "words" } : verb === "drag" ? { verb, snap, at: { ref: 1 }, to: { ref: 1 } } : { verb, snap, at: { ref: 1 } };
    const got = await act(r, given);
    expect([verb, got.ok || "held" in got ? "" : got.message]).toEqual([verb, expect.stringContaining(paused(""))]);
    expect(got).not.toHaveProperty("typed");
    expect(got).not.toHaveProperty("presses");
  }
});

test("a helper that falls silent during a key repeat: the step counts as begun", async () => {
  const r = newRig();
  const snap = await see(r);
  r.rig.on.act = () => Promise.reject(new HelperError("helper", "did not answer", undefined, { began: true }));
  expect(await act(r, { verb: "key", snap, keys: "down", times: 50 })).toMatchObject({ refused: "helper", began: true, message: expect.stringContaining("stopped answering during the action") });
});

test("only a step that is meant to last gets a longer limit", async () => {
  const r = newRig();
  const snap = await see(r);
  const at = { ref: 1 };
  const limit = async (given: Act) => {
    await act(r, given);
    return r.rig.calls.findLast((c) => c.m === "act")?.timeoutMs;
  };
  expect(await limit({ verb: "key", snap, keys: "right", ms: 10_000 })).toBe(19_000);
  expect(await limit({ verb: "key", snap, keys: "right", times: 50 })).toBe(13_000);
  expect(await limit({ verb: "click", snap, at, ms: 10_000 })).toBe(19_000);
  expect(await limit({ verb: "click", snap, at })).toBe(9_000);
  r.rig.probe = probeOf("Photo", { to: target("Folder") });
  expect(await limit({ verb: "drag", snap: await see(r), at, to: at, pauseMs: 5_000 })).toBe(14_000);
});

// The gate lets only a single click be held, so three held clicks never reach the helper: the sum is checked by itself.
test("three held clicks add up", () => {
  expect(actLimitMs({ verb: "click", snap: "s", at: { ref: 1 }, ms: 2_000, count: 3 })).toBe(15_000);
});

test("type, fill, set and window keep the usual limit", () => {
  const acts: Act[] = [{ verb: "type", snap: "s", text: "a" }, { verb: "fill", snap: "s", at: { ref: 1 }, text: "a" }, { verb: "set", snap: "s", at: { ref: 1 }, value: "7" }, { verb: "window", snap: "s", op: "min" }];
  expect(acts.map(actLimitMs)).toEqual([9_000, 9_000, 9_000, 9_000]);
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
  await r.rig.advance(MIN);
  await wait(r, B); // it has to keep asking to stay in line
  await r.rig.advance(MIN);
  expect(r.broker.view().user).toEqual(B);
});

test("the last agent that releases has the helper take back what it switched on, once", async () => {
  const r = makeRig();
  await see(r);
  await wait(r, B);
  await r.broker.agent({ agent: A, do: "release" });
  expect([r.broker.view().user, r.rig.count("release")]).toEqual([B, 0]); // the next one took over at once
  r.rig.on.release = () => { throw new HelperError("helper", "closed"); };
  expect(await r.broker.agent({ agent: B, do: "release" })).toEqual({ ok: true });
  expect([r.broker.view().user, r.rig.count("release"), r.rig.last("release")]).toEqual([null, 1, {}]);
  expect(await wait(r)).toEqual({ ok: true }); // nothing is left broken for the next one
  expect(r.rig.connects).toBe(1);
});

test("a holder that ran out of time, or that Stop ended, is a release too, once", async () => {
  const r = makeRig();
  await see(r);
  await r.rig.advance(3 * MIN);
  expect([r.broker.view().user, r.rig.count("release")]).toEqual([null, 1]);
  await r.broker.agent({ agent: A, do: "release" }); // it holds nothing any more
  expect(r.rig.count("release")).toBe(1);

  const next = makeRig();
  await see(next);
  await next.rig.advance(MIN);
  await wait(next, B); // in line, so it takes over when the time is up
  await next.rig.advance(MIN);
  expect([next.broker.view().user, next.rig.count("release")]).toEqual([B, 0]);
  next.broker.stop();
  expect([next.rig.count("stop"), next.rig.count("release")]).toEqual([1, 1]);
  await next.rig.advance(MIN);
  expect(next.rig.count("release")).toBe(1);

  const idle = makeRig();
  idle.broker.stop();
  expect(idle.rig.count("release")).toBe(0);
});

test("a release does not wake the helper", async () => {
  const r = makeRig();
  expect(await r.broker.agent({ agent: A, do: "release" })).toEqual({ ok: true });
  expect([r.rig.connects, r.rig.count("release")]).toEqual([0, 0]);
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

test("the helper dies while a drag is open: a new connection is made at once, which lets go of the button", async () => {
  const r = makeRig();
  r.rig.probe = { ...probeOf("Item"), to: probeOf("Folder").target };
  const snap = await see(r);
  r.rig.on.act = () => (r.rig.die(), NEVER);
  expect(why(await act(r, { verb: "drag", snap, at: { ref: 1 }, to: { ref: 2 } }))).toBe("helper");
  await settle(); // no time passes
  expect([r.rig.count("act"), r.rig.connects]).toEqual([1, 2]);
});

test("a helper that speaks 1 gets no act with a newer field, and an older act as ever", async () => {
  const r = makeRig();
  const snap = await see(r);
  for (const more of [{ count: 3 }, { button: "middle" }, { ms: 500 }, { hold: ["ctrl"] }] as const) {
    const got = await act(r, { verb: "click", snap, at: { ref: 1 }, ...more } as Act);
    expect(got).toEqual({ ok: false, refused: "helper", message: OLD_HELPER });
  }
  for (const line of [`key right x5`, `scroll "List" to bottom`, `scroll "List" to "Name"`, `scroll "List" 0,9 --hold cmd`, `drag "a" to "b" --pause 1s`, `key space --for 2s`]) {
    const read = parseSteps(`click "Reload"\n${line}`, { readSvg: () => "" });
    if (!read.ok) throw new Error(read.error);
    expect(await r.broker.agent({ agent: A, do: "run", steps: withNeeds(read.steps) })).toEqual({ ok: false, refused: "helper", message: OLD_HELPER });
  }
  expect([r.rig.count("act"), r.rig.count("find"), r.rig.count("probe")]).toEqual([0, 0, 0]);
  expect(await act(r, click(snap))).toEqual({ ok: true });
});

test("a list without a newer field goes out as before, without needs", () => {
  const read = parseSteps(`click "A"\ndouble "A" --hold cmd\nkey cmd+s\nscroll "L" 0,300\ndrag "a" to "b" --hold alt`, { readSvg: () => "" });
  if (!read.ok) throw new Error(read.error);
  expect(JSON.stringify(withNeeds(read.steps).map((s) => (s.do === "act" ? s.act : s)))).toBe(JSON.stringify([
    { verb: "click", at: { name: "A" }, button: "left", count: 1 },
    { verb: "click", at: { name: "A" }, button: "left", count: 2, hold: ["cmd"] },
    { verb: "key", keys: "cmd+s" },
    { verb: "scroll", at: { name: "L" }, dx: 0, dy: 300 },
    { verb: "drag", at: { name: "a" }, to: { name: "b" }, hold: ["alt"] },
  ]));
});

test("a failure the helper answered is told in its own words; silence is not", async () => {
  const own = "The program did not answer in time.";
  const told = async (more: { began?: true; answered?: true }, typed?: number, m: "act" | "probe" = "act") => {
    const r = makeRig();
    r.rig.probe = probeOf("List");
    const snap = await see(r);
    r.rig.on[m] = () => Promise.reject(new HelperError("helper", own, typed, more));
    const got = (await act(r, { verb: "scroll", snap, at: { ref: 0 }, dx: 0, dy: 300 })) as { refused: Reason; message: string; began?: true };
    return { ...got, act: r.rig.count("act") };
  };
  for (const m of ["act", "probe"] as const) {
    const nothing = await told({ answered: true }, undefined, m);
    expect(nothing).toEqual({ ok: false, refused: "helper", message: `${own} Run \`desktop see\` to try once more; if that fails too, report it.`, act: m === "act" ? 1 : 0 } as never);
  }
  for (const typed of [undefined, 3]) {
    const some = await told({ answered: true, began: true }, typed);
    expect(some).toMatchObject({ refused: "helper", began: true, message: `${own} Part of this step may already have happened: check before you do it again.`, act: 1 });
  }
  const silent = await told({ began: true });
  expect(silent.message).toContain("stopped answering during the action, so part of it may be done");
  expect(silent.message).not.toContain(own);
  expect(silent).toMatchObject({ refused: "helper", began: true });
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

test("another version is replaced once, when nothing needs the helper", async () => {
  const r = makeRig();
  await ask(r);
  r.rig.helperVersion = "0";
  r.rig.die(); // the new connection finds an old helper while the owner is asked
  await settle();
  await r.rig.advance(3_000);
  expect(r.rig.enables).toBe(0);
  await r.broker.agent({ agent: A, do: "release" });
  await r.rig.advance(2_000);
  expect(r.rig.enables).toBe(1);
  r.rig.die();
  await r.broker.status();
  await settle();
  expect(r.rig.enables).toBe(1);
});

/** The connection is lost while A works, and the new one finds an old helper. */
async function oldHelperInUse(): Promise<{ r: Rig; snap: string }> {
  const r = makeRig();
  await see(r);
  r.rig.helperVersion = "0";
  // macOS is still looking for a program when the connection goes: the turn is under way at the new one.
  let done = () => {};
  const find = r.deps.findApp;
  r.deps.findApp = () => new Promise((resolve) => (done = () => resolve({ similar: [] })));
  const going = r.broker.agent({ agent: A, do: "run", steps: [{ line: 1, text: "app", do: "app", name: "Notes" }] });
  await settle();
  r.rig.die();
  await settle();
  r.deps.findApp = find;
  done();
  await going;
  const snap = await see(r);
  expect([r.rig.enables, r.rig.connects]).toEqual([0, 2]);
  return { r, snap };
}

test("an old helper is replaced while an agent holds the Mac and nothing works: it keeps the Mac and has to look again", async () => {
  const { r, snap } = await oldHelperInUse();
  await r.rig.advance(1_000);
  expect(r.rig.enables).toBe(1);
  expect(r.broker.view().user?.id).toBe(A.id);
  expect(why(await act(r, click(snap)))).toBe("see-first");
  expect(why(await act(r, click(await see(r))))).toBe("ok");
});

test("an old helper stays while the rest of a list waits, a question is open or a Yes waits", async () => {
  const run = (r: Rig) => r.broker.agent({ agent: A, do: "run", steps: [{ line: 1, text: "click", do: "act", act: { verb: "click", at: { name: "Name" } } }] });
  const holds: [string, (r: Rig) => unknown, (r: Rig) => unknown][] = [
    ["a rest", async (r) => {
      r.rig.on.find = () => Promise.reject(new HelperError("not-found", "none"));
      await run(r);
    }, (r) => (delete r.rig.on.find, run(r))],
    ["a question", (r) => ask(r), (r) => r.broker.answer(r.broker.view().ask!.id, false)],
    ["a Yes", async (r) => {
      await ask(r);
      r.broker.answer(r.broker.view().ask!.id, true);
    }, (r) => r.rig.advance(2 * MIN)],
    ["a list at work", async (r) => {
      r.rig.on.find = () => NEVER;
      void run(r);
      await settle();
    }, (r) => r.broker.stop()],
  ];
  for (const [what, hold, letGo] of holds) {
    const { r } = await oldHelperInUse();
    await hold(r);
    await r.rig.advance(3_000);
    expect([what, r.rig.enables]).toEqual([what, 0]);
    await letGo(r);
    await settle();
    await r.rig.advance(1_000);
    expect([what, r.rig.enables]).toEqual([what, 1]);
  }
});

test("#363 case 2a: somebody who only watches does not keep an old helper, and the live picture goes on with the new one", async () => {
  // Found old at the first connection, and only once an agent's action is over.
  const first = makeRig();
  first.rig.helperVersion = "0";
  first.broker.watching();
  await first.broker.frame();
  expect(first.rig.enables).toBe(1);

  const { r } = await oldHelperInUse();
  r.broker.watching();
  await r.broker.agent({ agent: A, do: "release" });
  expect((await r.broker.frame()).data).toBe("ZnJhbWU=");
  expect(r.rig.enables).toBe(0);
  r.rig.on.frame = () => NEVER; // the picture under way ends with the old helper
  const cut = r.broker.frame().catch((e) => e);
  await r.rig.advance(1_000);
  expect((await cut).code).toBe("helper");
  delete r.rig.on.frame;
  expect(r.rig.enables).toBe(1);
  expect((await r.broker.frame()).data).toBe("ZnJhbWU=");
});

test("#363 case 2b: with somebody watching, an old helper stays until the turn under way ends", async () => {
  const { r, snap } = await oldHelperInUse();
  r.broker.watching();
  let done = () => {};
  r.rig.on.act = () => new Promise((resolve) => (done = () => resolve({})));
  const going = act(r, click(snap));
  await r.rig.advance(5_000);
  expect(r.rig.enables).toBe(0);
  done();
  expect(why(await going)).toBe("ok");
  await r.rig.advance(1_000);
  expect(r.rig.enables).toBe(1);
});

test("a helper that is right again after a lost connection is not replaced", async () => {
  const { r } = await oldHelperInUse();
  const leave = r.broker.watching();
  r.rig.helperVersion = "1";
  r.rig.die();
  await settle();
  leave();
  const { connects } = r.rig;
  await r.rig.advance(5_000);
  expect([r.rig.enables, r.rig.connects]).toEqual([0, connects]);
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
    r.rig.grants = { ax: true, screen: false };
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
  expect([r.rig.stoppedFile, r.rig.pictures]).toEqual([true, false]);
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
  expect(r.broker.view()).toMatchObject({ state: "stopped", hint: null }); // Accessibility never went off
});

test("a permission macOS kept is still told after a restart, until a reset worked or it is on again", async () => {
  const bundle = join(home.home, "helper-files");
  mkdirSync(bundle, { recursive: true });
  for (const name of ["helper", "Info.plist", "AppIcon.icns", "version"]) writeFileSync(join(bundle, name), "1");
  let refuse = false;
  const mac: DesktopDeps = {
    platform: "darwin", osRelease: "24.6.0", home: home.home, uid: 501, supervised: true, bundle, sign: async () => {}, sleep: async () => {},
    write: (path, data, mode) => (mkdirSync(dirname(path), { recursive: true }), writeFileSync(path, data, { mode })),
    async run(cmd) {
      if (cmd[0] !== "/usr/bin/tccutil") return { code: 0, out: "", err: "" };
      const err = !existsSync(desktopAppPath(home.home)) ? "tccutil: No such bundle identifier" : refuse ? "boom" : "";
      return { code: err ? 1 : 0, out: "", err };
    },
  };
  /** A dashboard over this home, with the real installer. */
  const start = (enabled: boolean) => {
    const r = makeRig({ resetLeft: realBrokerDeps().resetLeft });
    const turned = (on: boolean) => void (r.rig.config = { ...r.rig.config, enabled: on });
    turned(enabled);
    r.deps.disable = () => disableDesktop(mac).finally(() => turned(false));
    r.deps.enable = async () => {
      const got = await enableDesktop(mac);
      if (got.ok) turned(true);
      return got;
    };
    return r;
  };
  try {
    const first = start(false);
    expect(await first.broker.enable()).toEqual({ ok: true });
    refuse = true;
    expect(await first.broker.disable()).toEqual({ ok: false, why: "reset-failed" });
    expect(first.broker.view()).toMatchObject({ state: "off", hint: "reset-failed" });
    const second = start(false);
    expect(second.broker.view()).toMatchObject({ state: "off", hint: "reset-failed" });
    expect(await second.broker.disable()).toEqual({ ok: false, why: "reset-failed" });
    refuse = false;
    expect(await second.broker.disable()).toEqual({ ok: true });
    expect(second.broker.view()).toMatchObject({ state: "off", hint: null });
    expect(start(false).broker.view().hint).toBeNull();

    await second.broker.enable();
    refuse = true;
    await second.broker.disable();
    refuse = false;
    const third = start(false);
    expect(third.broker.view().hint).toBe("reset-failed");
    third.rig.grants = { ax: false, screen: false };
    expect(await third.broker.enable()).toEqual({ ok: true });
    await settle();
    expect(third.broker.view()).toMatchObject({ state: "needs-grant", hint: null });
    third.rig.emit({ ev: "grants", ax: true, screen: true });
    expect(third.broker.view()).toMatchObject({ state: "ready", hint: null });
    expect(existsSync(join(home.app, "desktop", "reset-left"))).toBe(false);
  } finally {
    rmSync(join(home.app, "desktop"), { recursive: true, force: true });
  }
});

test("turning on what is already on never lifts a Stop, also when Accessibility is off", async () => {
  const r = makeRig();
  await see(r);
  r.broker.stop();
  r.rig.grants = { ax: false, screen: true };
  expect(await r.broker.enable()).toEqual({ ok: true });
  await settle();
  expect(r.rig.enables).toBe(1); // it may still repair the install
  expect(r.broker.view().grants.ax).toBe(false);
  expect([r.rig.stoppedFile, r.rig.count("resume")]).toEqual([true, 0]);
});

/** What macOS does when the owner turns the feature off, and on again without a restart in between. */
async function offAndOn(r: Rig, grants: Grants) {
  await r.broker.disable();
  r.rig.grants = grants;
  await r.broker.enable();
  await settle();
}

test("off and on with Accessibility still on: the Stop stays, and only the card lifts it", async () => {
  const r = makeRig();
  await see(r);
  r.broker.stop();
  await offAndOn(r, { ax: true, screen: true });
  expect(r.broker.view().state).toBe("stopped");
  expect([r.rig.stoppedFile, r.rig.count("resume")]).toEqual([true, 0]);
  r.rig.emit({ ev: "grants", ax: false, screen: true }); // later is too late
  r.rig.grants = { ax: false, screen: true };
  r.rig.die();
  await settle();
  expect(r.rig.stoppedFile).toBe(true);
  r.rig.emit({ ev: "grants", ax: true, screen: true });
  expect(await r.broker.allow(false)).toBe("card");
  r.rig.emit({ ev: "card", ask: r.rig.last("card")!.ask as string, yes: true });
  expect(r.broker.view().state).toBe("ready");
});

for (const pressed of [true, false]) {
  test(`off, on and both switches${pressed ? " after a Stop" : ""}: ready again without another question`, async () => {
    const r = makeRig();
    await see(r);
    if (pressed) r.broker.stop();
    await offAndOn(r, { ax: false, screen: false });
    expect(r.broker.view().state).toBe("needs-grant");
    expect([r.rig.stoppedFile, r.rig.count("resume")]).toEqual([false, 1]);
    r.rig.emit({ ev: "grants", ax: true, screen: true });
    expect(r.broker.view().state).toBe("ready");
    await see(r);
  });
}

test("a Stop pressed after turning on is not lifted by the first hello", async () => {
  const r = makeRig();
  await r.broker.disable();
  r.rig.grants = { ax: false, screen: false };
  let answer = (_: Record<string, unknown>) => {};
  r.rig.on.hello = () => new Promise((resolve) => (answer = resolve));
  await r.broker.enable();
  await settle();
  r.broker.stop();
  answer({ version: "1", grants: r.rig.grants });
  await settle();
  expect(r.rig.stoppedFile).toBe(true);
});

test("the hello after turning on is not proven: the Stop stays until a proven one says Accessibility is off", async () => {
  const r = makeRig();
  await see(r);
  r.broker.stop();
  r.rig.on.hello = () => Promise.reject(new HelperError("helper", "not our helper"));
  await offAndOn(r, { ax: false, screen: false });
  expect([r.broker.view().state, r.rig.stoppedFile]).toEqual(["stopped", true]);
  r.rig.on.hello = undefined;
  await r.broker.status();
  expect([r.broker.view().state, r.rig.stoppedFile]).toEqual(["needs-grant", false]);
});

test("a helper that answers during the install does not count as the first one", async () => {
  const r = makeRig();
  await r.broker.disable();
  r.rig.grants = { ax: false, screen: false };
  const real = r.deps.enable;
  r.deps.enable = async () => {
    const got = await real();
    await r.broker.status(); // the page reads while the installer still works
    expect(r.rig.stoppedFile).toBe(true);
    return got;
  };
  await r.broker.enable();
  await settle();
  expect(r.rig.stoppedFile).toBe(false);
});

test("Esc told by a hello whose proof then fails is written", async () => {
  const r = makeRig();
  r.rig.on.hello = () => {
    r.rig.emit({ ev: "stop" }); // as the client does it
    return Promise.reject(new HelperError("helper", "could not be proven to be ours"));
  };
  expect(why(await r.broker.agent({ agent: A, do: "see", image: true }))).toBe("stopped");
  expect(r.rig.stoppedFile).toBe(true);
  expect(r.rig.calls.map((c) => c.m)).toEqual(["hello"]);
});

test("the card of Allow again is drawn again after a lost connection and after unlocking, until its end", async () => {
  const r = makeRig();
  await see(r);
  r.broker.stop();
  await r.broker.allow(false);
  const card = r.rig.last("card")!;
  await r.rig.advance(3_000);
  expect(r.rig.count("card")).toBe(1);
  r.rig.die();
  await settle();
  expect(r.rig.count("card")).toBe(2);
  expect(r.rig.last("card")).toEqual(card); // same id, same end
  expect(r.rig.calls.slice(-2).map((c) => c.m)).toEqual(["stop", "card"]); // a Stop closes the card
  r.rig.emit({ ev: "screen", locked: true });
  r.rig.emit({ ev: "screen", locked: false });
  expect(r.rig.count("card")).toBe(3);
  r.rig.skip(10 * MIN);
  r.rig.die();
  await r.broker.status();
  await r.rig.advance(2_000);
  expect(r.rig.count("card")).toBe(3);
  r.rig.emit({ ev: "card", ask: card.ask as string, yes: true });
  expect(r.broker.view().state).toBe("stopped");
});

test("a card of Allow again that failed once after a reconnect is tried at the next tick", async () => {
  const r = makeRig();
  await see(r);
  r.broker.stop();
  await r.broker.allow(false);
  r.rig.on.card = () => Promise.reject(new HelperError("helper", "no window"));
  r.rig.die();
  await settle();
  r.rig.on.card = undefined;
  await r.rig.advance(1_000);
  expect(r.rig.count("card")).toBe(3);
  r.rig.emit({ ev: "card", ask: r.rig.last("card")!.ask as string, yes: true });
  expect(r.broker.view().state).toBe("ready");
});

test("Stop deletes the saved pictures, also when that fails once", async () => {
  const r = makeRig();
  await see(r);
  r.broker.stop();
  expect(r.rig.pictures).toBe(false);
  const bad = makeRig({ dropPictures: () => { throw new Error("EPERM"); } });
  await see(bad);
  bad.broker.stop();
  expect(bad.broker.view().state).toBe("stopped");
  expect(logged).toContain("desktop: delete the pictures: EPERM");
});

const release = (r: Rig, agent = A) => r.broker.agent({ agent, do: "release" });
const onDisk = (r: Rig) => [r.rig.pictures, r.rig.drops];

test("pictures go two minutes after nobody holds the Mac, once, also with the page open", async () => {
  const r = makeRig();
  const leave = r.broker.watching();
  await see(r);
  await release(r);
  await r.rig.advance(IDLE_MS - 1_000);
  expect(onDisk(r)).toEqual([true, 0]);
  await r.rig.advance(2_000);
  expect(onDisk(r)).toEqual([false, 1]);
  expect(r.broker.view().seen).toBeNull();
  await r.rig.advance(5 * MIN);
  expect(onDisk(r)).toEqual([false, 1]);
  leave();
  await r.rig.advance(IDLE_MS + 1_000);
  expect(r.rig.ticking()).toBe(false);
});

test("an agent that never releases: its pictures go two minutes after it lost the Mac", async () => {
  const r = makeRig();
  await see(r);
  await r.rig.advance(2 * IDLE_MS - 1_000);
  expect(onDisk(r)).toEqual([true, 0]);
  await r.rig.advance(2_000);
  expect(onDisk(r)).toEqual([false, 1]);
  expect(r.rig.ticking()).toBe(false);
});

test("nothing is deleted while the next agent holds the Mac", async () => {
  const r = makeRig();
  await see(r);
  await release(r);
  await r.rig.advance(MIN);
  await see(r, B);
  await r.rig.advance(100_000);
  await see(r, B);
  await r.rig.advance(100_000);
  expect(onDisk(r)).toEqual([true, 0]);
  await release(r, B);
  await r.rig.advance(IDLE_MS + 1_000);
  expect(onDisk(r)).toEqual([false, 1]);
});

test("after a restart: left pictures go two minutes later, then the clock stops", async () => {
  const r = makeRig();
  r.broker.start();
  await r.rig.advance(IDLE_MS - 1_000);
  expect(onDisk(r)).toEqual([true, 0]);
  await r.rig.advance(2_000);
  expect(onDisk(r)).toEqual([false, 1]);
  expect([r.rig.ticking(), r.rig.connects]).toEqual([false, 0]);
});

test("after a restart, an agent that takes the Mac first keeps the pictures until it is done", async () => {
  const r = makeRig();
  r.broker.start();
  await r.rig.advance(MIN);
  await see(r);
  await r.rig.advance(100_000);
  expect(onDisk(r)).toEqual([true, 0]);
  await release(r);
  await r.rig.advance(IDLE_MS + 1_000);
  expect(onDisk(r)).toEqual([false, 1]);
});

test("off or unsupported: a start sets no clock", () => {
  const off = makeRig();
  off.rig.config = { enabled: false, lang: "en" };
  const unsupported = makeRig({ supported: () => false });
  for (const r of [off, unsupported]) {
    r.broker.start();
    expect([r.rig.ticking(), r.rig.drops]).toEqual([false, 0]);
  }
});

test("a delete that fails is logged once, lets the clock stop and is tried the next time", async () => {
  let tries = 0;
  const r = makeRig({ dropPictures: () => { tries++; throw new Error("EPERM"); } });
  for (const round of [1, 2]) {
    await see(r);
    await release(r);
    await r.rig.advance(IDLE_MS + 1_000);
    expect([tries, r.rig.ticking()]).toEqual([round, false]);
  }
  expect(logged.filter((l) => l === "desktop: delete the pictures: EPERM")).toHaveLength(1);
});

test("a place in the queue ends two minutes after that agent last asked", async () => {
  const r = makeRig();
  await see(r);
  await wait(r, B);
  await r.rig.advance(100_000);
  await see(r);
  await r.rig.advance(20_000);
  await wait(r, C);
  await r.rig.advance(10_000);
  await release(r);
  expect(r.broker.view()).toMatchObject({ user: C, queue: [] });
});

test("who gets the Mac from the queue has only the rest of its own time to come", async () => {
  const r = makeRig();
  await see(r);
  await wait(r, B);
  await r.rig.advance(60_000);
  await wait(r, C);
  await r.rig.advance(40_000);
  await release(r);
  await r.rig.advance(19_000);
  expect(r.broker.view()).toMatchObject({ user: B, queue: [C] });
  await r.rig.advance(2_000);
  expect(r.broker.view()).toMatchObject({ user: C, queue: [] });
});

test("an agent that keeps asking keeps its place", async () => {
  const r = makeRig();
  await see(r);
  await wait(r, B);
  await wait(r, C);
  for (let i = 0; i < 10; i++) {
    await r.rig.advance(30_000);
    await see(r);
    await wait(r, B);
  }
  await wait(r, C);
  expect(r.broker.view()).toMatchObject({ user: A, queue: [B, C] });
});

test("the real pictures are deleted, and nothing else in that folder", () => {
  const folder = join(home.app, "desktop");
  try {
    mkdirSync(join(folder, "seen", "agent-a"), { recursive: true });
    writeFileSync(join(folder, "seen", "agent-a", "1.jpg"), "x");
    writeFileSync(join(folder, "stopped"), "");
    const { dropPictures } = realBrokerDeps();
    dropPictures();
    dropPictures(); // twice is no error
    expect(readdirSync(folder)).toEqual(["stopped"]);
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
});

test("repair asks the helper first: a permission that works is never reset, and no answer is an error", async () => {
  const r = makeRig();
  await r.broker.repair("ax"); // nothing known yet
  expect(r.broker.view().grants).toEqual({ ax: true, screen: true });
  r.rig.emit({ ev: "grants", ax: false, screen: true }); // what is known is old
  await r.broker.repair("ax");
  expect(r.broker.view()).toMatchObject({ grants: { ax: true, screen: true }, lost: null });
  r.rig.emit({ ev: "grants", ax: false, screen: true });
  r.rig.on.grants = () => Promise.reject(new HelperError("helper", "no answer"));
  await expect(r.broker.repair("ax")).rejects.toThrow("before a reset: no answer");
  r.rig.die();
  r.rig.refuseConnect = true;
  await expect(r.broker.repair("ax")).rejects.toThrow("before a reset");
  expect([r.rig.resets, r.rig.panes, r.rig.count("quit")]).toEqual([[], [], 0]);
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

const picture = (r: Rig, agent = A) => r.broker.agent({ agent, do: "picture" });

test("`picture` gives the last look with its picture, and never takes a new one", async () => {
  const r = makeRig();
  expect(await picture(r)).toMatchObject({ refused: "see-first", message: expect.stringContaining("no look") });
  expect(r.broker.view().user).toBeNull();
  const got = await r.broker.agent({ agent: A, do: "see", image: false });
  if (!got.ok) throw new Error("see was refused");
  expect(await picture(r)).toEqual({ ok: true, snap: { ...got.snap!, image: "cGlj" } });
  expect(why(await picture(r, B))).toBe("see-first");
  expect(r.broker.view()).toMatchObject({ user: A, queue: [] });
  r.rig.emit({ ev: "owner" }); // he may have changed the window
  expect(why(await picture(r))).toBe("see-first");
  expect(r.rig.count("see")).toBe(1);
  r.broker.stop();
  expect(why(await picture(r))).toBe("stopped");
});

test("`picture` while the agent's own list runs: more after 10 s, then the look at its end", async () => {
  const r = makeRig();
  const steps = [1, 2, 3].map((line) => ({ line, text: "wait", do: "pause", ms: 5_000 }) as const);
  const going = r.broker.agent({ agent: A, do: "run", steps });
  await settle();
  const first = picture(r);
  await r.rig.advance(10_000);
  const list = await going;
  if (!list.ok || !list.run) throw new Error("no list");
  expect(await first).toMatchObject({ ok: true, run: { id: list.run.id, more: true } });
  const end = r.broker.agent({ agent: A, do: "more", run: list.run.id, after: 0 });
  const second = picture(r);
  await r.rig.advance(6_000);
  const ended = await end;
  if (!ended.ok || !ended.run) throw new Error("no list");
  expect(await second).toEqual({ ok: true, snap: { ...ended.run.snap!, image: "cGlj" } });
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
  const all: Reason[] = ["off", "unsupported", "permission", "locked", "busy", "paused", "asking", "away", "stopped", "see-first", "changed", "secure", "never", "denied", "helper", "bad-input"];
  for (const reason of all) expect(refusal(reason).message).toMatch(/Wait|wait|Run|run|report|owner|You are number|Do not/);
});

// ---- the name he knows, and since when ----

test("a name that only repeats the app's is not said twice", () => {
  const ask = { verb: "type" as const, name: "Terminal", app: "Terminal" };
  expect([askTitle(ask, "en"), askTitle(ask, "id")]).toEqual(["Type in Terminal?", "Ketik di Terminal?"]);
  const bare = { ...ask, verb: "click" as const, name: "" };
  expect([askTitle(bare, "en"), askTitle(bare, "id")]).toEqual(["Click in Terminal?", "Klik di Terminal?"]);
  expect(askTitle({ verb: "click", name: "Send", app: "Mail" }, "en")).toBe('Click "Send" in Mail?');
});

test("the name the owner knows goes to the status, the queue, the question, the audit and the note", async () => {
  const names: Record<string, string> = { [A.id]: "Amel", [B.id]: "Central" };
  const r = makeRig({ nameOf: (agent) => names[agent.id] ?? agent.name });
  const held = await ask(r, { ...A, name: "manager" });
  await wait(r, { ...B, name: "manager" });
  expect(held.agent).toEqual({ id: A.id, name: "Amel" });
  expect(r.broker.view()).toMatchObject({ user: { id: A.id, name: "Amel" }, queue: [{ id: B.id, name: "Central" }] });
  expect(r.rig.last("card")).toMatchObject({ agent: "Amel" });
  expect(r.rig.note!.agent!.name).toBe("Amel");
  expect(r.rig.audits.at(-1)!.agent!.name).toBe("Amel");
});

test("a name that cannot be read leaves the sent one, and the call goes through", async () => {
  const r = makeRig({ nameOf: () => { throw new Error("invalid host state"); } });
  await see(r);
  await see(r);
  expect(r.broker.view().user).toEqual(A);
  expect(logged).toEqual(["desktop: read the agent's name: invalid host state"]);
});

test("the real name source: the call name, Central's name, else what was sent", () => {
  const { nameOf } = realBrokerDeps();
  const unknown = { id: "5fcdb4fc", name: "agent 5fcdb4fc" };
  expect(nameOf(unknown)).toBe("agent 5fcdb4fc");
  mkdirSync(dirname(hostStatePath()), { recursive: true });
  const managers = [{ id: "m1", callName: "amel" }, { id: "c1", callName: "lena", central: true }, { id: "m2", callName: "  " }];
  writeFileSync(hostStatePath(), JSON.stringify({ version: 1, managers, pins: {} }));
  expect(["m1", "c1", "m2", unknown.id].map((id) => nameOf({ id, name: "manager" }))).toEqual(["Amel", "Central", "manager", "manager"]);
});

test("since is when the holder took the Mac, not when it last acted", async () => {
  const r = makeRig();
  expect(r.broker.view().since).toBeNull();
  await see(r);
  const took = r.broker.view().since!;
  r.rig.skip(4_000);
  await see(r);
  await wait(r, B);
  expect(r.broker.view().since).toBe(took);
  r.rig.skip(4_000);
  await r.broker.agent({ agent: A, do: "release" });
  await wait(r, B);
  expect(r.broker.view()).toMatchObject({ user: B, since: took + 8_000 });
  r.broker.stop();
  expect(r.broker.view().since).toBeNull();
});

// ---- the rest ----

test("the live picture: off is told by its code, and no picture leaves after turning off", async () => {
  const r = makeRig();
  expect(r.broker.enabled()).toBe(true);
  expect(await r.broker.frame()).toEqual({ data: "ZnJhbWU=", w: 10, h: 5, app: null });
  r.rig.on.frame = () => ((r.rig.config = { enabled: false, lang: "en" }), { data: "x", w: 1, h: 1 });
  await expect(r.broker.frame()).rejects.toMatchObject({ code: "off" });
  await expect(r.broker.frame()).rejects.toMatchObject({ code: "off" });
});

test("the card says what the page says, in both languages", () => {
  for (const lang of ["en", "id"] as const) {
    setCurrentLang(lang);
    for (const verb of ["click", "drag", "scroll", "type", "key", "fill", "hover", "draw", "set", "select", "pick", "choose", "window", "file", "clear"] as const) {
      for (const name of ["Send", "", "  ", "Mail", " mail "]) {
        expect(askTitle({ verb, name, app: "Mail" }, lang)).toBe(askLine(verb, name, "Mail"));
      }
      expect(askTitle({ verb, name: "Send", app: "Mail" }, lang)).toBe(SAY().question(SAY().verb[verb], "Send", "Mail"));
    }
    for (const detail of [{ kind: "text", text: "halo" }, { kind: "keys", text: "cmd+s" }, { kind: "to", text: "Trash" }, { kind: "value", text: "Red" }] as const) {
      expect(detailLine(detail, lang)).toBe(SAY().detailLine(detail));
    }
  }
  const rows = [
    ["fill", "en", 'Fill in "X" in Safari?', "Type in Safari?"], ["fill", "id", 'Isi "X" di Safari?', "Ketik di Safari?"],
    ["hover", "en", 'Point at "X" in Safari?', "Point in Safari?"], ["hover", "id", 'Arahkan ke "X" di Safari?', "Arahkan di Safari?"],
    ["draw", "en", 'Draw in "X" in Safari?', "Draw in Safari?"], ["draw", "id", 'Gambar di "X" di Safari?', "Gambar di Safari?"],
    ["set", "en", 'Set "X" in Safari?', "Set a control in Safari?"], ["set", "id", 'Atur "X" di Safari?', "Atur kontrol di Safari?"],
    ["select", "en", 'Select text in "X" in Safari?', "Select text in Safari?"], ["select", "id", 'Pilih teks di "X" di Safari?', "Pilih teks di Safari?"],
    ["pick", "en", 'Choose in "X" in Safari?', "Choose in Safari?"], ["pick", "id", 'Pilih di "X" di Safari?', "Pilih di Safari?"],
    ["choose", "en", 'Choose "X" in Safari?', "Choose in Safari?"], ["choose", "id", 'Pilih "X" di Safari?', "Pilih di Safari?"],
    ["window", "en", 'Close the window "X" in Safari?', "Close a window in Safari?"], ["window", "id", 'Tutup jendela "X" di Safari?', "Tutup jendela di Safari?"],
    ["file", "en", 'Use a file in "X" in Safari?', "Use a file in Safari?"], ["file", "id", 'Pakai file di "X" di Safari?', "Pakai file di Safari?"],
  ] as const;
  expect((["en", "id"] as const).map((lang) => askTitle({ verb: "clear", name: "", app: "Notification Center" }, lang))).toEqual(["Clear all notifications in Notification Center?", "Tutup semua notifikasi di Notification Center?"]);
  for (const [verb, lang, named, nameless] of rows) expect(["X", ""].map((name) => askTitle({ verb, name, app: "Safari" }, lang))).toEqual([named, nameless]);
  expect([detailLine({ kind: "text", text: "halo" }, "en"), detailLine({ kind: "text", text: "halo" }, "id")]).toEqual(["Text: “halo”", "Teks: “halo”"]);
  expect([detailLine({ kind: "keys", text: "cmd+s" }, "id"), detailLine({ kind: "to", text: "Trash" }, "id")]).toEqual(["Cara: cmd+s", "Ke: Trash"]);
});

const typing = (snap: string, text: string): Act => ({ verb: "type", snap, text });
/** Types, and lets the time pass in which a text field may still come. */
async function typed(r: Rig, text: string) {
  const going = act(r, typing(await see(r), text), A, NONE);
  await r.rig.advance(2_500, 100);
  return going;
}

test("a question for typing shows the text on the card and the page, and nowhere else", async () => {
  const r = makeRig();
  r.rig.probe = probeOf("Canvas", { target: target("Canvas", { role: "AXGroup" }) });
  const got = await typed(r, "halo");
  if (got.ok || !("held" in got)) throw new Error(`not asked: ${JSON.stringify(got)}`);
  expect(r.rig.last("card")).toMatchObject({ detail: "Text: “halo”" });
  expect(r.broker.view().ask!.detail).toEqual({ kind: "text", text: "halo" });
  expect(Object.keys(got.held)).not.toContain("detail");
  expect(Object.keys(got.held)).not.toContain("crop");
  expect(JSON.stringify([got, r.rig.note, r.rig.audits, logged])).not.toContain("halo");
});

test("the card's detail is in the owner's language, fits the card, and is left out when there is none", async () => {
  const r = makeRig();
  r.rig.config.lang = "id";
  r.rig.probe = probeOf("Canvas", { target: target("Canvas", { role: "AXGroup" }) });
  await typed(r, "😀".repeat(500));
  const line = r.rig.last("card")!.detail as string;
  expect(line).toBe(`Teks: “${"😀".repeat(500)}”`);
  expect([...line].length).toBeLessThanOrEqual(600);
  const plain = makeRig();
  await ask(plain);
  expect(plain.rig.last("card")).not.toHaveProperty("detail");
  expect(plain.broker.view().ask).not.toHaveProperty("detail");
});

// ---- type waits for its text field ----

const FINDER = { app: "Finder", bundleId: "com.apple.finder", title: "Downloads" };
const focused = (role: string, name = "", over: Partial<Probe> = {}) => probeOf(name, { ...FINDER, target: target(name, { role }), ...over });
/** The screen turns from `before` into `after` at `ms` after the look. */
async function turning(r: Rig, before: Probe, after: Probe | HelperError, ms: number, text = "name") {
  const snap = await see(r), at = r.rig.now() + ms;
  r.rig.on.probe = () => (r.rig.now() < at ? { probe: before } : after instanceof HelperError ? Promise.reject(after) : { probe: after });
  const start = r.rig.now();
  let end = -1;
  const going = act(r, typing(snap, text), A, NONE).then((got) => ((end = r.rig.now() - start), got));
  await r.rig.advance(3_000, 100);
  return { got: await going, end };
}

test("field 1: a menu's text field comes 300 ms later: typed, nobody is asked", async () => {
  for (const text of ["name", "name\n"]) {
    const r = makeRig();
    const { got, end } = await turning(r, focused("AXList", "list view"), focused("AXTextField", "untitled folder"), 300, text);
    expect([got, end]).toEqual([{ ok: true }, 300]);
    expect(r.rig.last("act")).toMatchObject({ act: { verb: "type", text }, expect: "h-untitled folder" });
    expect([r.rig.count("act"), r.rig.count("card"), r.rig.count("probe")]).toEqual([1, 0, 4]);
    expect(r.rig.audits.filter((a) => a.verb === "type").map((a) => a.decision)).toEqual(["allow"]);
  }
});

test("field 2: still a list after 2 s: refused with what to do, nothing typed, nobody asked", async () => {
  const r = makeRig(), list = focused("AXList", "list view");
  const { got, end } = await turning(r, list, list, 0);
  expect(got).toMatchObject({ refused: "bad-input", message: expect.stringContaining("No text field has the keyboard. Click the field first, then type; for a single key use key.") });
  expect([end, r.rig.count("act"), r.rig.count("card"), r.broker.view().ask]).toEqual([2_000, 0, 0, null]);
  expect(r.rig.audits.filter((a) => a.verb === "type")).toMatchObject([{ decision: "deny", note: "bad-input" }]);
});

test("field 3: a web area or a bare window is asked about once, after the wait; his Yes then goes without one", async () => {
  for (const role of ["AXWebArea", "AXWindow"]) {
    const r = makeRig(), page = focused(role, "", { app: "New", bundleId: "org.new.app" });
    const { got, end } = await turning(r, page, page, 0);
    expect([why(got), end, r.rig.count("card"), r.rig.count("act")]).toEqual(["held", 2_000, 1, 0]);
    r.broker.answer(r.broker.view().ask!.id, true);
    const again = await turning(r, page, page, 0);
    expect([why(again.got), again.end, r.rig.count("card"), r.rig.count("act")]).toEqual(["ok", 0, 1, 1]);
  }
});

test("field 3: his Yes for a web area types nothing into another screen", async () => {
  const r = makeRig(), page = focused("AXWebArea", "Canvas");
  await turning(r, page, page, 0);
  r.broker.answer(r.broker.view().ask!.id, true);
  const { got } = await turning(r, focused("AXList", "list view"), focused("AXWebArea", "Other"), 300);
  expect([why(got), r.rig.count("act")]).toEqual(["held", 0]);
});

test("field 4, 12: a text field, a sum or digits for a date do not wait", async () => {
  for (const [p, text] of [
    [focused("AXTextField", "Name"), "name"], [focused("AXDateField", "Day"), "17"], [focused("AXWindow", "", { app: "Calculator", bundleId: "com.apple.calculator" }), "7"],
  ] as const) {
    const r = makeRig();
    const { got, end } = await turning(r, p, p, 0, text);
    expect([text, got, end, r.rig.count("probe"), r.rig.count("act")]).toEqual([text, { ok: true }, 0, 1, 1]);
  }
});

for (const [name, how, want] of [
  ["Stop", (r: Rig) => void r.broker.stop(), "stopped"],
  ["the owner's mouse", (r: Rig) => r.rig.emit({ ev: "owner" }), "paused"],
  ["a locked screen", (r: Rig) => r.rig.emit({ ev: "screen", locked: true }), "locked"],
] as const) {
  test(`field 5: ${name} ends the wait at once`, async () => {
    const r = makeRig();
    r.rig.probe = focused("AXList");
    const going = act(r, typing(await see(r), "name"));
    await r.rig.advance(300, 100);
    const before = r.rig.count("probe");
    expect(before).toBeGreaterThan(2);
    how(r);
    expect(why(await going)).toBe(want); // the clock stands still
    r.rig.probe = focused("AXTextField");
    await r.rig.advance(3_000, 100);
    expect([r.rig.count("probe"), r.rig.count("act"), r.rig.count("card")]).toEqual([before, 0, 0]);
  });
}

test("field 5: a caller that went away ends the wait; what the helper refuses does too", async () => {
  const r = makeRig(), gone = new AbortController();
  r.rig.probe = focused("AXList");
  const going = r.broker.agent({ agent: A, do: "act", act: typing(await see(r), "name") }, gone.signal);
  await r.rig.advance(300, 100);
  const before = r.rig.count("probe");
  gone.abort();
  await r.rig.advance(100);
  expect(why(await going)).toBe("see-first");
  expect([r.rig.count("probe"), r.rig.count("act")]).toEqual([before, 0]);
  const s = makeRig();
  const { got, end } = await turning(s, focused("AXList"), new HelperError("other-app", "Another app came to the front."), 200);
  expect([why(got), end, s.rig.count("act")]).toEqual(["other-app", 200, 0]);
});

test("field 6: a password field comes instead: secure, nothing typed", async () => {
  const r = makeRig(), secret = focused("AXTextField", "Password", { target: target("Password", { role: "AXTextField", secure: true }) });
  const { got, end } = await turning(r, focused("AXList"), secret, 100);
  expect([why(got), end, r.rig.count("act"), r.rig.count("card")]).toEqual(["secure", 100, 0, 0]);
});

test("field 7, 13: Enter in a protected app asks at once, its list takes no text, and fill has its own refusal at once", async () => {
  const over = { app: "Terminal", bundleId: "com.apple.Terminal" }, list = focused("AXList", "", over);
  const { got, end } = await turning(makeRig(), list, list, 0);
  expect([why(got), end]).toEqual(["bad-input", 2_000]);
  const r = makeRig(), from = r.rig.now();
  r.rig.probe = focused("AXTextArea", "shell", over);
  expect(await act(r, { verb: "key", snap: await see(r), keys: "enter" })).toMatchObject({ held: { risk: "protected-app" } });
  expect(r.rig.now()).toBe(from);
  const f = makeRig();
  f.rig.probe = focused("AXList");
  expect(await act(f, { verb: "fill", snap: await see(f), at: { ref: 1 }, text: "x" })).toMatchObject({ refused: "bad-input", message: expect.stringContaining("This is no text field.") });
  expect(f.rig.count("probe")).toBe(1);
});

// ---- a Yes is for this action only ----

test("a Yes is void once another action went; a look does not void it", async () => {
  const r = makeRig();
  r.broker.answer((await ask(r)).id, true);
  await see(r);
  expect(why(await act(r, click(await see(r))))).toBe("ok");
  r.broker.answer((await ask(r)).id, true);
  r.rig.probe = probeOf("Reload");
  expect(why(await act(r, click(await see(r))))).toBe("ok");
  r.rig.probe = probeOf("Send");
  expect(why(await act(r, click(await see(r))))).toBe("held");
  expect(r.rig.count("act")).toBe(2);
});

test("a Yes is void once another question opened", async () => {
  const r = makeRig();
  r.broker.answer((await ask(r)).id, true);
  r.rig.probe = probeOf("Delete");
  await act(r, click(await see(r)));
  r.broker.answer(r.broker.view().ask!.id, false);
  r.rig.probe = probeOf("Send");
  expect(why(await act(r, click(await see(r))))).toBe("held");
});

for (const [name, other, want] of [["another agent had the Mac", true, "held"], ["the same agent let go and came back", false, "ok"]] as const) {
  test(`a Yes after ${name}: ${want}`, async () => {
    const r = makeRig();
    r.broker.answer((await ask(r)).id, true);
    await r.broker.agent({ agent: A, do: "release" });
    if (other) {
      await wait(r, B);
      await r.broker.agent({ agent: B, do: "release" });
    }
    expect(why(await act(r, click(await see(r))))).toBe(want);
  });
}

// ---- the command stopped waiting ----

test("a closed request in the queue does nothing; the next one runs", async () => {
  const r = makeRig();
  const snap = await see(r);
  let done = (_: Record<string, unknown>) => {};
  r.rig.on.act = () => new Promise((resolve) => (done = resolve));
  const first = act(r, click(snap));
  const closed = new AbortController();
  const second = r.broker.agent({ agent: A, do: "act", act: click(snap, 2) }, closed.signal);
  const third = act(r, click(snap, 3));
  await settle();
  closed.abort();
  r.rig.on.act = undefined;
  done({});
  expect((await Promise.all([first, second, third])).map(why)).toEqual(["ok", "see-first", "ok"]);
  for (const m of ["probe", "act"] as const) {
    expect(r.rig.calls.filter((c) => c.m === m).map((c) => (c.fields.act as { at: { ref: number } }).at.ref)).toEqual([1, 3]);
  }
});

test("closed between probe and act: not sent, no question, and the Yes is still there", async () => {
  const r = makeRig();
  r.broker.answer((await ask(r)).id, true);
  const closeAtProbe = async (name: string) => {
    const snap = await see(r);
    const closed = new AbortController();
    r.rig.on.probe = () => (closed.abort(), { probe: probeOf(name) });
    const got = await r.broker.agent({ agent: A, do: "act", act: click(snap) }, closed.signal);
    r.rig.on.probe = undefined;
    return why(got);
  };
  expect(await closeAtProbe("Send")).toBe("see-first");
  expect(await closeAtProbe("Delete")).toBe("see-first");
  expect([r.rig.count("act"), r.broker.view().ask]).toEqual([0, null]);
  expect(why(await act(r, click(await see(r))))).toBe("ok");
});

test("closed after act was sent: it runs to its end", async () => {
  const r = makeRig();
  const snap = await see(r);
  const closed = new AbortController();
  r.rig.on.act = () => (closed.abort(), {});
  expect(await r.broker.agent({ agent: A, do: "act", act: click(snap) }, closed.signal)).toEqual({ ok: true });
  expect(r.rig.audits.at(-1)).toMatchObject({ verb: "click", decision: "allow" });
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

// ---- the screen changes between the probe and the press ----

/** A button at one and the same place, whatever it is called. */
const button = (name: string, context: string[] = [], over: Partial<Probe> = {}) => probeOf(name, { spot: "s", target: target(name, { context }), ...over });
const field = (name: string, over: Partial<Probe> = {}) => probeOf(name, { target: target(name, { role: "AXTextField" }), ...over });
const notHeld = () => new HelperError("changed", "The screen changed.");
const looked = () => logged.filter((l) => l.startsWith("desktop: looked again"));
const lookedOnce = (fields: string) => expect(looked()).toEqual([`desktop: looked again: ${fields}`]);
/** How often the helper was asked for something of an action. */
const work = (r: Rig) => r.rig.count("probe") + r.rig.count("act");

test("case 1: the title or the texts around the target change: pressed, once, at the first try", async () => {
  for (const next of [button("Open", ["1 new"], { title: "Inbox (3)" }), button("Open", ["2 new"])]) {
    const r = makeRig();
    const pressed = moving(r, button("Open", ["1 new"]), [next]);
    expect(await act(r, click(await see(r)))).toEqual({ ok: true });
    expect([pressed.length, r.rig.count("act")]).toEqual([1, 1]);
    expect(r.rig.last("act")).not.toHaveProperty("around");
  }
  expect(looked()).toEqual([]);
});

/** One action while the screen turns into `turns`: what came of it, how much was pressed and how often it was tried. */
async function during(r: Rig, first: Probe, turns: (Probe | HelperError)[], a: (snap: string) => Act) {
  const pressed = moving(r, first, turns);
  const going = act(r, a(await see(r)), A, NONE);
  await r.rig.advance(3_000);
  return [why(await going), pressed.length, r.rig.count("act")];
}
const pixel = (snap: string): Act => ({ verb: "click", snap, at: { px: [10, 10] } });
const enter = (snap: string): Act => ({ verb: "key", snap, keys: "enter" });
const inRow = (name: string, row: string[], over: Partial<Probe> = {}) => probeOf(name, { spot: "s", target: target(name, { row, context: [...row, "Inbox"] }), ...over });

test("aimed 1: the list shifts under a click on Archive in Andi's row: Budi's is not pressed, nobody is asked", async () => {
  for (const a of [pixel, click]) {
    const r = makeRig();
    expect(await during(r, inRow("Archive", ["Andi"]), [inRow("Archive", ["Budi"])], a)).toEqual(["changed", 0, 1]);
    expect(r.broker.view().ask).toBeNull();
  }
  expect(looked()[0]).toContain("target.row");
  expect(logged.join()).not.toContain("Budi");
});

test("aimed 1: Andi's row comes back within the time: pressed once", async () => {
  const r = makeRig();
  const andi = inRow("Archive", ["Andi"]), budi = inRow("Archive", ["Budi"]);
  const pressed = moving(r, andi, [budi]);
  const going = act(r, pixel(await see(r)));
  await r.rig.advance(500);
  expect(pressed).toEqual([]);
  const back = moving(r, andi);
  await r.rig.advance(500);
  expect([why(await going), back.length]).toEqual(["ok", 1]);
});

test("aimed 1: a helper that sends no row: a click is held to all texts around it", async () => {
  const old = (context: string[]) => button("Archive", [], { target: { ...target("Archive", { context }), row: undefined } });
  expect(await during(makeRig(), old(["Andi"]), [{ ...old(["Budi"]), enabled: true }], pixel)).toEqual(["changed", 0, 1]);
  const typing = { effect: null, target: { ...target("Address", { role: "AXTextField", context: ["1"] }), row: undefined } };
  const later = { ...typing, target: { ...typing.target, context: ["2"] }, enterIn: { web: false, text: "" } };
  expect(await during(makeRig(), probeOf("Address", typing), [probeOf("Address", later)], (snap) => ({ verb: "type", snap, text: "a" }))).toEqual(["ok", 1, 2]);
});

test("aimed 3: a checkbox turned on by itself before a plain click is not turned off", async () => {
  const box = (on: boolean) => probeOf("News", { target: target("News", { role: "AXCheckBox" }), on });
  expect(await during(makeRig(), box(false), [box(true)], pixel)).toEqual(["changed", 0, 1]);
});

test("aimed 4: the focus jumps from Subject to Amount: nothing is typed", async () => {
  const text = (snap: string): Act => ({ verb: "type", snap, text: "Hello" });
  expect(await during(makeRig(), field("Subject"), [field("Amount")], text)).toEqual(["changed", 0, 1]);
  expect(await during(makeRig(), field("Subject"), [field("Subject", { spot: "s-lower" })], text)).toEqual(["changed", 0, 1]);
});

test("the folder of a Save window changes before the press: nothing is saved, nobody is asked", async () => {
  const save = (folder: string, over: Partial<Probe> = {}) => button("Save", [], { panel: { kind: "save", button: "", folders: [folder] }, ...over });
  for (const next of [save("LaunchAgents"), save("Downloads"), button("Save", [], { panel: { kind: "save", button: "" } })]) {
    const r = makeRig();
    expect(await during(r, save("Documents"), [next], pixel)).toEqual(["changed", 0, 1]);
    expect(r.broker.view().ask).toBeNull();
  }
  // The same folder with other texts around it is still what was meant.
  const r = makeRig(), pressed = moving(r, save("Documents"), [save("Documents", { title: "Letter 2" })]);
  expect(await act(r, pixel(await see(r)))).toEqual({ ok: true });
  expect(pressed.length).toBe(1);
});

test("aimed 5: the default button goes from Cancel to Quit Anyway: Enter is not pressed, nobody is asked", async () => {
  for (const effect of ["Quit Anyway", "Send", null]) {
    const r = makeRig();
    expect(await during(r, field("Name", { effect: "Cancel" }), [field("Name", { effect })], enter)).toEqual(["changed", 0, 1]);
    expect(r.broker.view().ask).toBeNull();
  }
});

test("aimed 6: Enter in Safari's address field while its suggestions, title and text change: pressed once", async () => {
  const address = (n: number, text: string) => probeOf("Address", { app: "Safari", bundleId: "com.apple.Safari", title: `Page ${n}`, effect: null, enterIn: { web: false, text }, target: target("Address and search", { role: "AXTextField", context: [`Page ${n}`, `suggestion ${n}`] }) });
  // `moving` counts the text as the target, which makes it stricter than the real helper: judged anew, and pressed.
  expect(await during(makeRig(), address(1, "exa"), [address(2, "example.com")], enter)).toEqual(["ok", 1, 2]);
  expect(await during(makeRig(), address(1, "exa"), [address(2, "exa")], enter)).toEqual(["ok", 1, 1]);
  // What it would open now is judged all the same.
  expect(await during(makeRig(), address(1, "exa"), [address(1, "javascript:x")], enter)).toEqual(["held", 0, 1]);
});

test("aimed 8: Cancel becomes Delete under a click: no question, changed", async () => {
  const r = makeRig();
  expect(await during(r, button("Cancel"), [button("Delete")], pixel)).toEqual(["changed", 0, 1]);
  expect([r.broker.view().ask, r.rig.count("card")]).toEqual([null, 0]);
  expect(looked()[0]).toContain("target.name");
  expect(logged.join()).not.toContain("Delete");
});

test("aimed 8: another target comes while the question is prepared: it is not asked about", async () => {
  const r = makeRig();
  moving(r, button("Send"));
  r.rig.on.probe = ({ crop }) => ({ probe: button(crop || r.rig.count("probe") > 1 ? "Delete" : "Send") });
  const going = act(r, pixel(await see(r)));
  await r.rig.advance(3_000);
  expect([why(await going), r.broker.view().ask, r.rig.count("card"), r.rig.count("act")]).toEqual(["changed", null, 0, 0]);
});

test("aimed 11: a Yes for a drag to Work in account A is not used for account B", async () => {
  const r = makeRig();
  const drag = (account: string) => button("Send", [], { to: target("Work", { context: [account] }) });
  const pressed = moving(r, drag("A"), [drag("B")]);
  const a: Act = { verb: "drag", snap: await see(r), at: { ref: 1 }, to: { ref: 2 } };
  expect(why(await act(r, a))).toBe("held");
  r.broker.answer(r.broker.view().ask!.id, true);
  expect(why(await act(r, a))).toBe("held");
  expect(pressed).toEqual([]);
});

test("case 2: another harmless name, place or drop target is not what was meant: changed, not pressed", async () => {
  const drop = (to: string) => button("File", [], { to: target(to) });
  for (const [from, into] of [[button("Cancel"), button("Close")], [button("Close"), button("Close", [], { spot: "s2" })], [button("Close"), button("Close", [], { pid: 2 })], [drop("Work"), drop("Home")]] as const) {
    const r = makeRig();
    const pressed = moving(r, from, [into]);
    const snap = await see(r);
    const going = act(r, from.to ? { verb: "drag", snap, at: { ref: 1 }, to: { ref: 2 } } : click(snap));
    await r.rig.advance(3_000);
    expect(why(await going)).toBe("changed");
    expect([pressed, r.rig.count("act")]).toEqual([[], 1]);
  }
});

test("case 3: OK whose text turns from Close tab to something else, risky or not: not pressed, nobody is asked", async () => {
  for (const [a, text] of [[click, "Pay 200"], [pixel, "Overwrite the file?"]] as const) {
    const r = makeRig();
    expect(await during(r, button("OK", ["Close tab"]), [button("OK", [text])], a)).toEqual(["changed", 0, 1]);
    expect(r.rig.last("act")).toHaveProperty("around");
    expect(r.broker.view().ask).toBeNull();
  }
  expect(looked()[0]).toContain("target.context");
});

test("vague: Enter whose default button is OK in both looks, but of another dialog, is not pressed", async () => {
  const inDialog = (text: string) => probeOf("Name", { effect: "OK", target: target("Name", { role: "AXTextField", context: [text] }) });
  expect(await during(makeRig(), inDialog("Show tips?"), [inDialog("Overwrite the file?")], enter)).toEqual(["changed", 0, 1]);
});

test("vague: a drag that ends on Yes in another dialog is not done", async () => {
  const drop = (text: string) => button("File", [], { to: target("Yes", { context: [text] }) });
  expect(await during(makeRig(), drop("Show tips?"), [drop("Overwrite the file?")], (snap) => ({ verb: "drag", snap, at: { ref: 1 }, to: { ref: 2 } }))).toEqual(["changed", 0, 1]);
});

test("a thing that is the trash by now is another one", async () => {
  const bin = (trash: boolean) => probeOf("Folder", { spot: "s", target: target("Folder", { trash }) });
  expect(await during(makeRig(), bin(false), [bin(true)], pixel)).toEqual(["changed", 0, 1]);
});

test("case 4: the owner said yes, then the texts around change: asked again, never pressed with the old Yes", async () => {
  const r = makeRig();
  const pressed = moving(r, button("Send", ["To Andi"]), [button("Send", ["To Budi"])]);
  const snap = await see(r);
  expect(why(await act(r, click(snap)))).toBe("held");
  r.broker.answer(r.broker.view().ask!.id, true);
  expect(why(await act(r, click(snap)))).toBe("held");
  expect([pressed, r.rig.count("act")]).toEqual([[], 1]);
  r.broker.answer(r.broker.view().ask!.id, true);
  expect(why(await act(r, click(snap)))).toBe("ok");
  expect(pressed.map((p) => p.target.context)).toEqual([["To Budi"]]);
});

test("case 5: a Yes serves the second try of the same action, and is void after it", async () => {
  const r = makeRig();
  const pressed = moving(r, button("Send"), [notHeld()]);
  const snap = await see(r);
  await act(r, click(snap));
  r.broker.answer(r.broker.view().ask!.id, true);
  expect(why(await act(r, click(snap)))).toBe("ok");
  expect([pressed.length, r.rig.count("act")]).toEqual([1, 2]);
  expect(r.rig.audits.filter((a) => a.verb === "click").map((a) => a.decision)).toEqual(["ask", "allow"]);
  lookedOnce("nothing");
  expect(why(await act(r, click(snap)))).toBe("held");
  expect(pressed).toHaveLength(1);
});

test("case 5: a Yes is void too when every try failed", async () => {
  const r = makeRig();
  const pressed = moving(r, button("Send"), Array.from({ length: 100 }, notHeld));
  await act(r, click(await see(r)));
  r.broker.answer(r.broker.view().ask!.id, true);
  const going = act(r, click(await see(r)));
  await r.rig.advance(3_000);
  expect(why(await going)).toBe("changed");
  r.rig.on.act = undefined;
  expect(why(await act(r, click(await see(r))))).toBe("held");
  expect(pressed).toEqual([]);
});

test("case 6: a target that never holds still: changed after 2 s, nothing pressed, the look is over", async () => {
  const r = makeRig();
  let n = 0;
  moving(r, button("Open"));
  r.rig.on.probe = () => ({ probe: button("Open", [], { hash: `h${++n}` }) });
  const snap = await see(r);
  const from = r.rig.now();
  let ended = 0;
  const going = act(r, click(snap)).then((got) => ((ended = r.rig.now() - from), got));
  await settle();
  expect([r.rig.count("probe"), r.rig.count("act")]).toEqual([2, 2]); // the second try waits for nothing
  await r.rig.advance(60);
  expect(r.rig.count("act")).toBe(3);
  await r.rig.advance(3_000);
  expect(why(await going)).toBe("changed");
  expect(ended).toBeGreaterThanOrEqual(2_000);
  expect(ended).toBeLessThanOrEqual(2_060);
  lookedOnce("place");
  const before = work(r);
  expect(why(await act(r, click(snap)))).toBe("see-first");
  expect(work(r)).toBe(before);
  expect(r.rig.timers()).toBe(0);
});

test("a target that holds still again after a while is pressed once, and its look stays good", async () => {
  const r = makeRig();
  const pressed = moving(r, button("Open"), Array.from({ length: 5 }, notHeld));
  const snap = await see(r);
  const going = act(r, click(snap));
  await r.rig.advance(1_000);
  expect(why(await going)).toBe("ok");
  expect([pressed.length, r.rig.count("act")]).toEqual([1, 6]);
  expect(why(await act(r, click(snap)))).toBe("ok");
});

test("case 7: changed after something went out is never tried again", async () => {
  for (const err of [new HelperError("changed", "", undefined, { began: true }), new HelperError("changed", "", 3, {})]) {
    const r = makeRig();
    const pressed = moving(r, field("Name"), [err]);
    const got = await act(r, { verb: "type", snap: await see(r), text: "Rina" });
    expect(got).toMatchObject({ refused: "changed", began: true });
    expect([pressed, r.rig.count("probe"), r.rig.count("act")]).toEqual([[], 1, 1]);
  }
});

for (const [name, how, want] of [
  ["Stop", (r: Rig) => r.broker.stop(), "stopped"],
  ["Esc", (r: Rig) => r.rig.emit({ ev: "stop" }), "stopped"],
  ["the owner's mouse", (r: Rig) => r.rig.emit({ ev: "owner" }), "paused"],
  ["a locked screen", (r: Rig) => r.rig.emit({ ev: "screen", locked: true }), "locked"],
  ["a lost connection", (r: Rig) => r.rig.die(), "helper"],
] as const) {
  test(`case 8: ${name} between two tries ends it at once, with no look or press after it`, async () => {
    const r = makeRig();
    const pressed = moving(r, button("Open"), Array.from({ length: 100 }, notHeld));
    const going = act(r, click(await see(r)));
    await r.rig.advance(300);
    const before = work(r);
    expect(before).toBeGreaterThan(6);
    how(r);
    expect(why(await going)).toBe(want); // the clock stands still
    await r.rig.advance(3_000);
    expect([pressed, work(r)]).toEqual([[], before]);
  });
}

test("case 8: a caller that went away between two tries: nothing more is sent", async () => {
  const r = makeRig();
  moving(r, button("Open"), Array.from({ length: 100 }, notHeld));
  const gone = new AbortController();
  const going = r.broker.agent({ agent: A, do: "act", act: click(await see(r)) }, gone.signal);
  await r.rig.advance(300);
  const before = work(r);
  gone.abort();
  await r.rig.advance(100);
  expect(why(await going)).toBe("see-first");
  expect(work(r)).toBe(before);
});

test("case 10: the focus jumps to a password field between two tries: secure, nothing typed", async () => {
  const secret = probeOf("Password", { target: target("Password", { role: "AXTextField", secure: true }) });
  for (const turns of [[secret], [notHeld(), new HelperError("secure", "This is a password field.")]]) {
    const r = makeRig();
    const pressed = moving(r, field("Name"), turns);
    expect(why(await act(r, { verb: "type", snap: await see(r), text: "Rina" }))).toBe("secure");
    expect(pressed).toEqual([]);
  }
});

test("a question is about the look whose picture is shown, also when the target changed before it", async () => {
  const r = makeRig();
  moving(r, button("Send"));
  const later = [button("Send", ["To Andi"], { hash: "h1" }), button("Send", ["To Budi"], { hash: "h2", crop: "b2xk" }), button("Send", ["To Citra"], { hash: "h2", crop: "bmV3" })];
  r.rig.on.probe = () => ({ probe: later.shift() });
  expect(why(await act(r, click(await see(r))))).toBe("held");
  expect(r.rig.last("card")).toMatchObject({ crop: "bmV3" });
  r.broker.answer(r.broker.view().ask!.id, true);
  const pressed = moving(r, button("Send", ["To Citra"]));
  expect(why(await act(r, click(await see(r))))).toBe("ok");
  expect(pressed).toHaveLength(1);
});

test("a checkbox that got its state meanwhile is not pressed again", async () => {
  const box = (on: boolean) => probeOf("News", { target: target("News", { role: "AXCheckBox" }), on });
  const r = makeRig();
  const pressed = moving(r, box(false), [box(true)]);
  r.rig.on.find = () => ({ snap: { id: "find-1", nodes: [{ ref: 7, role: "AXCheckBox", name: "News", frame: { x: 0, y: 0, w: 9, h: 9 }, secure: false }] }, bundleId: "com.apple.mail" });
  const got = await r.broker.agent({ agent: A, do: "run", steps: [{ line: 1, text: "check", do: "act", act: { verb: "click", at: { name: "News" } }, set: true }] });
  expect(got).toMatchObject({ ok: true, run: { done: [{ line: 1, note: "already so" }] } });
  expect([pressed, r.rig.count("act")]).toEqual([[], 1]);
});

test("badges are read by the linked helper alone: no lock, no watching of the hand, also while locked and stopped", async () => {
  const r = makeRig();
  const answer = { apps: [{ id: "a", name: "A", badge: "1", social: true }], unread: [] };
  r.rig.on.badges = () => answer;
  expect(await r.broker.badges()).toEqual(answer);
  expect(r.rig.calls.map((c) => c.m)).toEqual(["hello", "badges"]);
  expect(r.broker.view()).toMatchObject({ state: "ready", user: null });
  r.rig.emit({ ev: "screen", locked: true });
  r.broker.stop();
  await settle();
  expect(await r.broker.badges()).toEqual(answer);
  expect([r.rig.connects, r.rig.count("badges")]).toEqual([1, 2]);
});

test("sent, with nothing read back to compare: the program did not confirm it, never that nothing changed", async () => {
  const r = makeRig();
  r.rig.on.act = () => ({ outcome: "sent" });
  const got = await act(r, click(await see(r)));
  expect(got).toEqual({ ok: true, unconfirmed: true });
  expect(unsureText(got as { unconfirmed?: true })).toBe("the program did not confirm it");
});

const compose: Step = { line: 1, text: 'click "Compose"', do: "act", act: { verb: "click", at: { name: "Compose" } } };
const pressEnter: Step = { line: 2, text: "key enter", do: "act", act: { verb: "key", keys: "enter" }, claim: { leads: "none", what: "nothing" } };

/** A helper that says `same` as the real one does: only of its own last look. `picture`: what the window shows now. */
function honest(r: Rig, title: () => string, picture: () => unknown = () => "") {
  let last = { id: "", picture: undefined as unknown };
  r.rig.on.see = ({ since }) => {
    const now = { id: `snap-${r.rig.count("see")}`, picture: picture() }, same = since === last.id && Bun.deepEquals(now.picture, last.picture);
    last = now;
    return { snap: { id: now.id, app: "Mail", bundleId: "com.apple.mail", windowId: 1, title: title(), display: {}, nodes: [node(1)], ...(same && { same }) } };
  };
}

/** A list, after the agent has seen "Inbox". `title`: of the window after so many steps. `stale`: the key is looked at anew before it goes out. */
async function endOfList(steps: Step[], title: (acts: number) => string, stale = false, picture: (acts: number) => unknown = () => "") {
  const r = makeRig();
  honest(r, () => title(r.rig.count("act")), () => picture(r.rig.count("act")));
  r.rig.on.find = () => ({ snap: { id: "find-1", nodes: [{ ...node(7), name: "Compose" }] }, bundleId: "com.apple.mail" });
  let moved = stale;
  r.rig.on.probe = ({ act }) => {
    const { verb } = act as { verb: string };
    if (verb === "key" && moved) {
      moved = false;
      throw new HelperError("changed", "The screen changed.");
    }
    return { probe: verb === "key" ? probeOf("Message", { effect: "Next" }) : probeOf("Compose") }; // a default button that is not asked
  };
  r.rig.on.act = () => ({ outcome: "done" });
  await see(r);
  const list = async () => {
    const going = r.broker.agent({ agent: A, do: "run", steps });
    await r.rig.advance(5_000, 250);
    const got = await going;
    if (!got.ok || !got.run?.snap) throw new Error(`no list: ${JSON.stringify(got)}`);
    return { run: got.run, same: got.run.snap.same };
  };
  return { r, list };
}

test("a look taken in the middle of a list is not the agent's last look", async () => {
  const { r, list } = await endOfList([compose, pressEnter], () => "Inbox", true);
  const { run, same } = await list();
  expect([run.stop, run.done.length, r.rig.count("see")]).toEqual([undefined, 2, 3]); // the agent's, the one in the middle, the end
  expect([r.rig.last("see")?.since, same]).toEqual(["snap-1", undefined]);
});

test("a list that ends on what the agent was shown says so once, also a second list", async () => {
  const { list } = await endOfList([compose], () => "Inbox");
  expect((await list()).same).toBe(true);
  expect((await list()).same).toBe(true);
  // The window a list ends on was shown too, so the next list is compared with that one.
  const moved = await endOfList([compose], (acts) => (acts ? "New message" : "Inbox"));
  expect((await moved.list()).same).toBeUndefined();
  expect((await moved.list()).same).toBe(true);
});

test("one letter more in the picture, with the same list: nothing is said", async () => {
  const { list } = await endOfList([compose], () => "Inbox", false, (acts) => "a".repeat(acts));
  expect((await list()).same).toBeUndefined();
});

test("a plain look is compared with the one its own agent was shown last, and with no other", async () => {
  const r = makeRig();
  let title = "Inbox";
  honest(r, () => title);
  const look = async (agent = A) => {
    const got = await r.broker.agent({ agent, do: "see", image: true });
    if (!got.ok || !got.snap) throw new Error(`no look: ${JSON.stringify(got)}`);
    return [r.rig.last("see")?.since, got.snap.same];
  };
  expect(await look()).toEqual([undefined, undefined]);
  expect(await look()).toEqual(["snap-1", true]);
  await r.broker.agent({ agent: A, do: "release" });
  expect(await look(B)).toEqual([undefined, undefined]);
  await r.broker.agent({ agent: B, do: "release" });
  expect(await look()).toEqual([undefined, undefined]);
  // The picture alone is not enough either: a list that differs speaks against it.
  title = "Sent";
  expect(await look()).toEqual(["snap-4", undefined]);
});

test("the one real instance wrote nothing when it was loaded", () => {
  expect(typeof desktop.enabled).toBe("function");
  expect(existsSync(join(home.app, "desktop"))).toBe(false);
});
