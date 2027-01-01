import { afterEach, beforeEach, expect, test } from "bun:test";
import { HelperError } from "../src/desktop/desktop.client.ts";
import { badSteps } from "../src/desktop/desktop.gate.ts";
import type { ActResult, Agent, Ask, Named, Probe, Reason, RunView, Step, StepAct } from "../src/desktop/desktop.types.ts";
import { runText } from "../src/desktop/desktop.look.ts";
import { REFUSAL_TEXT } from "../src/desktop/desktop.words.ts";
import { markActor } from "../src/server/access.guard.ts";
import { desktopApiDeps, desktopModule } from "../src/server/desktop.api.ts";
import { halfDone, inList, lookBehind as toldBehind, refusal } from "../src/server/desktop.say.ts";
import { STILL_THERE } from "../src/server/desktop.step.ts";
import { A, B, desk, makeRig, moving, NEVER, probeOf, type Rig, see, settle, target, wait, why } from "./desktop.rig.ts";
import { useTempHome } from "./test.home.ts";
import { DESKTOP_NAME } from "../src/desktop/desktop.name.ts";

// Lists of steps on the real broker with a fake helper and clock. The numbers are the cases of the brief (task #326).

useTempHome();
const saved = { error: console.error, warn: console.warn };
let logged: string[] = [];
beforeEach(() => {
  logged = [];
  console.error = console.warn = (...a: unknown[]) => void logged.push(a.join(" "));
});
afterEach(() => void Object.assign(console, saved));

let line = 0;
beforeEach(() => void (line = 0));
type Bare = Step extends infer S ? (S extends Step ? Omit<S, "line" | "text"> : never) : never;
const step = (s: Bare, text: string): Step => ({ line: ++line, text, ...s }) as Step;
const doing = (act: StepAct, set?: boolean): Step => step({ do: "act", act, ...(set === undefined ? {} : { set }) }, `${act.verb}`);
const press = (name: string): Step => doing({ verb: "click", at: { name } });
const check = (name: string, set = true): Step => doing({ verb: "click", at: { name } }, set);
const waitFor = (name: string, ms: number, gone = false): Step => step({ do: "wait", for: { name }, gone, ms }, `wait ${name}`);
const rest = (ms: number): Step => step({ do: "pause", ms }, `wait ${ms}ms`);

/** Every name is on the screen; the probe of a place found by name is that name's. `over`: what is special about one. */
function onScreen(r: Rig, over: Record<string, Partial<Probe>> = {}) {
  const names: string[] = [];
  r.rig.on.find = ({ named }) => {
    const { name } = named as Named;
    if (!names.includes(name)) names.push(name);
    const ref = 100 + names.indexOf(name);
    return { snap: { id: `find-${r.rig.count("find")}`, nodes: [{ ref, role: "AXButton", name, frame: { x: 0, y: 0, w: 400, h: 200 }, secure: false }] }, bundleId: "com.apple.mail" };
  };
  r.rig.on.probe = ({ act }) => {
    const { at } = act as { at?: { ref?: number } };
    const name = at?.ref !== undefined && at.ref >= 100 ? names[at.ref - 100]! : null;
    return { probe: name === null ? r.rig.probe : probeOf(name, over[name]) };
  };
  return over;
}

const run = (r: Rig, steps: Step[], o: { agent?: Agent; snap?: string; behind?: string; signal?: AbortSignal } = {}) => {
  expect(badSteps(steps, o.snap, o.behind)).toBeNull();
  return r.broker.agent({ agent: o.agent ?? A, do: "run", steps, ...(o.snap ? { snap: o.snap } : {}), ...(o.behind ? { behind: o.behind } : {}) }, o.signal);
};
const goOn = (r: Rig, agent = A) => r.broker.agent({ agent, do: "rest" });
const more = (r: Rig, id: string, after = 0, signal?: AbortSignal) => r.broker.agent({ agent: A, do: "more", run: id, after }, signal);
/** The list of an answer; every list that started answers ok. */
function listOf(got: ActResult): RunView {
  if (!got.ok || !got.run) throw new Error(`no list: ${JSON.stringify(got)}`);
  return got.run;
}
const lines = (v: { line: number }[]) => v.map((x) => x.line);
const reason = (v: RunView) => (v.stop ? why(v.stop.why) : null);
const pressed = (r: Rig) => r.rig.calls.filter((c) => c.m === "act").length;
const yes = (r: Rig) => r.broker.answer(r.broker.view().ask!.id, true);

test("1: three steps that pass: all done, with a look at the end and one audit line each", async () => {
  const r = makeRig();
  r.rig.probe = probeOf("Reload", { target: target("Reload", { role: "AXTextField" }) }); // what has the focus
  onScreen(r);
  const got = listOf(await run(r, [press("Name"), doing({ verb: "type", text: "Rina" }), press("Reload")]));
  expect(got).toMatchObject({ of: 3, more: false, left: [], snap: { app: "Mail" } });
  expect(lines(got.done)).toEqual([1, 2, 3]);
  expect(got.stop).toBeUndefined();
  expect(got.snap!.image).toBeUndefined();
  expect(pressed(r)).toBe(3);
  expect(r.rig.audits.map((a) => `${a.verb}:${a.decision}`)).toEqual(["click:allow", "type:allow", "click:allow", "see:allow"]);
  expect(r.rig.audits.at(-1)).toEqual({ verb: "see", decision: "allow", agent: A, app: "Mail" });
  expect(r.broker.view().action).toMatchObject({ verb: "click", name: "Reload", step: { n: 3, of: 3 } });
  // Each act carries the hash of its own probe.
  expect(r.rig.calls.filter((c) => c.m === "act").map((c) => c.fields.expect)).toEqual(["h-Name", "h-Reload", "h-Reload"]);
});

test("2: an ambiguous name stops the list there; the rest starts with that step, also after a look", async () => {
  const r = makeRig();
  onScreen(r);
  const find = r.rig.on.find!;
  const near = [{ kind: "button", name: "Edit" }, { kind: "link", name: "Edit" }];
  let twice = true;
  r.rig.on.find = (f) => ((f.named as Named).name === "Edit" && twice ? Promise.reject(new HelperError("ambiguous", "two", undefined, { near })) : find(f));
  const got = listOf(await run(r, [press("Open"), press("Edit"), press("Close")]));
  expect(got.stop).toMatchObject({ line: 2, near, why: { refused: "ambiguous" } });
  expect(lines(got.done)).toEqual([1]);
  expect(lines(got.left)).toEqual([2, 3]);
  expect(pressed(r)).toBe(1);
  await see(r);
  twice = false;
  const then = listOf(await goOn(r));
  expect(lines(then.done)).toEqual([2, 3]);
  expect(then.stop).toBeUndefined();
  expect(pressed(r)).toBe(3);
  expect(why(await goOn(r))).toBe("see-first"); // nothing is left of it
});

test("3: a step that asks: after Yes the rest does it without a new question", async () => {
  const r = makeRig();
  onScreen(r);
  const got = listOf(await run(r, [press("Name"), press("Send"), press("Close")]));
  expect(got.stop).toMatchObject({ line: 2, why: { ok: false, held: { name: "Send", app: "Mail", risk: "send" } } });
  expect(got.stop!.why).not.toHaveProperty("held.crop");
  expect(got.snap).toBeUndefined();
  expect(r.rig.last("card")).toMatchObject({ crop: "Y3JvcA==" });
  expect(why(await goOn(r))).toBe("asking");
  yes(r);
  expect(await wait(r)).toEqual({ ok: true });
  const then = listOf(await goOn(r));
  expect(lines(then.done)).toEqual([2, 3]);
  expect(r.rig.audits.filter((a) => a.decision === "ask")).toHaveLength(1);
});

test("3: after No the rest is denied and the last step never runs", async () => {
  const r = makeRig();
  onScreen(r);
  await run(r, [press("Name"), press("Send"), press("Close")]);
  r.broker.answer(r.broker.view().ask!.id, false);
  expect(why(await wait(r))).toBe("denied");
  const then = listOf(await goOn(r));
  expect(reason(then)).toBe("denied");
  expect(lines(then.left)).toEqual([2, 3]);
  expect(pressed(r)).toBe(1);
});

test("4: the Yes was for another row: asked again, nothing pressed", async () => {
  const r = makeRig();
  const over = onScreen(r);
  await run(r, [press("Send")]);
  yes(r);
  over.Send = { spot: "s-another-row" };
  expect(reason(listOf(await goOn(r)))).toBe("held");
  expect(pressed(r)).toBe(0);
});

test("the target changes on every look before the question: three rounds, found once more, then changed and no question", async () => {
  const r = makeRig();
  onScreen(r);
  let probes = 0;
  r.rig.on.probe = () => ({ probe: probeOf("Send", { hash: `h${++probes}` }) });
  expect(reason(listOf(await run(r, [press("Send")])))).toBe("changed");
  expect(r.broker.view().ask).toBeNull();
  const rounds = [undefined, true, true, true];
  expect(r.rig.calls.filter((c) => c.m === "probe").map((c) => c.fields.crop)).toEqual([...rounds, ...rounds]);
  expect([r.rig.count("find"), pressed(r)]).toEqual([2, 0]);
});

test("the target changes once between the rules and the question: judged anew, one question", async () => {
  const r = makeRig();
  onScreen(r);
  let probes = 0;
  r.rig.on.probe = () => ({ probe: probeOf("Send", { hash: ++probes === 1 ? "h1" : "h2" }) });
  expect(reason(listOf(await run(r, [press("Send")])))).toBe("held");
  expect(r.rig.calls.filter((c) => c.m === "probe").map((c) => c.fields.crop)).toEqual([undefined, true, true]);
});

test("case 9: a named button moved by a layout shift is found again and pressed once", async () => {
  const r = makeRig();
  const over = onScreen(r);
  const accept: number[] = [];
  r.rig.on.act = () => {
    if (over.Save) return (accept.push(r.rig.count("find")), {});
    over.Save = { hash: "h-lower", spot: "s-lower" }; // the page moved while the pointer was on its way
    return Promise.reject(new HelperError("changed", "The screen changed."));
  };
  const going = run(r, [press("Save"), press("Close")]);
  await r.rig.advance(3_000);
  const got = listOf(await going);
  expect(got.stop).toBeUndefined();
  expect(accept).toEqual([2, 3]); // Save after the second search, then Close
  expect(r.rig.calls.filter((c) => c.m === "act").map((c) => c.fields.expect)).toEqual(["h-Save", "h-lower", "h-Close"]);
});

/** One step on a thing found by name while the screen turns into `turns`. */
async function during(first: Probe, turns: Probe[], s: Step, r = makeRig(), behind?: string) {
  const got = moving(r, first, turns);
  const going = run(r, [s], { behind });
  await r.rig.advance(6_000);
  const list = listOf(await going);
  return { came: reason(list) ?? "ok", note: list.done[0]?.note, pressed: got.length, finds: r.rig.count("find") };
}
const archive = (row: string[], over: Partial<Probe> = {}) => probeOf("Archive", { target: target("Archive", { row }), ...over });

test("aimed 2: the only Archive, whose own row shows a running percentage, is pressed once", async () => {
  const turns = [archive(["12 %"]), archive(["13 %"])];
  expect(await during(archive(["11 %"]), turns, press("Archive"))).toEqual({ came: "ok", note: undefined, pressed: 1, finds: 1 });
});

test("vague: a named OK found again in another dialog is not pressed; in the same one, only moved, it is", async () => {
  const ok = (text: string, spot = "s") => probeOf("OK", { spot, target: target("OK", { context: [text] }) });
  expect(await during(ok("Show tips?"), [ok("Overwrite the file?", "s-lower")], press("OK"))).toMatchObject({ came: "changed", pressed: 0, finds: 2 });
  expect(await during(ok("Show tips?"), [ok("Show tips?", "s-lower")], press("OK"))).toMatchObject({ came: "ok", pressed: 1, finds: 2 });
});

test("vague: a named Save is no vague name: other texts around it may change, also when it moved", async () => {
  const save = (text: string, spot = "s") => probeOf("Save", { spot, target: target("Save", { context: [text] }) });
  expect(await during(save("1 word"), [save("2 words")], press("Save"))).toMatchObject({ came: "ok", pressed: 1, finds: 1 });
  expect(await during(save("1 word"), [save("2 words", "s-lower")], press("Save"))).toMatchObject({ came: "ok", pressed: 1, finds: 2 });
});

test("aimed 3: a checkbox turned on by itself: check says already so, a plain click by name never turns it off", async () => {
  const box = (on: boolean) => probeOf("News", { target: target("News", { role: "AXCheckBox" }), on });
  expect(await during(box(false), [box(true)], check("News"))).toMatchObject({ came: "ok", note: "already so", pressed: 0 });
  // Also not when it is found a second time.
  expect(await during(box(false), [box(true)], press("News"))).toMatchObject({ came: "changed", pressed: 0, finds: 2 });
});

test("aimed 7: Archive #2 is another one after a shift: not found again, not pressed", async () => {
  const second = doing({ verb: "click", at: { name: "Archive", nth: 2 } });
  for (const next of [archive(["Budi"]), archive(["Andi"], { spot: "s-lower" })]) {
    expect(await during(archive(["Andi"]), [next], second)).toEqual({ came: "changed", note: undefined, pressed: 0, finds: 1 });
  }
  const drag = doing({ verb: "drag", at: { name: "File" }, to: { name: "Archive", nth: 2 } });
  const drop = (row: string[]) => probeOf("File", { to: target("Archive", { row }) });
  expect(await during(drop(["Andi"]), [drop(["Budi"])], drag)).toMatchObject({ came: "changed", pressed: 0, finds: 1 });
});

/** A drawing in parts; the screen is `after` once the first part went out. With `yes` he is asked first and allows it. */
async function drawn(first: Partial<Probe>, after: Partial<Probe>, yes = false) {
  const r = makeRig();
  const canvas = { ...probeOf("Canvas", { target: target("Canvas", { role: "AXImage" }) }), ...first };
  moving(r, canvas);
  const send = r.rig.on.act!;
  r.rig.on.act = (f) => {
    const sent = send(f);
    moving(r, { ...canvas, ...after }); // also takes the place of this
    return sent;
  };
  const path = Array.from({ length: 21 }, (_, i) => `M0 ${(i * 40) / 21}H100`).join("");
  let got = listOf(await run(r, [step({ do: "draw", path, in: { name: "Canvas" } }, "draw")]));
  if (yes) {
    expect([reason(got), pressed(r)]).toEqual(["held", 0]);
    expect(r.broker.answer(r.broker.view().ask!.id, true)).toBe(true);
    got = listOf(await goOn(r));
  }
  return { r, stop: got.stop?.why, parts: pressed(r) };
}

test("aimed 9: a drawing without a Yes whose window becomes ours after part 1: no part 2, told as begun", async () => {
  const { r, stop, parts } = await drawn({}, { title: "Overview · claude-manager" });
  expect(stop).toMatchObject({ refused: "changed", began: true });
  expect([parts, r.broker.view().ask]).toEqual([1, null]);
  // A refusal of the rules is told as that; another title that needs no question goes on.
  expect((await drawn({}, { enabled: false })).stop).toMatchObject({ refused: "disabled", began: true });
  const on = await drawn({}, { title: "Drawing, edited" });
  expect([on.stop, on.parts > 1]).toEqual([undefined, true]);
});

test("aimed 10: a drawing after a Yes for Doc A stops at Doc B, and goes on when only a counter beside it changes", async () => {
  const term = { app: "Terminal", bundleId: "com.apple.terminal", title: "Doc A" };
  const other = await drawn(term, { title: "Doc B" }, true);
  expect(other.stop).toMatchObject({ refused: "changed", began: true });
  expect(other.parts).toBe(1);
  const counted = await drawn(term, { target: target("Canvas", { role: "AXImage", context: ["2 lines"] }) }, true);
  expect([counted.stop, counted.parts > 1]).toEqual([undefined, true]);
  // The Yes opens nothing that no Yes may open.
  expect((await drawn(term, { enabled: false }, true)).stop).toMatchObject({ refused: "disabled", began: true });
});

test("a place by number is not looked for again", async () => {
  const r = makeRig();
  moving(r, probeOf("Save"), [probeOf("Save", { spot: "s-lower" })]);
  const going = run(r, [doing({ verb: "click", at: { ref: 1 } })], { snap: await see(r) });
  await r.rig.advance(3_000);
  expect(reason(listOf(await going))).toBe("changed");
  expect([r.rig.count("find"), pressed(r)]).toEqual([0, 1]);
});

test("a later part of a drawing is tried again only while nothing of it went out", async () => {
  for (const began of [undefined, true] as const) {
    const r = makeRig();
    onScreen(r, { Canvas: { target: target("Canvas", { role: "AXImage" }) } });
    r.rig.on.act = () => (r.rig.count("act") === 2 ? Promise.reject(new HelperError("changed", "", undefined, { began })) : {});
    // 21 lines across: more than one part.
    const path = Array.from({ length: 21 }, (_, i) => `M0 ${(i * 40) / 21}H100`).join("");
    const got = listOf(await run(r, [step({ do: "draw", path, in: { name: "Canvas" } }, "draw")]));
    const parts = r.rig.calls.filter((c) => c.m === "act").map((c) => JSON.stringify((c.fields.act as { strokes: unknown }).strokes));
    if (began) {
      expect(got.stop!.why).toMatchObject({ refused: "changed", began: true });
      expect(parts).toHaveLength(2);
    } else {
      expect(got.stop).toBeUndefined();
      expect(parts[2]).toBe(parts[1]!);
      expect(new Set(parts).size).toBe(parts.length - 1);
    }
  }
});

test("5: Stop between two steps, then Allow at once: the list is over and nothing more is sent", async () => {
  const r = makeRig();
  onScreen(r);
  const going = run(r, [press("Name"), rest(5_000), press("Reload")]);
  await settle();
  expect(pressed(r)).toBe(1);
  r.broker.stop();
  await r.broker.allow(true);
  const before = r.rig.calls.filter((c) => !["stop", "resume"].includes(c.m)).length;
  const got = listOf(await going);
  expect(reason(got)).toBe("see-first");
  expect(got.more).toBe(false);
  await r.rig.advance(6_000);
  expect(r.rig.calls.filter((c) => !["stop", "resume"].includes(c.m))).toHaveLength(before);
  expect(why(await goOn(r))).toBe("see-first");
  expect(why(await more(r, got.id))).toBe("see-first");
});

test("5: Stop, Allow and the same agent takes the Mac again, all while the list sleeps: it does not go on", async () => {
  const r = makeRig();
  onScreen(r);
  const going = run(r, [press("Name"), rest(5_000), press("Reload")]);
  await settle();
  r.broker.stop();
  const allowed = r.broker.allow(true);
  const again = r.broker.agent({ agent: A, do: "see", image: false });
  await allowed;
  expect(why(await again)).toBe("ok");
  await r.rig.advance(6_000);
  expect(reason(listOf(await going))).toBe("see-first");
  expect(pressed(r)).toBe(1);
});

test("a Stop ends a list at once, and its answer says so", async () => {
  const r = makeRig();
  onScreen(r);
  const going = run(r, [waitFor("Done", 30_000), press("Reload")]);
  r.rig.on.find = () => NEVER;
  await settle();
  r.broker.stop();
  expect(reason(listOf(await going))).toBe("stopped");
  expect(why(await goOn(r))).toBe("stopped");
});

test("6: another agent is told busy; a release in the middle ends the list before its next step", async () => {
  const r = makeRig();
  onScreen(r);
  const going = run(r, [press("Name"), rest(5_000), press("Reload")]);
  await settle();
  expect(await r.broker.agent({ agent: B, do: "see", image: false })).toMatchObject({ refused: "busy", message: expect.stringContaining("Alpha") });
  await r.broker.agent({ agent: A, do: "release" });
  expect(reason(listOf(await going))).toBe("busy");
  expect(pressed(r)).toBe(1);
  await see(r, B);
  await r.broker.agent({ agent: B, do: "release" });
  await see(r);
  expect(why(await goOn(r))).toBe("see-first");
});

test("6: release and take again in one go: the list does not go on", async () => {
  const r = makeRig();
  onScreen(r);
  const going = run(r, [press("Name"), rest(5_000), press("Reload")]);
  await settle();
  await r.broker.agent({ agent: A, do: "release" });
  const again = r.broker.agent({ agent: A, do: "see", image: false });
  expect(reason(listOf(await going))).toBe("see-first");
  expect(why(await again)).toBe("ok");
  expect(pressed(r)).toBe(1);
});

test("7: the owner's hand before the press keeps the rest; it goes on in the same window only", async () => {
  const r = makeRig();
  onScreen(r);
  const probe = r.rig.on.probe!;
  let hand = true;
  r.rig.on.probe = (f) => {
    if (hand && r.rig.count("probe") === 2) r.rig.emit({ ev: "owner" });
    return probe(f);
  };
  const got = listOf(await run(r, [press("Name"), press("Reload"), press("Close")]));
  expect(reason(got)).toBe("paused");
  expect(lines(got.left)).toEqual([2, 3]);
  hand = false;
  await r.rig.advance(6_000);
  r.rig.front = { ...r.rig.front, windowId: 2 };
  expect(reason(listOf(await goOn(r)))).toBe("see-first");
  r.rig.front = { ...r.rig.front, windowId: 1 };
  const then = listOf(await goOn(r));
  expect(lines(then.done)).toEqual([2, 3]);
  expect(pressed(r)).toBe(3);
});

test("7: the owner's hand during the press: the step had begun, no rest", async () => {
  const r = makeRig();
  onScreen(r);
  r.rig.on.act = () => Promise.reject(new HelperError("paused", "hand", undefined, { began: true }));
  const got = listOf(await run(r, [press("Name"), press("Reload")]));
  expect(got.stop!.why).toMatchObject({ refused: "paused", began: true, message: expect.stringContaining("may already have happened") });
  await r.rig.advance(6_000);
  expect(why(await goOn(r))).toBe("see-first");
  expect(pressed(r)).toBe(1);
});

test("7: the owner's hand while a step waits on the helper ends the list, also when his quiet time is over by then", async () => {
  const r = makeRig();
  onScreen(r);
  const probe = r.rig.on.probe!;
  let answer = () => {};
  r.rig.on.probe = (f) => new Promise((resolve) => (answer = () => resolve(probe(f))));
  const going = run(r, [press("Name"), press("Reload")]);
  await settle();
  r.rig.emit({ ev: "owner" });
  await r.rig.advance(6_000);
  answer();
  expect(reason(listOf(await going))).toBe("paused");
  expect(pressed(r)).toBe(0);
});

test("every app step has one audit line with the program's name, and nothing of what the agent wrote", async () => {
  const r = makeRig();
  onScreen(r);
  const app = (name: string) => step({ do: "app", name }, `app "${name}"`);
  r.rig.apps.notes = { name: "Notes", bundleId: "com.apple.Notes", path: "/Applications/Notes.app" };
  const front = r.rig.front;
  r.rig.on.front = () => ({ front: r.rig.opened.length ? { ...front, pid: 9, app: "Notes", bundleId: "com.apple.Notes" } : front });
  expect(listOf(await run(r, [app("Mail"), app("notes")])).done).toEqual([{ line: 1, note: "already in front" }, { line: 2 }]);
  expect(reason(listOf(await run(r, [app("Nope")])))).toBe("bad-input");
  expect(r.rig.opened).toEqual(["/Applications/Notes.app"]);
  expect(r.rig.audits.filter((a) => a.verb === "app")).toEqual([
    { verb: "app", decision: "allow", agent: A, app: "Mail" },
    { verb: "app", decision: "allow", agent: A, app: "Notes" },
    { verb: "app", decision: "deny", agent: A, note: "bad-input" },
  ]);
});

test("8: the command is ended: no step after the running one", async () => {
  const r = makeRig();
  onScreen(r);
  const gone = new AbortController();
  const going = run(r, [press("Name"), rest(2_000), press("Reload")], { signal: gone.signal });
  await settle();
  gone.abort();
  await going;
  await r.rig.advance(5_000);
  expect(pressed(r)).toBe(1);
});

test("8: nobody asks again for 3 s: the list ends before its next step", async () => {
  const r = makeRig();
  onScreen(r);
  const going = run(r, [press("Name"), rest(4_000), rest(4_000), rest(4_000), rest(4_000), press("Reload")]);
  await r.rig.advance(10_000);
  const got = listOf(await going);
  expect(got).toMatchObject({ more: true });
  await r.rig.advance(12_000);
  expect(pressed(r)).toBe(1);
  const end = listOf(await more(r, got.id, got.done.length));
  expect(end.more).toBe(false);
  expect(reason(end)).toBe("see-first");
});

test("9: a long list answers after 10 s and again; each done step is told once", async () => {
  const r = makeRig();
  onScreen(r);
  const steps = [press("Name"), ...Array.from({ length: 6 }, () => rest(4_000)), press("Reload")];
  let going = run(r, steps);
  const told: number[] = [];
  const answers: boolean[] = [];
  for (;;) {
    for (let done = false; !done; ) {
      void going.then(() => (done = true));
      await settle();
      if (!done) await r.rig.advance(1_000);
    }
    const got = listOf(await going);
    told.push(...lines(got.done));
    answers.push(got.more);
    expect(got.of).toBe(8);
    if (!got.more) break;
    going = more(r, got.id, told.length);
  }
  expect(answers).toEqual([true, true, false]);
  expect(told).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
  expect(r.rig.timers()).toBe(0);
});

test("a list ends after 120 s, and its rest can go on", async () => {
  const r = makeRig();
  onScreen(r);
  let got = listOf(await answered(r, run(r, [...Array.from({ length: 30 }, () => rest(5_000)), press("Reload")])));
  while (got.more) got = listOf(await answered(r, more(r, got.id)));
  expect(got.stop!.why).toMatchObject({ refused: "see-first", message: "The list took more than 120 s." });
  expect(got.done).toHaveLength(23);
  expect(pressed(r)).toBe(0);
});
async function answered(r: Rig, going: Promise<ActResult>): Promise<ActResult> {
  let done = false;
  void going.then(() => (done = true));
  for (await settle(); !done; ) await r.rig.advance(1_000);
  return going;
}

test("12: the helper gives no answer to a press: no rest, and the answer says it may have happened", async () => {
  const r = makeRig();
  onScreen(r);
  r.rig.on.act = () => Promise.reject(new HelperError("helper", "did not answer act within 9000 ms", undefined, { began: true }));
  const got = listOf(await run(r, [press("Name"), press("Reload")]));
  expect(got.stop!.why).toMatchObject({ refused: "helper", began: true, message: expect.stringContaining("may be done") });
  expect(got.snap).toBeUndefined();
  expect(why(await goOn(r))).toBe("see-first");
  expect(r.rig.count("cancel")).toBe(0); // the client sends it
});

test("14: a typed text reaches nothing but the helper and the agent", async () => {
  const r = makeRig();
  onScreen(r);
  const SECRET = "test-only-hunter2";
  const type: Step = { ...doing({ verb: "type", text: SECRET }), text: `type "${SECRET}"` };
  r.rig.on.act = () => Promise.reject(new HelperError("helper", "no answer", 3, { began: true }));
  const got = listOf(await run(r, [press("Name"), type]));
  const outside = JSON.stringify([r.rig.audits, r.rig.note, r.broker.view(), logged, got.stop]);
  expect(outside).not.toContain("hunter2");
  // An unexpected fault too: its line names the list and the step only.
  r.rig.on.act = () => ({});
  r.rig.on.front = () => ({});
  const second = listOf(await run(r, [type]));
  expect(second.stop!.why).toMatchObject({ refused: "helper" });
  expect(logged.join("\n")).not.toContain("hunter2");
});

test("what a step says reaches no audit line, log, note or status: an app, a drawing, a typed text that is asked, failed steps", async () => {
  const SECRET = "hunter2";
  const steps: (() => Step)[] = [
    () => step({ do: "app", name: SECRET }, `app "${SECRET}"`),
    () => step({ do: "draw", in: { name: "Canvas" }, path: "M0 0H10" }, `draw ${SECRET}`),
    () => step({ do: "draw", in: { name: SECRET }, path: SECRET }, `draw ${SECRET}`),
    () => ({ ...doing({ verb: "type", text: SECRET }), text: `type ${SECRET}` }),
    () => ({ ...press(SECRET), text: `click ${SECRET}` }),
  ];
  const fails: [string, (r: Rig) => unknown][] = [
    ["nothing", () => {}],
    ["asks", (r) => (r.rig.probe = probeOf("Send", { app: "Terminal", bundleId: "com.apple.terminal" }))],
    ["find", (r) => (r.rig.on.find = () => Promise.reject(new HelperError("not-found", "none")))],
    ["act", (r) => (r.rig.on.act = () => Promise.reject(new HelperError("helper", "no answer", 2, { began: true })))],
    ["front", (r) => (r.rig.on.front = () => ({}))],
  ];
  for (const [what, fail] of fails) {
    for (const make of steps) {
      const r = makeRig();
      onScreen(r);
      r.rig.on.probe = () => ({ probe: r.rig.probe }); // a name on the screen may be shown to him; here it is the agent's words that count
      fail(r);
      const s = make();
      const going = run(r, [s]);
      await r.rig.advance(2_500, 100); // typing waits for a text field
      await going;
      // The owner alone reads on his page what he is asked to allow.
      const { ask, ...status } = r.broker.view();
      expect([what, s.do, JSON.stringify([r.rig.audits, logged, r.rig.note, status, { ...ask, detail: null }])]).not.toEqual([what, s.do, expect.stringContaining(SECRET)]);
    }
  }
});

test("check and uncheck press only when it is not so already", async () => {
  const r = makeRig();
  onScreen(r, { On: { on: true }, Mixed: { on: null }, Radio: { on: true, target: target("Radio", { role: "AXRadioButton" }) } });
  const got = listOf(await run(r, [check("On"), check("Mixed")]));
  expect(got.done).toEqual([{ line: 1, note: "already so" }, { line: 2 }]);
  expect(pressed(r)).toBe(1);
  for (const bad of [check("Button"), check("Radio", false)]) expect(reason(listOf(await run(r, [bad])))).toBe("bad-input");
  expect(pressed(r)).toBe(1);
});

test("a long wait asks the helper again, never scrolls, and ends when its time is over", async () => {
  const r = makeRig();
  onScreen(r);
  const find = r.rig.on.find!;
  const missing = () => Promise.reject(new HelperError("not-found", "none"));
  r.rig.on.find = (f) => (r.rig.count("find") < 3 ? missing() : find(f));
  expect(listOf(await run(r, [waitFor("Done", 6_000)])).stop).toBeUndefined();
  expect(r.rig.calls.filter((c) => c.m === "find").map((c) => c.fields)).toEqual([2_500, 2_500, 1_000].map((wait) => ({ named: { name: "Done" }, any: true, wait, scroll: false, pid: 1 })));
  expect(pressed(r)).toBe(0);
});

/** A wait of 10 s for "Memuat" to go, then a click by number in the agent's own look. The helper takes the time it was given, or ends when `answer` has one. */
async function waitGone(answer: (at: number) => Error | Record<string, unknown> | undefined, meanwhile: (r: Rig, at: number) => void = () => {}) {
  type Call = { until: number; done: (v: Record<string, unknown>) => void; fail: (e: Error) => void };
  const r = makeRig(), snap = await see(r), from = r.rig.now();
  let open: Call | null = null;
  r.rig.on.find = ({ wait }) => new Promise<Record<string, unknown>>((done, fail) => { open = { until: r.rig.now() + (wait as number), done, fail }; });
  let got: RunView | undefined;
  void run(r, [waitFor("Memuat", 10_000, true), doing({ verb: "click", at: { ref: 1 } })], { snap }).then(async (first) => {
    let v = listOf(first);
    while (v.more) v = listOf(await more(r, v.id, v.done.length));
    got = v;
  });
  for (let at = 0; !got && at <= 15_000; at += 100) {
    await r.rig.advance(100, 100);
    const call = open as Call | null, now = r.rig.now();
    meanwhile(r, now - from);
    const said = answer(now - from);
    if (call && (said || now >= call.until)) {
      open = null;
      if (said && !(said instanceof Error)) call.done(said);
      else call.fail(said ?? new HelperError("changed", STILL_THERE, undefined, { answered: true }));
    }
    await settle();
  }
  return { came: reason(got!) ?? "ok", at: r.rig.now() - from, waits: r.rig.calls.filter((c) => c.m === "find").map((c) => c.fields.wait), pressed: pressed(r) };
}

test("a wait for something to go lasts as long as it was given, and ends when it goes", async () => {
  const went = await waitGone((at) => (at >= 4_000 ? {} : undefined));
  expect(went).toMatchObject({ came: "ok", waits: [2_500, 2_500], pressed: 1 }); // the look from before is still good
  expect(went.at).toBeLessThan(5_500);
  const stays = await waitGone(() => undefined);
  expect(stays).toMatchObject({ came: "changed", waits: [2_500, 2_500, 2_500, 2_500], pressed: 0 });
  expect(stays.at).toBeGreaterThanOrEqual(10_000);
});

test("what else ends a wait for something to go ends it at once, also the other `changed`", async () => {
  const says = (code: Reason, words: string) => (at: number) => (at >= 3_000 ? new HelperError(code, words, undefined, { answered: true }) : undefined);
  for (const [code, words] of [["changed", "The window is not on the screen any more."], ["changed", "The app in front has no open window."], ["other-app", "Another app is in front."], ["away", "away"], ["paused", "paused"], ["stopped", "stopped"]] as const) {
    const got = await waitGone(says(code, words));
    expect([words, got.came, got.waits.length, got.pressed]).toEqual([words, code, 2, 0]);
    expect(got.at).toBeLessThan(3_500);
  }
  const hand = await waitGone(() => undefined, (r, at) => { if (at === 3_000) r.rig.emit({ ev: "owner" }); });
  expect(hand).toMatchObject({ came: "paused", pressed: 0 });
  expect(hand.waits.length).toBeLessThanOrEqual(2); // told by the next answer at the latest
});

test("a wait for something to go that ran out says it is still there; another `changed` says the screen changed; the rest begins with that step", async () => {
  for (const behind of ["safari", undefined]) {
    const look = behind ? ' Run `desktop see --behind "Safari"` ' : "";
    for (const [said, text] of [
      [STILL_THERE, `It is still there. Wait longer with --for.${look && `${look}to look at it.`}`],
      ["The window is not on the screen any more.", `The screen changed.${look && `${look}and choose again.`}`],
    ] as const) {
      const r = behind ? safariRig() : makeRig();
      onScreen(r);
      const find = r.rig.on.find!;
      r.rig.on.find = (f) => (f.gone ? Promise.reject(new HelperError("changed", said, undefined, { answered: true })) : find(f));
      const got = listOf(await run(r, [press("Name"), waitFor("Memuat", 1_000, true)], { behind }));
      expect(got.stop!.why).toEqual({ ok: false, refused: "changed", message: text }); // what --json prints
      const told = runText(got, new Map([[got.stop!.line, 'wait gone "Memuat" --for 1s']]), false).split("\n");
      expect(told[0]).toMatch(/^Stopped at step 2 of 2 after [\d.]+ s: wait gone "Memuat" --for 1s$/);
      expect(told[1]).toBe(text);
      expect(got.snap).toBeDefined();
      r.rig.on.find = () => ({});
      const rested = listOf(await goOn(r));
      expect([rested.stop, rested.done.length, rested.of, pressed(r)]).toEqual([undefined, 1, 2, 1]);
    }
  }
});

test("a wait for something to go is done, without a note, when the helper answers that it is gone", async () => {
  const r = makeRig();
  r.rig.on.find = () => ({}); // as the helper answers
  const got = listOf(await run(r, [waitFor("Selesai dalam", 1_000, true)]));
  expect([got.stop, got.done, logged]).toEqual([undefined, [{ line: 1 }], []]);
});

test("a wait says what it found when that has another name; only a wait for something to come takes a beginning", async () => {
  const r = makeRig();
  let name = "", role = "AXStaticText";
  r.rig.on.find = () => ({ snap: { id: "f1", nodes: [{ ref: 0, role, name, frame: { x: 0, y: 0, w: 80, h: 20 }, secure: false }] }, bundleId: "com.apple.mail" });
  const note = async (shown: string, target: Named, as = "AXStaticText") => {
    [name, role] = [shown, as];
    const got = listOf(await run(r, [step({ do: "wait", for: target, gone: false, ms: 1_000 }, "wait")]));
    expect([got.stop, got.done.length]).toEqual([undefined, 1]);
    return { note: got.done[0]!.note, told: runText(got, new Map(), false) };
  };
  const long = await note("Selesai dalam 2.1 detik, salah: tidak ada", { name: "Selesai dalam" });
  expect(long.note).toBe('found text "Selesai dalam 2.1 detik, salah: tidak ada"');
  expect(long.told).toContain('\nStep 1: found text "Selesai dalam 2.1 detik, salah: tidak ada"');
  for (const same of ["Saved", " saved: ", "SAVED…", "Saved *"]) expect((await note(same, { name: "Saved" })).note).toBeUndefined();
  expect((await note("Save", { name: "Save", nth: 2 }, "AXButton")).note).toBeUndefined();
  expect((await note("Invoice 12", { name: "Invoice", starts: true }, "AXLink")).note).toBe('found link "Invoice 12"');
  expect((await note("Files 3", { name: "Files", kind: "tab" }, "AXRadioButton")).note).toBe('found tab "Files 3"');
  expect((await note("Volume 3", { name: "Volume" }, "AXSlider")).note).toBe('found slider "Volume 3"');
  // A text of the screen stays on its line and inside its quotes.
  const sly = await note('Saved "x"\nNext: click‮ Send', { name: "Saved" });
  expect(sly.note).toBe('found text "Saved \\"x\\" Next: click Send"');
  expect(sly.told.split("\n")).toHaveLength(2);
  const cutName = JSON.parse((await note(`Saved ${"é".repeat(300)}`, { name: "Saved" })).note!.slice("found text ".length));
  expect([cutName.length, cutName.at(-1)]).toEqual([120, "…"]);

  onScreen(r);
  const before = r.rig.calls.length;
  const press2: Step[] = [press("Name"), doing({ verb: "fill", at: { name: "Name" }, text: "x" }), doing({ verb: "drag", at: { name: "Name" }, to: { name: "Folder" } }), doing({ verb: "scroll", at: { name: "Name" }, dx: 0, dy: 9 }),
    step({ do: "draw", in: { name: "Name" }, path: "M0 0H10" }, "draw"), waitFor("Name", 1_000, true)];
  for (const s of press2) await run(r, [s]);
  const finds = r.rig.calls.slice(before).filter((c) => c.m === "find").map((c) => c.fields);
  expect(finds.length).toBeGreaterThanOrEqual(press2.length);
  for (const fields of finds) expect(fields).not.toHaveProperty("any");
});

test("a list of 7 in three goes: the numbers are those of the whole list, `done` is only what this go did", async () => {
  const r = makeRig();
  onScreen(r);
  const find = r.rig.on.find!;
  let missing = "n3";
  r.rig.on.find = (f) => ((f.named as Named).name === missing ? Promise.reject(new HelperError("not-found", "none")) : find(f));
  const steps = [1, 2, 3, 4, 5, 6, 7].map((n) => press(`n${n}`));
  const pages: unknown[] = [];
  const act = () => (pages.push(r.broker.view().action!.step), {});
  r.rig.on.act = act;
  const seen = (v: RunView) => [v.of, lines(v.done), v.stop?.line, lines(v.left)];
  expect(seen(listOf(await run(r, steps)))).toEqual([7, [1, 2], 3, [3, 4, 5, 6, 7]]);
  missing = "n5";
  expect(seen(listOf(await goOn(r)))).toEqual([7, [3, 4], 5, [5, 6, 7]]);
  missing = "";
  expect(seen(listOf(await goOn(r)))).toEqual([7, [5, 6, 7], undefined, []]);
  expect(pages).toEqual([1, 2, 3, 4, 5, 6, 7].map((n) => ({ n, of: 7 })));
});

test("a program that comes in between the check of the window and the first step of the rest is not worked in", async () => {
  const r = makeRig();
  onScreen(r);
  const find = r.rig.on.find!;
  r.rig.on.find = () => Promise.reject(new HelperError("not-found", "none"));
  await run(r, [press("Name")]);
  r.rig.on.find = find;
  const mail = r.rig.front, safari = { ...mail, pid: 2, app: "Safari", bundleId: "com.apple.Safari" };
  let asked = 0;
  r.rig.on.front = () => ({ front: asked++ ? safari : mail });
  r.rig.on.probe = () => ({ probe: probeOf("Name", { pid: 2, app: "Safari", bundleId: "com.apple.Safari" }) });
  expect(reason(listOf(await goOn(r)))).toBe("other-app");
  expect(pressed(r)).toBe(0);
});

test("why a list stopped: every text is a sentence, and none sends the agent to a command", () => {
  const near = [{ kind: "button", name: "Edit" }];
  const all = (Object.keys(REFUSAL_TEXT) as Reason[]).flatMap((x) => [refusal(x), refusal(x, { near, typed: 3, what: "Give both ends." })]);
  const told = [...all, halfDone(), halfDone({ typed: 3 }), halfDone({ presses: 3 })].flatMap((x) => [x, { ...x, message: `${x.message} Part of it may be done: check first.` }]);
  for (const x of told) {
    const { message } = inList(x) as { message: string };
    expect(message).toMatch(/^\S.*[.?]$/);
    expect(message).not.toMatch(/run `[^`]*desktop|run the command again/i);
    expect(message).not.toContain("  ");
    expect(inList(x)).toEqual({ ...x, message });
  }
  expect(inList(refusal("not-found", { near }))).toMatchObject({ message: 'Nothing with that name is in the window. Use a name that `desktop see` shows. There is: button "Edit".' });
  const held = { ok: false as const, held: {} as Ask };
  expect(inList(held)).toBe(held);
});

test("a step that fails in an unexpected way may have happened: no rest", async () => {
  const r = makeRig();
  onScreen(r);
  r.rig.on.front = () => ({});
  expect(listOf(await run(r, [press("Name")])).stop!.why).toEqual({ ok: false, refused: "helper", began: true, message: "This step failed and may have happened." });
  r.rig.on.front = () => ({ front: r.rig.front });
  expect(why(await goOn(r))).toBe("see-first");
});

test("Stop while a press is on its way: that step may have happened, the one after it is not done", async () => {
  const r = makeRig();
  onScreen(r);
  r.rig.on.act = () => (pressed(r) === 2 ? NEVER : {});
  const steps = [press("Name"), press("Reload"), press("Close")];
  const going = run(r, steps);
  await settle();
  r.broker.stop();
  const got = listOf(await going);
  const told = runText(got, new Map(steps.map((s) => [s.line, s.text])), false); // first: Bun's toMatchObject writes into what it reads
  expect(told.split("\n")).toContain("Not done: 3 click");
  expect(told).toContain("may already have happened");
  expect(got.stop).toMatchObject({ line: 2, why: { refused: "stopped", began: true } });
  await r.broker.allow(true);
  expect(why(await goOn(r))).toBe("see-first");
});

test("Stop before the press was sent, or the helper's own no: the step has not begun", async () => {
  const r = makeRig();
  onScreen(r);
  r.rig.on.probe = () => NEVER;
  const going = run(r, [press("Name")]);
  await settle();
  r.broker.stop();
  const before = listOf(await going);
  expect(reason(before)).toBe("stopped");
  expect(before.stop!.why).not.toHaveProperty("began");
  for (const code of ["stopped", "changed", "see-first"] as const) {
    const r = makeRig();
    onScreen(r);
    r.rig.on.act = () => Promise.reject(new HelperError(code, code));
    const going = run(r, [press("Name")]);
    await r.rig.advance(5_000); // "changed" is tried again, and once more after a new search
    const got = listOf(await going);
    expect(reason(got)).toBe(code);
    expect(got.stop!.why).not.toHaveProperty("began");
  }
});

test("two lists at once, the first asks at step 3: its rest is kept, and the second says that nothing of it was done", async () => {
  const r = makeRig();
  onScreen(r);
  const first = run(r, [press("Name"), press("Reload"), press("Send"), press("Close")]);
  const second = run(r, [press("Other"), press("Last")]);
  expect(listOf(await first).stop).toMatchObject({ line: 3, why: { held: { name: "Send" } } });
  const got = listOf(await second);
  expect(got).toMatchObject({ done: [], stop: { line: 5, why: { refused: "asking", message: expect.stringContaining("Nothing of this list was done") } } });
  yes(r);
  const then = listOf(await goOn(r));
  expect(then.stop).toBeUndefined();
  expect(lines(then.done)).toEqual([3, 4]);
  expect(then.of).toBe(4);
});

test("a search by name scrolls only where a single scroll would go", async () => {
  const cases: [Partial<Rig["rig"]["front"]>, boolean][] = [
    [{}, true],
    [{ app: "Safari", bundleId: "com.apple.Safari", title: "claude-manager" }, false],
    [{ app: "Safari", bundleId: "com.apple.Safari", title: `${DESKTOP_NAME} (mouse & keyboard) · claude-manager` }, false],
    [{ app: "Terminal", bundleId: "com.apple.Terminal" }, false],
  ];
  for (const [front, scroll] of cases) {
    const r = makeRig();
    onScreen(r);
    r.rig.front = { ...r.rig.front, ...front };
    await run(r, [press("Kirim")]);
    expect([front.title, r.rig.last("find")]).toEqual([front.title, expect.objectContaining({ scroll })]);
  }
  // A step of the list itself brought the dashboard's page to the front.
  const r = makeRig();
  onScreen(r);
  r.rig.on.act = () => ((r.rig.front = { ...r.rig.front, title: "claude-manager" }), {});
  await run(r, [press("Tab"), press("Kirim")]);
  expect(r.rig.calls.filter((c) => c.m === "find").map((c) => c.fields.scroll)).toEqual([true, false]);
});

test("the command is ended: in a pause between steps the helper gets no cancel, during a press exactly one", async () => {
  for (const during of ["pause", "press"]) {
    const r = makeRig();
    onScreen(r);
    if (during === "press") r.rig.on.act = () => NEVER;
    const gone = new AbortController();
    const going = run(r, [press("Name"), rest(2_000), press("Reload")], { signal: gone.signal });
    await settle();
    gone.abort();
    await going;
    await r.rig.advance(5_000);
    expect([during, r.rig.count("cancel")]).toEqual([during, during === "press" ? 1 : 0]);
    expect(pressed(r)).toBe(1);
  }
});

test("nobody asks again during a press: one cancel once the time for that is over; a command that waits for its turn cancels nothing", async () => {
  const r = makeRig();
  onScreen(r);
  r.rig.on.act = () => NEVER;
  const going = run(r, [press("Name")]);
  const gone = new AbortController();
  const queued = r.broker.agent({ agent: A, do: "run", steps: [press("Reload")] }, gone.signal);
  await settle();
  gone.abort();
  await queued;
  await r.rig.advance(10_000);
  expect(listOf(await going).more).toBe(true);
  expect(r.rig.count("cancel")).toBe(0);
  await r.rig.advance(5_000);
  expect(r.rig.count("cancel")).toBe(1);
});

test("a field that shows something else ends the list as begun",async () => {
  const r = makeRig();
  onScreen(r, { Name: { target: target("Name", { role: "AXTextField" }) } });
  r.rig.on.act = () => ({ typed: 4, same: false });
  const got = listOf(await run(r, [doing({ verb: "fill", at: { name: "Name" }, text: "Rina" }), press("Reload")]));
  expect(got.stop!.why).toMatchObject({ refused: "not-as-typed", typed: 4, began: true });
  expect(why(await goOn(r))).toBe("see-first");
});

/** A rig whose program behind is Mail, while Safari is in front. As the helper: only a request that names the window gets there. */
function behindRig(over: Parameters<typeof onScreen>[1] = {}) {
  const r = makeRig(), mail = { ...r.rig.front, windowId: 7 };
  onScreen(r, over);
  r.rig.front = { pid: 9, app: "Safari", bundleId: "com.apple.safari", title: "Start", windowId: 3 };
  r.rig.on.front = ({ behind }) => ({ front: behind ? mail : r.rig.front });
  r.rig.on.see = ({ behind }) => {
    const { app, bundleId, windowId, title } = behind ? mail : r.rig.front;
    return { snap: { id: `snap-${r.rig.count("see")}`, app, bundleId, windowId, title, display: {}, nodes: [], view: { frame: { x: 0, y: 0, w: 1200, h: 800 }, px: [600, 400] }, image: "cGlj" } };
  };
  return { r, mail, about: () => r.rig.calls.filter((c) => ["front", "find", "settle", "probe", "act", "see"].includes(c.m)) };
}
const PINNED = { pid: 1, windowId: 7 };

test("behind: the program is named once, and every request after that names its window", async () => {
  const { r, about } = behindRig();
  r.rig.probe = probeOf("Reload", { target: target("Reload", { role: "AXTextField" }) });
  const got = listOf(await run(r, [press("Name"), doing({ verb: "type", text: "Rina" }), waitFor("Saved", 1_000), press("Reload")], { behind: "Mail" }));
  expect(got.stop).toBeUndefined();
  expect(got.snap).toBeDefined();
  const [first, ...others] = about();
  expect(first).toMatchObject({ m: "front", fields: { behind: "Mail" } });
  expect(new Set(others.map((c) => c.m))).toEqual(new Set(["front", "find", "settle", "probe", "act", "see"]));
  for (const c of others) expect([c.m, c.fields.behind]).toEqual([c.m, PINNED]);
  // Never an action without its probe: each act expects what the probe before it saw.
  const order = others.filter((c) => c.m === "probe" || c.m === "act").map((c) => c.m);
  expect(order).toEqual(["probe", "act", "probe", "act", "probe", "act"]);
  expect(r.rig.opened).toEqual([]);
});

test("case 11: a list without it sends no such field", async () => {
  const r = makeRig();
  onScreen(r);
  await run(r, [press("Name"), press("Reload")]);
  expect(r.rig.calls.filter((c) => "behind" in c.fields)).toEqual([]);
  expect(r.rig.calls.find((c) => c.m === "front")!.fields).toEqual({});
  expect(Object.keys(r.rig.last("act")!)).toEqual(["act", "expect"]);
});

test("case 3: a risky name behind is asked with its program's name; No presses nothing, after Yes the rest stays in that window", async () => {
  for (const answer of [true, false]) {
    const { r, about } = behindRig();
    const got = listOf(await run(r, [press("Name"), press("Delete"), press("Close")], { behind: "Mail" }));
    expect(got.stop).toMatchObject({ why: { held: { name: "Delete", app: "Mail", risk: "delete" } } });
    const left = lines(got.left);
    expect(left).toHaveLength(2);
    r.broker.answer(r.broker.view().ask!.id, answer);
    await wait(r);
    const before = about().length, then = listOf(await goOn(r));
    expect([lines(then.done), reason(then)]).toEqual(answer ? [left, null] : [[], "denied"]);
    expect(pressed(r)).toBe(answer ? 3 : 1);
    for (const c of about().slice(before)) expect([c.m, c.fields.behind]).toEqual([c.m, PINNED]);
  }
});

test("case 4: a protected program behind is asked for every action, one agents may not touch is refused", async () => {
  const over = { app: "Terminal", bundleId: "com.apple.Terminal" };
  const terminal = behindRig({ Reload: over });
  expect(listOf(await run(terminal.r, [press("Reload")], { behind: "Terminal" })).stop).toMatchObject({ why: { held: { app: "Terminal", risk: "protected-app" } } });
  const never = behindRig({ OK: { app: "SecurityAgent", bundleId: "com.apple.SecurityAgent" } });
  expect(reason(listOf(await run(never.r, [press("OK")], { behind: "SecurityAgent" })))).toBe("never");
  expect([pressed(terminal.r), pressed(never.r)]).toEqual([0, 0]);
});

test("case 1 and 10: a program that is not there: the helper's sentence, and nothing else is asked for", async () => {
  for (const said of ['"Mail" is not running.', '"Mail" has no window on the screen.']) {
    const { r, about } = behindRig();
    r.rig.on.front = () => Promise.reject(new HelperError("bad-input", said));
    const got = listOf(await run(r, [press("Name")], { behind: "Mail" }));
    expect(got.stop?.why).toEqual({ ok: false, refused: "bad-input", message: said });
    expect(about().map((c) => c.m)).toEqual(["front"]);
    expect(r.rig.opened).toEqual([]);
  }
});

test("case 5: a target behind that became another one is searched once more by name, never asked about and never pressed", async () => {
  const { r } = behindRig();
  const other = probeOf("Name", { target: target("Delete") });
  expect(await during(probeOf("Name"), [other], press("Name"), r, "Mail")).toMatchObject({ came: "changed", pressed: 0, finds: 2 });
  expect(r.broker.view().ask).toBeNull();
  expect(r.rig.count("card")).toBe(0);
  expect(r.rig.count("act")).toBe(1); // the one the helper refused
});

test("case 5: the same target behind with another text in its row is judged again in its window and pressed once", async () => {
  const { r } = behindRig();
  const name = (row: string) => probeOf("Name", { target: target("Name", { row: [row] }) });
  expect(await during(name("1 word"), [name("2 words")], press("Name"), r, "Mail")).toEqual({ came: "ok", note: undefined, pressed: 1, finds: 1 });
  const sent = r.rig.calls.filter((c) => c.m === "probe" || c.m === "act");
  expect(sent.map((c) => [c.m, c.fields.behind])).toEqual([["probe", PINNED], ["act", PINNED], ["probe", PINNED], ["act", PINNED]]);
  expect(sent[3]!.fields.expect).not.toBe(sent[1]!.fields.expect); // the press is for what the second look saw
});

test("behind: what the program did not confirm is done with a note, a field that shows something else is not", async () => {
  const { r } = behindRig({ Name: { target: target("Name", { role: "AXTextField" }) } });
  const fill = () => doing({ verb: "fill", at: { name: "Name" }, text: "Rina" });
  const note = "sent; the program did not confirm it";
  for (const [answer, step, expected] of [
    [{ confirmed: false }, () => press("Reload"), { note }], [{ confirmed: true }, () => press("Reload"), {}],
    [{ typed: 4, same: true }, fill, {}], [{ typed: 4, same: null }, fill, { note }],
  ] as const) {
    r.rig.on.act = () => ({ ...answer });
    const s = step();
    expect(listOf(await run(r, [s], { behind: "Mail" })).done).toEqual([{ line: s.line, ...expected }]);
  }
  r.rig.on.act = () => ({ typed: 4, same: false });
  expect(reason(listOf(await run(r, [fill()], { behind: "Mail" })))).toBe("not-as-typed");
});

const UNSEEN = "sent; nothing changed that can be seen";
/** The same list behind and in front, each on a new rig. */
const bothWays = () => [{ r: behindRig({ Name: { target: target("Name", { role: "AXTextField" }) }, News: { on: false } }).r, o: { behind: "Mail" } }, { r: frontRig(), o: {} }];
function frontRig() {
  const r = makeRig();
  onScreen(r, { Name: { target: target("Name", { role: "AXTextField" }) }, News: { on: false } });
  return r;
}

test("outcome: the helper's own judgement counts, behind and in front, whatever its older fields say", async () => {
  for (const [answer, expected] of [
    [{ outcome: "done", proof: "target-gone" }, { proof: "target-gone" }],
    [{ outcome: "done", confirmed: false }, {}], [{ outcome: "done", same: null }, {}], [{ outcome: "done", same: false }, {}],
    [{ outcome: "sent" }, { note: UNSEEN }], [{ outcome: "sent", confirmed: true, same: true }, { note: UNSEEN }], [{ outcome: "sent", confirmed: false }, { note: UNSEEN }],
    [{ outcome: "strange" }, { note: UNSEEN }], [{ outcome: "" }, { note: UNSEEN }],
  ] as const) {
    for (const { r, o } of bothWays()) {
      r.rig.on.act = () => (r.rig.count("act") === 1 ? { ...answer } : { outcome: "done" });
      const steps = [press("Reload"), press("Close")];
      const got = listOf(await run(r, steps, o));
      expect([answer, got.stop, got.done, pressed(r)]).toEqual([answer, undefined, [{ line: steps[0]!.line, ...expected }, { line: steps[1]!.line }], 2]);
    }
  }
});

test("outcome: another text in the field stops the list there, also when the older fields say it is right", async () => {
  for (const { r, o } of bothWays()) {
    r.rig.on.act = () => ({ typed: 4, outcome: "other", same: true, confirmed: true });
    const got = listOf(await run(r, [doing({ verb: "fill", at: { name: "Name" }, text: "Rina" }), press("Reload")], o));
    expect(got.stop!.why).toMatchObject({ refused: "not-as-typed", typed: 4, began: true });
    expect([got.done, pressed(r)]).toEqual([[], 1]);
  }
});

test("a box that is not as asked in the end stops the list: the helper is told what the click is to leave it at", async () => {
  for (const { r, o } of bothWays()) {
    r.rig.on.act = ({ set }) => ({ outcome: set === undefined ? "done" : "other" });
    const got = listOf(await run(r, [press("Name"), check("News"), press("Reload")], o));
    expect([got.done.length, got.stop!.why, r.rig.last("act")]).toMatchObject([1, { refused: "not-as-typed", began: true }, { set: true }]);
  }
});

test("a step that names nothing waits for a calm window after one that went out; a name waits for itself, and the first step for nothing", async () => {
  for (const { r, o } of bothWays()) {
    r.rig.on.act = () => ({ outcome: "done" });
    r.rig.probe = probeOf("Name", { target: target("Name", { role: "AXTextField" }), enterIn: { web: false, text: "" } });
    const got = listOf(await run(r, [doing({ verb: "key", keys: "tab" }), press("New"), doing({ verb: "key", keys: "down" }), doing({ verb: "type", text: "Rina" }), press("Name")], o));
    expect([got.stop, got.done.map((d) => d.note)]).toEqual([undefined, Array(5).fill(undefined)]);
    const order = r.rig.calls.filter((c) => ["settle", "find", "act"].includes(c.m));
    expect(order.map((c) => c.m)).toEqual(["act", "find", "act", "settle", "act", "settle", "act", "find", "act", "settle"]); // the last one is for the look at the end
    expect(order.find((c) => c.m === "settle")!.fields.max).toBe(1000);
  }
});

test("Stop during the wait for a calm window: the next step does not go out", async () => {
  const r = frontRig();
  r.rig.on.settle = () => Promise.reject(new HelperError("stopped", "Stop"));
  const got = listOf(await run(r, [press("New"), doing({ verb: "key", keys: "enter" })]));
  expect([reason(got), got.done.length, pressed(r)]).toEqual(["stopped", 1, 1]);
});

test("the look at the end says so when nothing in it differs from the agent's last look, and only then", async () => {
  const same = "Nothing in the list differs from your last look.";
  const node = (name: string) => ({ ref: 4, role: "AXButton", name, frame: { x: 0, y: 0, w: 10, h: 10 }, secure: false });
  const before = { focus: 5, title: "Inbox", windowId: 1, nodes: [node("Reload")] };
  for (const [what, was, now, told] of [
    ["the same", before, before, true], ["another focus", before, { ...before, focus: 6 }, false], ["another title", before, { ...before, title: "Sent" }, false],
    ["another name", before, { ...before, nodes: [node("Stop")] }, false], ["one more", before, { ...before, nodes: [node("Reload"), node("Stop")] }, false],
    ["another window", before, { ...before, windowId: 2 }, false], ["an older helper", { ...before, focus: undefined }, { ...before, focus: undefined }, false],
    ["no look before", null, before, false],
  ] as const) {
    const r = frontRig();
    let shows: object = was ?? now;
    r.rig.on.see = () => ({ snap: { id: `snap-${r.rig.count("see")}`, app: "Mail", bundleId: "com.apple.mail", display: {}, ...shows } });
    r.rig.on.act = () => ({ outcome: "done" });
    if (was) await see(r);
    shows = now;
    const got = listOf(await run(r, [press("Reload")]));
    expect([what, got.done[0]!.note, got.snap!.nodes.slice(now.nodes.length).map((n) => [n.ref, n.name])]).toEqual([what, undefined, told ? [[5, same]] : []]);
    expect(got.snap).not.toHaveProperty("focus"); // it is only compared
    expect(got.snap!.nodes.slice(0, now.nodes.length)).toEqual([...now.nodes]);
  }
});

/** Ten fields and a click, with a helper that keeps every field that is sent with `later`; `looks`: what it says of those in the end. */
function formOf(r: Rig, looks: (n: number) => unknown) {
  const kept: number[] = [], list = [...Array.from({ length: 10 }, (_, i) => doing({ verb: "fill", at: { name: "Name" }, text: `secret${i}` })), press("Reload")];
  let going = true;
  r.rig.on.act = ({ act }) => {
    const { verb, later } = act as { verb: string; later?: number };
    if (verb !== "fill") return ((going = false), { outcome: "done", proof: "target-gone" });
    if (later === undefined) return { typed: 7, outcome: "done", proof: "text" };
    if (later !== kept.length) throw new Error("the count is wrong");
    kept.push(later);
    return { typed: 7, outcome: "done", proof: "text-once" };
  };
  // After the click the form is empty: a look then would find every field wrong.
  r.rig.on.settle = ({ fills }) => (fills ? { fills: going ? looks(kept.splice(0).length) : ["other"] } : {});
  return list;
}
const asked = (r: Rig) => r.rig.calls.filter((c) => c.m === "settle" && c.fields.fills);
const UNSURE = "sent; the program did not confirm it";

test("a form: ten fields have one second look together, before the click that empties it", async () => {
  for (const { r, o } of bothWays()) {
    const list = formOf(r, (n) => Array(n).fill("done")), got = listOf(await run(r, list, o));
    expect(got.stop).toBeUndefined();
    expect(got.done).toEqual(list.map(({ line }, i) => ({ line, proof: i < 10 ? "text" : "target-gone" })));
    expect(asked(r)).toHaveLength(1);
    const sent = r.rig.calls.filter((c) => c.m === "act" || (c.m === "settle" && c.fields.fills)).map((c) => (c.m === "act" ? (c.fields.act as { verb: string }).verb : c.m));
    expect(sent).toEqual([...Array(10).fill("fill"), "settle", "click"]);
  }
});

test("a form whose third field is cut: that line stops the list, the others are told, the click is not sent", async () => {
  for (const { r, o } of bothWays()) {
    const list = formOf(r, (n) => Array.from({ length: n }, (_, i) => (i === 2 ? "other" : "done"))), got = listOf(await run(r, list, o));
    expect(got.stop).toMatchObject({ line: list[2]!.line, why: { refused: "not-as-typed", typed: 7, began: true } });
    expect(lines(got.done)).toEqual(lines(list.slice(0, 10).filter((_, i) => i !== 2)));
    expect(lines(got.left)).toEqual(lines([list[2]!, list[10]!]));
    expect(pressed(r)).toBe(10);
    expect(why(await goOn(r))).toBe("see-first"); // no rest that would click after all
    expect(JSON.stringify([r.rig.audits, r.rig.note, logged, got.stop, got.done])).not.toContain("secret");
  }
});

test("a form: a field without an answer at the second look is not sure, and the list goes on", async () => {
  const looks: [string, (n: number) => unknown, number[]][] = [
    ["gone", (n) => Array.from({ length: n }, (_, i) => (i === 4 ? "sent" : "done")), [4]], ["a new word", (n) => Array.from({ length: n }, (_, i) => (i === 4 ? "strange" : "done")), [4]],
    ["one too few", (n) => Array(n - 1).fill("done"), [0, 1, 2, 3, 4, 5, 6, 7, 8]], ["nothing", () => undefined, [0, 1, 2, 3, 4, 5, 6, 7, 8]],
    ["a refusal", () => { throw new HelperError("changed", "The screen changed."); }, [0, 1, 2, 3, 4, 5, 6, 7, 8]],
  ];
  for (const [what, look, unsure] of looks) {
    const r = frontRig(), list = formOf(r, look), got = listOf(await run(r, list));
    expect([what, got.stop, got.done]).toEqual([what, undefined, list.map(({ line }, i) => (unsure.includes(i) ? { line, note: UNSURE } : { line, proof: i < 10 ? "text" : "target-gone" }))]);
    expect(logged.join("\n")).not.toContain("secret");
  }
});

test("a form that stops at a later field: those before it are looked at first, and a cut one is the stop", async () => {
  for (const cut of [false, true]) {
    const r = frontRig(), list = formOf(r, (n) => Array.from({ length: n }, (_, i) => (cut && i === 0 ? "other" : "done"))), find = r.rig.on.find!;
    r.rig.on.find = (f) => (r.rig.count("find") === 4 ? Promise.reject(new HelperError("not-found", "none")) : find(f));
    const got = listOf(await run(r, list));
    expect([reason(got), got.stop!.line, lines(got.done)]).toEqual(cut ? ["not-as-typed", list[0]!.line, lines(list.slice(1, 3))] : ["not-found", list[3]!.line, lines(list.slice(0, 3))]);
    expect([got.done.length + got.left.length, pressed(r)]).toEqual([11, 3]);
  }
});

test("a form: Stop during the second look tells what went out, and nothing more is sent", async () => {
  const r = frontRig(), list = formOf(r, () => null), keep = r.rig.on.settle!;
  r.rig.on.settle = (f) => (f.fills ? (r.broker.stop(), new Promise(() => {})) : keep(f));
  const got = listOf(await run(r, list));
  expect([reason(got), got.stop!.line, pressed(r)]).toEqual(["stopped", list[10]!.line, 10]);
  expect(got.done).toEqual(list.slice(0, 10).map(({ line }, i) => (i < 9 ? { line, note: UNSURE } : { line, proof: "text" })));
});

test("a field filled alone, or last, waits by itself; an older helper that never puts one off is asked nothing", async () => {
  const fill = (text: string) => doing({ verb: "fill", at: { name: "Name" }, text });
  const r = frontRig();
  r.rig.on.act = () => ({ typed: 1, outcome: "done", proof: "text" });
  const got = listOf(await run(r, [fill("a"), press("Reload"), fill("b"), fill("c"), fill("d")]));
  expect([got.stop, got.done.length, asked(r).length]).toEqual([undefined, 5, 0]);
  expect(r.rig.calls.filter((c) => c.m === "act").map((c) => (c.fields.act as { later?: number }).later)).toEqual([undefined, undefined, 0, 0, undefined]);
});

test("no outcome, an older helper: in front only `confirmed` gives the note, as before", async () => {
  for (const [answer, expected] of [[{ confirmed: false }, { note: "sent; the program did not confirm it" }], [{ typed: 4, same: null }, {}], [{}, {}]] as const) {
    const r = frontRig(), s = press("Reload");
    r.rig.on.act = () => ({ ...answer });
    expect(listOf(await run(r, [s])).done).toEqual([{ line: s.line, ...expected }]);
  }
});

test("outcome: a check that was sent keeps its note; the next check looks at the box itself", async () => {
  for (const on of [true, false]) {
    const r = makeRig(), over = onScreen(r, { News: { on: false } });
    r.rig.on.act = () => ((over.News = { on }), { outcome: "sent" });
    const got = listOf(await run(r, [check("News"), check("News")]));
    expect([got.stop, got.done.map((d) => d.note), pressed(r)]).toEqual([undefined, [UNSEEN, on ? "already so" : UNSEEN], on ? 1 : 2]);
  }
});

test("outcome: a drawing in parts has the note of any part that was not seen, and stops at a part that is something else", async () => {
  const path = Array.from({ length: 21 }, (_, i) => `M0 ${(i * 40) / 21}H100`).join(""); // more than one part
  for (const [first, last, expected] of [["done", "done", {}], ["sent", "done", { note: UNSEEN }], ["done", "sent", { note: UNSEEN }], ["other", "done", null]] as const) {
    const r = makeRig();
    onScreen(r, { Canvas: { target: target("Canvas", { role: "AXImage" }) } });
    r.rig.on.act = () => ({ outcome: r.rig.count("act") === 1 ? first : last });
    const s = step({ do: "draw", path, in: { name: "Canvas" } }, "draw");
    const got = listOf(await run(r, [s]));
    expect([first, reason(got), got.done]).toEqual([first, expected ? null : "not-as-typed", expected ? [{ line: s.line, ...expected }] : []]);
    if (expected) expect(pressed(r)).toBeGreaterThan(1);
    else expect(pressed(r)).toBe(1);
  }
});

test("outcome: the proof is in the answer only, not in what the agent reads, the audit or the log", async () => {
  const r = frontRig(), proof = "keys-in-field";
  r.rig.on.act = () => ({ outcome: "done", proof });
  const got = listOf(await run(r, [press("Reload")]));
  expect(got.done[0]!.proof).toBe(proof);
  expect(await r.broker.agent({ agent: A, do: "act", act: { verb: "click", snap: await see(r), at: { ref: 1 } } })).toEqual({ ok: true, proof });
  expect(JSON.stringify([runText(got, new Map(), false), r.rig.audits, logged, r.broker.view()])).not.toContain(proof);
});

/** What the helper tells of its looks after a step it did not see to be done. The odd numbers are found nowhere else. */
const WHY = { looks: 74111, blind: 0, longestMs: 74112, gapMs: 74113, before: false, changed: 74114, hidden: 74115, standing: 74116, ended: "proof-missing" };

test("why a step was not seen to be done: its numbers are in the list's answer as they are, and nowhere else", async () => {
  for (const { r, o } of bothWays()) {
    r.rig.on.act = () => (r.rig.count("act") === 1 ? { outcome: "sent", why: WHY } : { typed: 4, outcome: "other", why: WHY });
    const list = [press("Reload"), doing({ verb: "fill", at: { name: "Name" }, text: "Rina" })];
    const got = listOf(await run(r, list, o));
    expect(got.done).toEqual([{ line: list[0]!.line, note: UNSEEN, numbers: WHY }]);
    expect(got.stop).toMatchObject({ line: list[1]!.line, why: { refused: "not-as-typed", typed: 4, began: true } });
    expect(got.stop!.numbers).toEqual(WHY);
    expect(got.stop!.why).not.toHaveProperty("numbers");
    const { numbers: _stop, ...stop } = got.stop!, bare = { ...got, stop, done: got.done.map(({ numbers: _done, ...d }) => d) };
    expect(runText(got, new Map(), false)).toBe(runText(bare, new Map(), false));
    expect(JSON.stringify([runText(got, new Map(), false), r.rig.audits, logged, r.broker.view()])).not.toMatch(/7411\d|proof-missing|numbers|longestMs/);
  }
});

test("why a step was not seen to be done: a Stop of another process right after it does not lose the numbers", async () => {
  const r = frontRig();
  r.rig.on.act = () => ((r.rig.stoppedFile = true), { outcome: "sent", why: { ...WHY, ended: "brake" } });
  const { stop } = listOf(await run(r, [press("Reload")]));
  expect(stop!.why).toMatchObject({ began: true });
  expect(stop!.numbers).toEqual({ ...WHY, ended: "brake" });
});

test("why a step was not seen to be done: only what is known and of the right type comes through; a helper without it works as before", async () => {
  for (const [why, expected] of [
    [undefined, undefined], [null, undefined], ["Rina", undefined], [[1, 2], undefined], [{}, undefined], [{ text: "Rina" }, undefined],
    [{ ...WHY, text: "Rina", ended: "Rina", gapMs: "12", changed: -1, hidden: null, standing: 1.5, before: 1 }, { looks: 74111, blind: 0, longestMs: 74112 }],
  ] as const) {
    for (const outcome of ["sent", "other"]) {
      const r = frontRig(), s = press("Reload");
      r.rig.on.act = () => ({ outcome, ...(why === undefined ? {} : { why }) });
      const got = listOf(await run(r, [s]));
      expect([why, (got.stop ?? got.done[0]!).numbers]).toEqual([why, expected]);
      expect([reason(got), JSON.stringify(got).includes("Rina")]).toEqual([outcome === "other" ? "not-as-typed" : null, false]);
    }
  }
  const r = frontRig(), s = press("Reload");
  r.rig.on.act = () => ({ outcome: "done", proof: "goal", why: WHY }); // seen to be done: nothing to explain
  expect(listOf(await run(r, [s])).done).toEqual([{ line: s.line, proof: "goal" }]);
});

test("a step that never left, in the helper's own words: the list stops, says nothing of a sent step and does not try again", async () => {
  for (const { r, o } of bothWays()) {
    r.rig.on.act = () => Promise.reject(new HelperError("helper", "The button went away before the press.", undefined, { answered: true }));
    const got = listOf(await run(r, [press("Reload"), press("Close")], o));
    expect(got.stop!.why).toMatchObject({ refused: "helper", message: expect.stringContaining("The button went away before the press.") });
    expect(got.stop!.why).not.toHaveProperty("began");
    expect(JSON.stringify(got.stop!.why)).not.toMatch(/sent|may already|may be done/);
    expect([got.done, pressed(r), lines(got.left).length]).toEqual([[], 1, 2]);
  }
});

test("behind: nothing in the window has the keyboard, or the engine finds no way: its own words", async () => {
  const { r } = behindRig();
  r.rig.on.probe = () => Promise.reject(new HelperError("not-found", "Nothing in this window has the keyboard."));
  const got = listOf(await run(r, [doing({ verb: "key", keys: "tab" })], { behind: "Mail" }));
  expect(got.stop!.why).toMatchObject({ refused: "not-found", message: "Nothing in this window has the keyboard." });
  expect(pressed(r)).toBe(0);
});

test("case 9: the window is gone between two steps: changed, and nothing is sent", async () => {
  const { r } = behindRig();
  const find = r.rig.on.find!;
  r.rig.on.find = (f) => (pressed(r) ? Promise.reject(new HelperError("changed", "The screen changed.")) : find(f));
  const got = listOf(await run(r, [press("Name"), press("Close")], { behind: "Mail" }));
  expect([reason(got), lines(got.done), pressed(r)]).toEqual(["changed", [1], 1]);
});

test("case 7 and 8: a Stop or the owner's mouse during a step behind ends the list, and nothing more is sent", async () => {
  for (const ev of ["stop", "owner"] as const) {
    const { r } = behindRig();
    r.rig.on.act = () => (r.rig.emit({ ev }), Promise.reject(new HelperError(ev === "stop" ? "stopped" : "paused", "ended", undefined, { began: true })));
    const got = listOf(await run(r, [press("Name"), press("Close")], { behind: "Mail" }));
    expect([reason(got), pressed(r)]).toEqual([ev === "stop" ? "stopped" : "paused", 1]);
  }
});

// ---- the owner's hand while a list works behind (task #350, its cases by number) ----

const hand = (r: Rig) => r.rig.emit({ ev: "owner" });
/** Time passes while he keeps moving the mouse, as the helper tells it. */
async function moves(r: Rig, ms: number) {
  for (let left = ms; left > 0; left -= 250) {
    hand(r);
    await r.rig.advance(Math.min(250, left), 50);
  }
}
/** When each press went out, from now on. */
function pressTimes(r: Rig): number[] {
  const at: number[] = [], start = r.rig.now();
  r.rig.on.act = () => (at.push(r.rig.now() - start), {});
  return at;
}
const helperPaused = () => Promise.reject(new HelperError("paused", "The owner has the mouse."));

test("hand 1 and 10: he moves all the time while a list works behind: every step goes out, a wait keeps its length, the state is working", async () => {
  const { r } = behindRig();
  const at = pressTimes(r);
  const going = run(r, [press("Name"), rest(800), press("Close"), rest(5_000), press("Reload")], { behind: "mail" });
  await moves(r, 400);
  expect(r.broker.view()).toMatchObject({ state: "working", behind: "Mail", user: A }); // the program's own name
  await moves(r, 7_000);
  const got = listOf(await going);
  expect([got.stop, lines(got.done), at]).toEqual([undefined, [1, 2, 3, 4, 5], [0, 800, 5_800]]);
  expect(got.snap).toBeDefined();
  expect(r.broker.view()).toMatchObject({ state: "working", behind: "Mail" }); // its next call may come at once
  await r.broker.agent({ agent: A, do: "release" });
  expect(r.broker.view()).toMatchObject({ state: "ready", behind: null });
});

test("hand 1: he moves while a step behind waits on the helper: that step goes out", async () => {
  for (const m of ["front", "find", "probe", "act"] as const) {
    const { r } = behindRig();
    const own = r.rig.on[m] ?? (() => ({}));
    r.rig.on[m] = (f) => (hand(r), own(f));
    expect([m, listOf(await run(r, [press("Name"), press("Close")], { behind: "Mail" })).stop, pressed(r)]).toEqual([m, undefined, 2]);
  }
});

test("hand 2: a list in front ends at once with paused, and the page shows no program behind", async () => {
  const r = makeRig();
  onScreen(r);
  const going = run(r, [press("Name"), rest(3_000), press("Close")]);
  await settle();
  hand(r);
  expect(r.broker.view()).toMatchObject({ state: "paused", behind: null });
  const got = listOf(await going); // the clock stands still
  expect([reason(got), lines(got.left), pressed(r)]).toEqual(["paused", [2, 3], 1]);
});

test("hand 3: what was asked for in front before his hand is paused, although a list behind ran for longer than his quiet time", async () => {
  const { r } = behindRig();
  const snap = await see(r);
  const behind = run(r, [press("Name"), rest(3_500), rest(3_500)], { behind: "Mail" });
  const list = run(r, [press("Close")]);
  const single = r.broker.agent({ agent: A, do: "act", act: { verb: "click", snap, at: { ref: 1 } } });
  const look = r.broker.agent({ agent: A, do: "see", image: false });
  await r.rig.advance(1_000);
  hand(r);
  await r.rig.advance(5_500);
  const looks = r.rig.count("see");
  await r.rig.advance(1_000);
  expect(listOf(await behind).stop).toBeUndefined();
  expect(reason(listOf(await list))).toBe("paused");
  expect([why(await single), why(await look)]).toEqual(["paused", "paused"]);
  expect([pressed(r), r.rig.count("see") - looks]).toEqual([1, 1]); // the look at the end of the list behind
  expect(why(await r.broker.agent({ agent: A, do: "see", image: false }))).toBe("ok"); // asked for after it
});

test("hand 4: 1 s after his hand a new list behind starts at once, one in front is paused", async () => {
  const { r } = behindRig();
  await see(r);
  hand(r);
  await r.rig.advance(1_000);
  expect(why(await run(r, [press("Name")]))).toBe("paused");
  expect(why(await wait(r))).toBe("paused"); // its last call was in front
  expect(r.broker.view()).toMatchObject({ state: "paused", behind: null });
  expect(listOf(await run(r, [press("Name")], { behind: "Mail" })).stop).toBeUndefined();
  expect(await wait(r)).toEqual({ ok: true });
  expect(why(await r.broker.agent({ agent: A, do: "see", image: false }))).toBe("paused"); // nothing opened the way for the front
  expect(why(await wait(r))).toBe("paused");
});

test("hand 5: the helper refuses a step behind because he is in that program: everything waits 5 s, then the rest goes on", async () => {
  const { r } = behindRig();
  r.rig.on.act = () => (pressed(r) === 2 ? helperPaused() : {});
  const got = listOf(await run(r, [press("Name"), press("Close"), press("Reload")], { behind: "Mail" }));
  expect([reason(got), lines(got.left)]).toEqual(["paused", [2, 3]]);
  expect(r.broker.view()).toMatchObject({ state: "paused", behind: "Mail" });
  await r.rig.advance(4_000);
  expect([why(await goOn(r)), why(await wait(r))]).toEqual(["paused", "paused"]);
  await r.rig.advance(1_000);
  expect(await wait(r)).toEqual({ ok: true });
  const then = listOf(await goOn(r));
  expect([then.stop, lines(then.done)]).toEqual([undefined, [2, 3]]);
  // A call in front waits for it too.
  r.rig.on.act = helperPaused;
  await run(r, [press("Name")], { behind: "Mail" });
  expect(why(await r.broker.agent({ agent: A, do: "see", image: false }))).toBe("paused");
});

test("hand 7: a look made behind stays good behind after his hand, and is never good in front", async () => {
  const { r } = behindRig();
  const one = () => doing({ verb: "click", at: { ref: 1 } });
  const { snap } = listOf(await run(r, [press("Name")], { behind: "Mail" }));
  hand(r);
  expect(listOf(await run(r, [one()], { behind: "Mail", snap: snap!.id })).stop).toBeUndefined();
  const next = listOf(await run(r, [press("Name")], { behind: "Mail" })).snap!;
  await r.rig.advance(6_000);
  const before = r.rig.calls.length;
  const single = { verb: "click", snap: next.id, at: { ref: 1 } } as const;
  const told = (to: string) => ({ ok: false, refused: "bad-input", message: expect.stringContaining(`That look was made behind other windows. Add --behind "Mail"${to}. `) });
  expect(await r.broker.agent({ agent: A, do: "act", act: single })).toEqual(told(" to desktop do") as never);
  expect(why(await r.broker.agent({ agent: A, do: "act", act: { ...single, snap: `find-${r.rig.count("find")}` } }))).toBe("see-first"); // its last search
  expect(await r.broker.agent({ agent: A, do: "see", image: false, area: { snap: next.id, px: [0, 0, 9, 9] } })).toEqual(told("") as never);
  expect(await run(r, [one()], { snap: next.id })).toEqual(told(" to desktop do") as never);
  expect(r.rig.calls).toHaveLength(before);
});

// ---- a look behind, then its numbers (task #352, its cases by number) ----

const seeBehind = (r: Rig, o: { behind?: string; area?: { snap: string; px: [number, number, number, number] } } = {}) => r.broker.agent({ agent: A, do: "see", image: true, behind: "Mail", ...o });
const clickRef = (): Step => doing({ verb: "click", at: { ref: 12 } });
async function lookBehind(r: Rig, behind = "Mail") {
  const got = await seeBehind(r, { behind });
  if (!got.ok || !got.snap) throw new Error(`no look: ${JSON.stringify(got)}`);
  return got.snap;
}

test("look 1 and 3: a look behind asks only for that window, his mouse does not end it, and its number is pressed there once", async () => {
  const { r, mail, about } = behindRig();
  const own = r.rig.on.see!;
  r.rig.on.front = () => (hand(r), { front: mail });
  r.rig.on.see = (f) => (hand(r), own(f));
  const first = await lookBehind(r, "mail");
  expect(first).toMatchObject({ app: "Mail", windowId: 7, image: "cGlj" });
  expect(about().map((c) => [c.m, c.fields])).toEqual([["front", { behind: "mail" }], ["see", { image: true, behind: PINNED }]]);
  expect(r.broker.view()).toMatchObject({ state: "working", behind: "Mail", seen: { app: "Mail" } });
  expect(await wait(r)).toEqual({ ok: true });

  const area = { snap: first.id, px: [0, 0, 9, 9] as [number, number, number, number] };
  expect(why(await seeBehind(r, { area }))).toBe("ok");
  expect(r.rig.last("see")).toEqual({ image: true, area, behind: PINNED });
  const { id } = await lookBehind(r);
  expect(listOf(await run(r, [clickRef()], { behind: "Mail", snap: id })).stop).toBeUndefined();
  expect(pressed(r)).toBe(1);
  expect(r.rig.last("act")).toMatchObject({ act: { snap: id, at: { ref: 12 } }, behind: PINNED });
});

test("look 2 and 9: no such program or window, or one agents may never use: said, and nothing else is asked for", async () => {
  for (const said of ['"Mail" is not running.', '"Mail" has no window on the screen.']) {
    const { r, about } = behindRig();
    r.rig.on.front = () => Promise.reject(new HelperError("bad-input", said));
    expect(await seeBehind(r)).toMatchObject({ ok: false, refused: "bad-input", message: expect.stringContaining(said) });
    expect(about().map((c) => c.m)).toEqual(["front"]);
  }
  for (const byHelper of [true, false]) {
    const { r, mail, about } = behindRig();
    r.rig.on.front = () => (byHelper ? Promise.reject(new HelperError("never", "never")) : { front: { ...mail, app: "SecurityAgent", bundleId: "com.apple.SecurityAgent" } });
    expect(why(await seeBehind(r, { behind: "SecurityAgent" }))).toBe("never");
    expect(about().map((c) => c.m)).toEqual(["front"]);
  }
});

test("look 4 and 6: a number counts only in the window it was read in, whether the look was made in front or behind", async () => {
  for (const front of [false, true]) {
    for (const moved of [false, true]) {
      const { r, mail } = behindRig(), safari = r.rig.front;
      if (front) r.rig.front = mail;
      const snap = front ? await see(r) : (await lookBehind(r)).id;
      r.rig.front = safari;
      if (moved) mail.windowId = 8;
      const got = listOf(await run(r, [clickRef()], { behind: "Mail", snap }));
      const probes = r.rig.count("probe"), end = reason(got);
      expect({ front, moved, end, probes, pressed: pressed(r) }).toEqual({ front, moved, end: moved ? "see-first" : null, probes: moved ? 0 : 1, pressed: moved ? 0 : 1 });
    }
  }
  const { r, mail } = behindRig();
  const { id } = await lookBehind(r);
  mail.windowId = 8;
  expect(why(await seeBehind(r, { area: { snap: id, px: [0, 0, 9, 9] } }))).toBe("see-first");
  expect(r.rig.count("see")).toBe(1);
});

test("look 5: a forgotten --behind is told at once, also while his hand holds the front, and costs nothing that was kept", async () => {
  const { r } = behindRig();
  expect(reason(listOf(await run(r, [press("Name"), press("Send")], { behind: "Mail" })))).toBe("held");
  yes(r);
  const { id: snap } = await lookBehind(r), before = r.rig.calls.length;
  hand(r);
  expect(why(await run(r, [clickRef()], { snap }))).toBe("bad-input");
  expect(why(await r.broker.agent({ agent: A, do: "act", act: { verb: "click", snap, at: { ref: 12 } } }))).toBe("bad-input");
  expect([r.rig.calls.length, pressed(r)]).toEqual([before, 1]);
  expect(lines(listOf(await goOn(r)).done)).toHaveLength(1);
});

test("look 7: a pixel stays with the window in front", () => {
  const pixel = doing({ verb: "click", at: { px: [300, 200] } });
  expect(badSteps([clickRef(), pixel], "snap-1", "Mail")).toEqual({ line: pixel.line, what: "This works only in the window in front. Leave out --behind." });
});

test("look 10: a Stop during a look behind ends it at once, and the look before it is void", async () => {
  for (const m of ["front", "see"] as const) {
    const { r } = behindRig();
    const { id: snap } = await lookBehind(r), own = r.rig.on[m]!;
    r.rig.on[m] = () => new Promise(() => {});
    const going = seeBehind(r);
    await settle();
    r.broker.stop();
    expect(why(await going)).toBe("stopped"); // the clock stands still
    r.rig.on[m] = own;
    await r.broker.allow(true);
    expect(reason(listOf(await run(r, [clickRef()], { snap, behind: "Mail" })))).toBe("see-first");
    expect(pressed(r)).toBe(0);
  }
});

test("look 11: a look without it asks for what it always did", async () => {
  const { r, about } = behindRig();
  await see(r);
  expect(about().map((c) => [c.m, c.fields])).toEqual([["see", { image: true }]]);
});

test("hand 7: a key in front never leans on a look made behind, but takes its own", async () => {
  const { r } = behindRig();
  await run(r, [press("Name")], { behind: "Mail" });
  r.rig.on.front = () => ({ front: r.rig.front });
  r.rig.probe = probeOf("Search", { pid: 9, app: "Safari", bundleId: "com.apple.safari" });
  expect(r.rig.count("see")).toBe(1); // snap-1, made behind
  expect(listOf(await run(r, [doing({ verb: "key", keys: "tab" })])).stop).toBeUndefined();
  expect(r.rig.last("act")).toMatchObject({ act: { snap: "snap-2" } });
});

for (const [name, how, want] of [
  ["Stop", (r: Rig) => r.broker.stop(), "stopped"],
  ["Esc", (r: Rig) => r.rig.emit({ ev: "stop" }), "stopped"],
  ["a locked screen", (r: Rig) => r.rig.emit({ ev: "screen", locked: true }), "locked"],
  ["a lost connection", (r: Rig) => r.rig.die(), "helper"],
  ["a release", (r: Rig) => r.broker.agent({ agent: A, do: "release" }), "see-first"],
] as const) {
  test(`hand 8: ${name} during a list behind ends it at once, also when he moved just before and after it`, async () => {
    for (const moved of [false, true]) {
      const { r } = behindRig();
      const going = run(r, [press("Name"), rest(3_000), press("Close")], { behind: "Mail" });
      await settle();
      if (moved) hand(r);
      void how(r);
      if (moved) hand(r);
      expect(reason(listOf(await going))).toBe(want); // the clock stands still
      await r.rig.advance(4_000);
      expect(pressed(r)).toBe(1);
      expect(r.broker.view().behind).toBe(want === "locked" || want === "helper" ? "Mail" : null); // these two keep the Mac for it
    }
  });
}

test("hand 9: his click on Yes also moves the mouse: the step behind goes out without waiting", async () => {
  const { r } = behindRig();
  const got = listOf(await run(r, [press("Name"), press("Send")], { behind: "Mail" }));
  expect(reason(got)).toBe("held");
  const { id } = r.broker.view().ask!;
  hand(r);
  r.rig.emit({ ev: "card", ask: id, yes: true });
  hand(r);
  expect(await wait(r)).toEqual({ ok: true });
  const then = listOf(await goOn(r));
  expect([then.stop, lines(then.done), pressed(r)]).toEqual([undefined, [2], 2]);
});

test("the next in line that wants to work behind gets the Mac while he goes on moving", async () => {
  const { r } = behindRig();
  await see(r);
  expect(why(await run(r, [press("Name")], { agent: B, behind: "Mail" }))).toBe("busy");
  await r.broker.agent({ agent: A, do: "release" });
  hand(r);
  expect(await wait(r, B)).toEqual({ ok: true });
  expect(r.broker.view()).toMatchObject({ state: "working", user: B, behind: null }); // no window of its own found yet
  await run(r, [press("Name")], { agent: B, behind: "Mail" });
  expect(r.broker.view().behind).toBe("Mail");
});

// ---- what the page and the agent read about work behind (task #354, its cases by number) ----

/** Safari behind; any other name is a program that is not running. */
function safariRig() {
  const { r } = behindRig();
  const safari = { pid: 1, app: "Safari", bundleId: "com.apple.Safari", title: "Start", windowId: 7 };
  r.rig.on.front = ({ behind }) => {
    if (typeof behind === "string" && behind.toLowerCase() !== "safari") return Promise.reject(new HelperError("other-app", "not running"));
    return { front: behind ? safari : r.rig.front };
  };
  return r;
}
const lookAt = (r: Rig, behind?: string, area?: { snap: string; px: [number, number, number, number] }) => r.broker.agent({ agent: A, do: "see", image: true, ...(behind === undefined ? {} : { behind }), ...(area ? { area } : {}) });
const textOf = (got: ActResult) => (got.ok || "held" in got ? "" : got.message);
const AGAIN = (name: string) => `Run \`desktop see --behind "${name}"\``;

test("#354 case 1 and 2: the page names a program only once its window was found, and by its own name", async () => {
  const r = safariRig();
  const foo = await lookAt(r, "Foo");
  expect([why(foo), textOf(foo).includes(AGAIN("Foo")), r.broker.view().behind]).toEqual(["other-app", true, null]);
  const front = r.rig.on.front!;
  let answer = () => {};
  r.rig.on.front = (fields) => new Promise((done) => (answer = () => done(front(fields) as Record<string, unknown>)));
  const going = lookAt(r, "safari");
  await settle();
  expect(r.broker.view().behind).toBeNull(); // asked for, not found yet
  answer();
  expect((await going).ok).toBe(true);
  expect(r.broker.view().behind).toBe("Safari");
});

test("#354 case 3 and 10: a refused look keeps the program before it, never the agent's words; nothing is left after it ends", async () => {
  for (const end of [(r: Rig) => r.broker.agent({ agent: A, do: "release" }), (r: Rig) => r.broker.stop()]) {
    const r = safariRig();
    await lookAt(r, "Safari");
    expect(why(await lookAt(r, "Foo"))).toBe("other-app");
    expect(r.broker.view().behind).toBe("Safari");
    await end(r);
    expect(r.broker.view().behind).toBeNull();
  }
});

test("#354 case 4 and 5: an old look behind sends the agent to the look behind, in front the text is as before", async () => {
  const list = async (behind?: string) => listOf(await run(safariRig(), [doing({ verb: "click", at: { ref: 3 } })], { snap: "old", behind }));
  const behind = await list("safari");
  expect(behind.behind).toBe("Safari");
  expect(behind.stop!.why).toMatchObject({ refused: "see-first", message: `The screen changed. ${AGAIN("Safari")} and choose again.` });
  expect(runText(behind, new Map(), false)).toContain('desktop see --behind "Safari"');
  const front = await list();
  expect(front.stop!.why).toMatchObject({ refused: "see-first", message: "The screen changed." });
  expect(front).not.toHaveProperty("behind");
  const r = safariRig(), area = { snap: "old", px: [0, 0, 1, 1] as [number, number, number, number] };
  expect(textOf(await lookAt(r, "Safari", area))).toBe(`The screen changed. ${AGAIN("Safari")} and choose again.`);
  expect(textOf(await lookAt(r, undefined, area))).toBe(refusal("see-first").message);
});

test("#354 case 6: the next line after a silent helper names the look behind", async () => {
  const r = safariRig();
  r.rig.on.probe = () => Promise.reject(new HelperError("helper", "silent"));
  const got = listOf(await run(r, [press("Name")], { behind: "safari" }));
  const text = runText(got, new Map(), false);
  expect(text).toContain('Next: look with claude-manager desktop see --behind "Safari", then send what is still needed as a new list.');
  expect(text.match(/desktop see/g)).toHaveLength(1);
});

test("#354 case 7: any words for a program stay one cut name between two quotes", async () => {
  const got = textOf(await lookAt(safariRig(), `a"b\u0007c\n\`d\`$(e)\\ ${"x".repeat(300)}`));
  const name = /`desktop see --behind "([^"`]*)"`/.exec(got)?.[1];
  expect(name).toStartWith("a b c d (e) xxx");
  expect(Array.from(name!)).toHaveLength(100);
  expect(toldBehind(refusal("see-first"), '"\n')).toMatchObject({ message: `The screen changed. ${AGAIN("<app>")} and choose again.` });
});

test("#354 case 8 and 9: wait is about the kept rest, whatever was looked at since", async () => {
  for (const [behind, expected] of [["Safari", "ok"], [undefined, "paused"]] as const) {
    const r = behind ? safariRig() : makeRig();
    if (!behind) onScreen(r);
    expect(reason(listOf(await run(r, [press("Send")], { behind })))).toBe("held");
    yes(r);
    await lookAt(r, behind === undefined ? "Safari" : undefined);
    hand(r);
    expect([behind, why(await wait(r))]).toEqual([behind, expected]);
  }
});

test("#354 paused: the look it asks for after the wait is the one behind, in front the plain one", async () => {
  const r = safariRig();
  r.rig.on.act = helperPaused;
  const text = 'The owner has the mouse. Run `desktop wait`, then `desktop see --behind "Safari"`.';
  expect(listOf(await run(r, [press("Name")], { behind: "safari" })).stop!.why).toMatchObject({ refused: "paused", message: text });
  expect(textOf(await lookAt(r, "Safari"))).toBe(text);
  expect(textOf(await lookAt(r))).toBe("The owner has the mouse. Run `desktop wait`, then `desktop see`.");
});

test("#354 no rest, an unknown list, no picture: the look named is the one behind after a call behind", async () => {
  const texts = async (r: Rig) => [textOf(await goOn(r)), textOf(await goOn(r)), textOf(await more(r, "nope")), textOf(await r.broker.agent({ agent: A, do: "picture" }))];
  const expected = (see: string) => {
    const rest = `There is no rest of a list to go on with. Run \`claude-manager ${see}\` and send the steps that are left.`;
    return [rest, rest, `This list is no longer running. Run \`claude-manager ${see}\`.`, `You have no look to show the picture of. Run \`${see}\`.`];
  };
  for (const [behind, see] of [["safari", 'desktop see --behind "Safari"'], [undefined, "desktop see"], ["Foo", "desktop see"]] as const) {
    const r = safariRig();
    await lookAt(r, behind);
    r.rig.emit({ ev: "screen", locked: true }); // the look is void, the Mac stays the agent's
    r.rig.emit({ ev: "screen", locked: false });
    expect([behind, await texts(r)]).toEqual([behind, expected(see)]);
  }
});

// ---- the window worked in behind, on the page of this Mac (task #363, its cases by number) ----

const SAFARI = { pid: 1, app: "Safari", bundleId: "com.apple.Safari", title: "Start", windowId: 7 };
const NOTES = { pid: 2, app: "Notes", bundleId: "com.apple.Notes", title: "List", windowId: 8 };
/** 15 s in which a list does nothing. */
const long = () => [rest(5_000), rest(5_000), rest(5_000)];
/** Safari and Notes behind, and a long list that has begun in Safari without a `see`. */
async function workingRig() {
  const { r } = behindRig();
  r.rig.on.front = ({ behind }) => {
    const { pid } = (typeof behind === "object" ? behind : {}) as { pid?: number };
    return { front: behind === "Notes" || pid === NOTES.pid ? NOTES : behind ? SAFARI : r.rig.front };
  };
  const list = run(r, [press("Name"), ...long(), press("Close")], { behind: "Safari" });
  await settle();
  return { r, list };
}
/** One read by the owner's page on this Mac, and what it set going. */
async function pageReads(r: Rig) {
  const view = await r.broker.status({ here: true });
  await settle();
  return view;
}
const frames = (r: Rig) => r.rig.calls.filter((c) => c.m === "frame").map((c) => c.fields);
/** The helper's next pictures wait until `give`. */
function heldFrames(r: Rig) {
  const waiting: (() => void)[] = [];
  r.rig.on.frame = () => new Promise((done) => waiting.push(() => done({ data: "late", w: 1, h: 1 })));
  return { give: async () => (waiting.splice(0).forEach((done) => done()), await settle()) };
}

test("#363 case 1: the first read begins the picture, the next one has it, each later one is newer", async () => {
  const { r } = await workingRig();
  expect(await pageReads(r)).toMatchObject({ state: "working", behind: "Safari", seen: null });
  let last = r.rig.now();
  for (let i = 0; i < 4; i++) {
    await r.rig.advance(1_000);
    expect((await pageReads(r)).seen).toEqual({ app: "Safari", at: last });
    last = r.rig.now();
  }
  expect(r.broker.seen()!.image).toBe("ZnJhbWU=");
  expect(frames(r)).toEqual(Array(5).fill({ behind: PINNED }));
});

test("#363 case 2 and 8: without a page on this Mac no picture is asked for", async () => {
  const { r } = await workingRig();
  await r.rig.advance(5_000);
  for (const read of [() => r.broker.status(), () => r.broker.status({ here: false }), async () => r.broker.view()]) {
    await read();
    await settle();
  }
  expect(frames(r)).toEqual([]);
});

test("#363 case 3: two tabs within 700 ms are one picture", async () => {
  const { r } = await workingRig();
  await Promise.all([pageReads(r), pageReads(r)]);
  r.rig.skip(699);
  await pageReads(r);
  expect(frames(r)).toHaveLength(1);
  r.rig.skip(1);
  await pageReads(r);
  expect(frames(r)).toHaveLength(2);
});

test("#363 case 4: a picture still being taken holds up no read and no second one begins; the live picture waits for it", async () => {
  const { r } = await workingRig();
  const { give } = heldFrames(r);
  for (let i = 0; i < 3; i++) {
    expect((await pageReads(r)).seen).toBeNull();
    r.rig.skip(100);
  }
  const live = r.broker.frame();
  await settle();
  expect(frames(r)).toHaveLength(1);
  await give();
  expect(r.broker.view().seen).not.toBeNull();
  await r.rig.advance(1_200); // five times 300 ms after the first began
  await give();
  expect((await live).data).toBe("late");
  expect(frames(r)).toEqual([{ behind: PINNED }, { behind: PINNED }]);
});

test("#363 case 5: a picture that comes after a Stop, off, a lock or a release is thrown away", async () => {
  const ends: Record<string, (r: Rig) => unknown> = {
    stop: (r) => r.broker.stop(), off: (r) => r.broker.disable(), locked: (r) => r.rig.emit({ ev: "screen", locked: true }), release: (r) => r.broker.agent({ agent: A, do: "release" }),
  };
  for (const [name, end] of Object.entries(ends)) {
    const { r } = await workingRig();
    const { give } = heldFrames(r);
    await pageReads(r);
    expect([name, frames(r).length]).toEqual([name, 1]);
    void end(r);
    await settle();
    await give();
    expect([name, r.broker.view().seen, r.broker.seen()]).toEqual([name, null, null]);
  }
});

test("#363 case 6: a picture of A's window is not shown once B works in another, nor once A does", async () => {
  for (const agent of [B, A]) {
    const { r, list } = await workingRig();
    await r.rig.advance(31_000);
    expect(reason(listOf(await list))).toBeNull();
    const { give } = heldFrames(r);
    await pageReads(r);
    if (agent === B) await r.broker.agent({ agent: A, do: "release" });
    void run(r, [press("Name"), ...long()], { agent, behind: "Notes" });
    await settle();
    expect(r.broker.view()).toMatchObject({ behind: "Notes", user: { id: agent.id } });
    const before = r.broker.seen(); // the look that ended A's list
    expect(before!.image).toBe("cGlj");
    await give();
    expect(r.broker.seen()).toBe(before);
    r.rig.skip(700);
    await pageReads(r);
    await give();
    expect(r.broker.view().seen).toMatchObject({ app: "Notes" });
    expect(frames(r).at(-1)).toEqual({ behind: { pid: NOTES.pid, windowId: NOTES.windowId } });
  }
});

test("#363 case 7: in front the page begins no picture, and the live picture is the display", async () => {
  const r = makeRig();
  onScreen(r);
  void run(r, [press("Name"), ...long()]);
  await settle();
  expect(await pageReads(r)).toMatchObject({ state: "working", behind: null });
  expect(frames(r)).toEqual([]);
  await r.broker.frame();
  expect(frames(r)).toEqual([{}]);
});

test("#363 case 9: ten refused pictures keep the old one and are one log line; a busy helper is none", async () => {
  const { r } = await workingRig();
  await pageReads(r);
  const old = r.broker.view().seen;
  expect(old).not.toBeNull();
  for (const [code, count] of [["busy", 0], ["changed", 1]] as const) {
    logged = [];
    r.rig.on.frame = () => Promise.reject(new HelperError(code, "no picture"));
    for (let i = 0; i < 10; i++) {
      r.rig.skip(1_000);
      expect((await pageReads(r)).seen).toEqual(old);
    }
    expect([code, logged.length]).toEqual([code, count]);
  }
  expect(frames(r)).toHaveLength(21);
});

test("#363 case 10: between two lists the window still shows; the page keeps the Mac from no one", async () => {
  for (const free of [(r: Rig) => r.broker.agent({ agent: A, do: "release" }), async (r: Rig) => {
    for (let i = 0; i < 125; i++) {
      await r.rig.advance(1_000);
      await pageReads(r);
    }
  }]) {
    const { r, list } = await workingRig();
    await r.rig.advance(31_000);
    await list;
    await pageReads(r);
    expect(r.broker.view()).toMatchObject({ behind: "Safari", seen: { app: "Safari", at: r.rig.now() } });
    await free(r);
    const before = frames(r).length;
    r.rig.skip(1_000);
    expect(await pageReads(r)).toMatchObject({ user: null, behind: null });
    expect(frames(r)).toHaveLength(before);
  }
});

test("#363 case 11: off, nothing is asked of the helper", async () => {
  const { r } = await workingRig();
  await r.broker.disable();
  const before = r.rig.calls.length;
  r.rig.skip(1_000);
  expect((await pageReads(r)).state).toBe("off");
  expect(r.rig.calls).toHaveLength(before);
});

// ---- the live picture: what it shows is what is worked in, and it leaves the program its time (cases of the review) ----

const windowOf = (fields: Record<string, unknown>) => (fields.behind as { windowId: number } | undefined)?.windowId ?? 0;
/** Every picture is named after its window, 0 the display, and waits until `give`. */
function namedFrames(r: Rig) {
  const waiting: (() => void)[] = [];
  r.rig.on.frame = (fields) => new Promise((done) => waiting.push(() => done({ data: `w${windowOf(fields)}`, w: 1, h: 1 })));
  return { give: async () => (waiting.shift()!(), await settle()), open: () => waiting.length };
}
/** Every picture takes `ms`; `at` is when each began. */
function slowFrames(r: Rig, ms: number, fail = false) {
  const at: [window: number, ms: number][] = [], start = r.rig.now();
  r.rig.on.frame = (fields) => {
    at.push([windowOf(fields), r.rig.now() - start]);
    return new Promise((done, no) => r.deps.after(ms, () => (fail ? no(new HelperError("changed", "no picture")) : done({ data: `w${windowOf(fields)}`, w: 1, h: 1 }))));
  };
  return at;
}

test("#363 case 1a: a display under way when work behind begins is thrown away, the window is taken instead", async () => {
  const { r } = behindRig();
  const { give } = namedFrames(r);
  const live = r.broker.frame();
  await settle();
  void run(r, [press("Name"), ...long()], { behind: "Mail" });
  await settle();
  expect(r.broker.view().behind).toBe("Mail");
  await give();
  expect(r.broker.seen()).toBeNull(); // no display on the page of this Mac either
  await give();
  expect((await live).data).toBe("w7");
  expect(frames(r)).toEqual([{}, { behind: PINNED }]);
});

test("#363 case 1b: a window under way when a Stop comes is never handed out", async () => {
  const { r } = await workingRig();
  const { give } = namedFrames(r);
  const live = r.broker.frame();
  await settle();
  r.broker.stop();
  await give();
  await give();
  expect((await live).data).toBe("w0");
  expect(frames(r)).toEqual([{ behind: PINNED }, {}]);
});

test("#363 case 1c: outdated twice is `changed`, and the next call works", async () => {
  const { r } = behindRig();
  const { give, open } = namedFrames(r);
  const live = r.broker.frame().catch((e) => e);
  await settle();
  void run(r, [press("Name"), ...long()], { behind: "Mail" });
  await settle();
  await give();
  r.broker.stop();
  await give();
  expect(await live).toMatchObject({ code: "changed" });
  expect([frames(r).length, open()]).toEqual([2, 0]);
  const next = r.broker.frame();
  await settle();
  await give();
  expect((await next).data).toBe("w0");
});

test("#363 case 1d: nothing changes, one picture; it is the page's of this Mac too", async () => {
  const { r } = await workingRig();
  expect((await r.broker.frame()).data).toBe("ZnJhbWU=");
  expect(frames(r)).toEqual([{ behind: PINNED }]);
  expect(r.broker.view().seen).toEqual({ app: "Safari", at: r.rig.now() });
});

test("#363 case 3a and 3b: the next picture of a window begins after 700 ms or five times what the last one took, a failed one too", async () => {
  for (const [took, next, fail] of [[100, 700, false], [1_000, 5_000, false], [1_000, 5_000, true]] as const) {
    const { r } = await workingRig();
    const at = slowFrames(r, took, fail);
    await pageReads(r);
    for (let ms = 0; ms < next; ms += 100) {
      expect([took, ms, at.length]).toEqual([took, ms, 1]);
      await r.rig.advance(100, 100);
      await pageReads(r);
    }
    expect(at).toEqual([[7, 0], [7, next]]);
  }
});

test("#363 case 3c: the live picture waits for its time instead of failing, one at a time beside the page; the display never waits", async () => {
  const { r } = await workingRig();
  const at = slowFrames(r, 1_000);
  await pageReads(r);
  const live = r.broker.frame();
  for (let i = 0; i < 60; i++) {
    await r.rig.advance(100, 100);
    await pageReads(r);
  }
  expect((await live).data).toBe("w7");
  expect(at).toEqual([[7, 0], [7, 5_000]]);

  const front = makeRig(), shown = slowFrames(front, 1_000);
  for (let i = 0; i < 3; i++) {
    const got = front.broker.frame();
    await front.rig.advance(1_000);
    await got;
  }
  expect(shown).toEqual([[0, 0], [0, 1_000], [0, 2_000]]);
});

test("#363 case 3c: a page read after the time is over leaves the picture to the live one that still waits", async () => {
  const { r } = await workingRig();
  const at = slowFrames(r, 100);
  await pageReads(r);
  await r.rig.advance(100, 100);
  const live = r.broker.frame();
  await settle();
  r.rig.skip(700); // the live one has not woken yet
  await pageReads(r);
  expect(at).toEqual([[7, 0]]);
  await r.rig.advance(200, 100);
  expect((await live).data).toBe("w7");
  expect(at).toHaveLength(2);
});

test("T-2190: a live picture names the program whose window it shows, null for the display; one taken again names the new window's", async () => {
  const front = makeRig();
  expect((await front.broker.frame()).app).toBeNull();

  const { r } = await workingRig();
  expect((await r.broker.frame()).app).toBe("Safari");

  const { r: moved, list } = await workingRig();
  await moved.rig.advance(31_000);
  await list; // over: the next one may work in another window
  const { give } = namedFrames(moved);
  const live = moved.broker.frame();
  await settle();
  void run(moved, [press("Name"), ...long()], { behind: "Notes" });
  await settle();
  await give();
  await give();
  expect(await live).toMatchObject({ data: `w${NOTES.windowId}`, app: "Notes" });
});

test("#363 case 3d: a Stop, or off, while the live picture waits: no more pictures of the window", async () => {
  for (const off of [false, true]) {
    const { r } = await workingRig();
    const at = slowFrames(r, 1_000);
    await pageReads(r);
    await r.rig.advance(1_000);
    const live = r.broker.frame().catch((e) => e);
    await settle();
    void (off ? r.broker.disable() : r.broker.stop());
    await r.rig.advance(3_000);
    expect(await live).toMatchObject(off ? { code: "off" } : { data: "w0" });
    expect(at).toEqual(off ? [[7, 0]] : [[7, 0], [0, 1_000]]);
  }
});

test("#363: a Mac that slept during a picture, or a clock set back, holds up the next one for 15 s at most", async () => {
  for (const [jump, latest] of [[3_600_000, 15_000], [-3_600_000, 0]] as const) {
    const { r } = await workingRig();
    const { give } = namedFrames(r);
    void r.broker.frame();
    await settle();
    r.rig.skip(jump);
    // Whoever holds the Mac must still hold it after the jump.
    void run(r, [press("Name"), ...long()], { behind: "Safari" });
    await settle();
    await give();
    const before = frames(r).length;
    void r.broker.frame();
    await r.rig.advance(latest);
    expect([jump, frames(r).length > before]).toEqual([jump, true]);
  }
});

test("#363: a helper of another version, which would send the whole display, is asked for no picture", async () => {
  const old = behindRig().r;
  old.rig.helperVersion = "0";
  void run(old, [press("Name"), ...long()], { behind: "Mail" });
  await settle();
  expect(await pageReads(old)).toMatchObject({ behind: "Mail", seen: null });
  await expect(old.broker.frame()).rejects.toMatchObject({ code: "helper", message: expect.stringContaining("another version") });
  expect(frames(old)).toEqual([]);
  // In front the live picture is the display, whatever the version.
  await old.broker.agent({ agent: A, do: "release" });
  await old.rig.advance(16_000);
  void run(old, [press("Name"), ...long()]);
  await settle();
  expect(old.broker.view()).toMatchObject({ state: "working", behind: null });
  await old.broker.frame();
  expect(frames(old)).toEqual([{}]);
});

// ---- what is open is used (docs/plans/desktop-reuse-tidy-2026-12.md; the numbers are its cases) ----

const VOICE: Agent = { id: "quick-voice", name: "Voice" };
const key = (keys: string): Step => doing({ verb: "key", keys });
const write = (text: string): Step => doing({ verb: "type", text });
const youtube = () => [key("cmd+t"), write("youtube.com"), key("enter")];
const letGo = (r: Rig, agent = A) => r.broker.agent({ agent, do: "release", close: true });
const notes = (v: RunView) => v.done.map((d) => d.note);
const safari = (...tabs: string[]) => ({ id: 8, pid: 20, title: "", tabs });

test("tidy 1: what the owner opens by voice is never closed", async () => {
  const r = makeRig(), mac = desk(r, [{ id: 7, pid: 1, title: "Inbox" }]);
  r.rig.running = ["com.apple.mail"];
  mac.starts = [safari("Start Page")];
  await run(r, [step({ do: "app", name: "Safari" }, "app"), key("cmd+n"), step({ do: "app", name: "Mail" }, "app")], { agent: VOICE });
  expect(await letGo(r, VOICE)).toEqual({ ok: true });
  await r.rig.advance(700_000, 10_000);
  expect(mac.wins).toHaveLength(3);
});

test("tidy 2: a tab with that site is used, by voice and by an agent, and a release leaves it", async () => {
  for (const agent of [VOICE, A]) {
    const r = makeRig(), mac = desk(r, [safari("News", "YouTube")]);
    const got = listOf(await run(r, youtube(), { agent }));
    expect(notes(got)).toEqual(['the tab "YouTube" was already open and is used; no new tab', "not needed", "not needed"]);
    expect([mac.wins[0]!.on, mac.sent]).toEqual([1, ["click 8"]]);
    expect(await letGo(r, agent)).toEqual({ ok: true });
    expect(mac.tabs(8)).toEqual(["News", "YouTube"]);
  }
});

test("tidy 3, 4: on an empty page an agent gets no new tab, the voice does", async () => {
  for (const [agent, sent, note] of [[VOICE, "cmd+t 8", undefined], [A, "cmd+l 8", "this page was empty and is used; no new tab"]] as const) {
    const r = makeRig(), mac = desk(r, [safari("Start Page")]);
    expect(notes(listOf(await run(r, [key("cmd+t")], { agent })))).toEqual([note]);
    expect(mac.sent).toEqual([sent]);
    expect(await letGo(r, agent)).toEqual({ ok: true }); // the page was the owner's
    expect(mac.wins).toHaveLength(1);
  }
});

test("tidy 5: an empty window the agent opened is used, never the one its program started with; one that ran already says what is in front", async () => {
  const r = makeRig(), mac = desk(r, [{ id: 7, pid: 1, title: "Inbox" }]);
  mac.starts = [{ title: "Untitled" }];
  const open = () => step({ do: "app", name: "TextEdit" }, "app");
  expect(notes(listOf(await run(r, [open(), key("cmd+n"), key("cmd+n")])))).toEqual([undefined, undefined, "the window you opened is still empty and is used; no new window"]);
  expect(mac.ids()).toEqual([101, 100, 7]);
  const s = makeRig(), other = desk(s, [{ id: 7, pid: 1, title: "Inbox" }, { id: 6, pid: 10, title: "Letter" }]);
  s.rig.running = ["com.apple.TextEdit"];
  expect(notes(listOf(await run(s, [open(), key("cmd+n")])))).toEqual(['it was already running; "Letter" is in front: work there instead of opening another', undefined]);
  expect(other.ids()).toEqual([100, 6, 7]);
});

test("tidy 11: a window the owner opens during the list is never recorded", async () => {
  const r = makeRig(), mac = desk(r, [{ id: 6, pid: 10, title: "Notes" }]);
  const going = run(r, [key("cmd+l"), rest(1_000), key("cmd+l")]);
  await settle();
  mac.open({ pid: 10, title: "Untitled" });
  r.rig.emit({ ev: "owner" });
  await r.rig.advance(2_000);
  expect(reason(listOf(await going))).toBe("paused");
  await r.rig.advance(6_000);
  await run(r, [key("cmd+l")]);
  expect(await letGo(r)).toEqual({ ok: true });
  expect(mac.ids()).toEqual([100, 6]);
});

test("tidy 20: without the window list, or when nobody can say what runs, the steps work as before and nothing is closed", async () => {
  const r = makeRig(), mac = desk(r, [{ id: 7, pid: 1, title: "Inbox" }]);
  mac.starts = [{ title: "Untitled" }];
  r.deps.isRunning = () => Promise.reject(new Error("no answer"));
  const open = () => step({ do: "app", name: "TextEdit" }, "app");
  expect(notes(listOf(await run(r, [open()])))).toEqual([undefined]);
  expect(await letGo(r)).toEqual({ ok: true });
  mac.blind = true;
  expect(notes(listOf(await run(r, [key("cmd+n"), key("cmd+n")])))).toEqual([undefined, undefined]);
  expect(await letGo(r)).toEqual({ ok: true });
  expect(mac.wins).toHaveLength(4);
});

test("tidy 21: a fourth window beside three with the agent's text is refused, and nothing is sent", async () => {
  const r = makeRig(), mac = desk(r, [{ id: 6, pid: 10, title: "Notes" }]);
  const got = listOf(await run(r, [1, 2, 3].flatMap((n) => [key("cmd+n"), write(`text ${n}`)]).concat(key("cmd+n"))));
  expect(got.done).toHaveLength(6);
  expect(got.stop!.why).toMatchObject({ refused: "bad-input", message: 'You left 3 windows with your text open in TextEdit. Work in one of them, or close them with "claude-manager desktop release --close". Nothing was sent.' });
  expect(mac.sent).toHaveLength(6);
  expect(await letGo(r)).toEqual({ ok: true, tidied: ["Closed 3 windows you had opened."] });
  expect(mac.ids()).toEqual([6]);
});

test("tidy 26: an HTTP call that says `tidy` never drops text: the owner is asked", async () => {
  const r = makeRig(), mac = desk(r, [{ id: 6, pid: 10, title: "Notes" }]);
  const before = { ...desktopApiDeps };
  const base = "http://127.0.0.1:4569", path = "/api/desktop/agent", token = "k".repeat(64); // test-only values
  const post = async (body: object) => {
    const req = new Request(`${base}${path}`, { method: "POST", headers: { origin: base, "x-cm-token": token, "content-type": "application/json" }, body: JSON.stringify({ agent: A, tidy: "discard", ...body }) });
    markActor(req, "manager:abcdef123456");
    return (await (await desktopModule.write(req, undefined as never, path, { token, readOnly: false }, 4569)).json()) as Record<string, any>;
  };
  desktopApiDeps.broker = r.broker;
  desktopApiDeps.elsewhere = () => false;
  try {
    expect((await post({ do: "run", steps: [key("cmd+n"), write("a test"), doing({ verb: "window", op: "close" })] })).run.done).toHaveLength(3);
    const press = { verb: "click", at: { name: "Delete", kind: "button" }, tidy: "discard" };
    const { snap } = await post({ do: "see", image: false });
    expect(await post({ do: "act", act: { ...press, snap: snap.id, at: { ref: snap.nodes[0].ref } } })).toMatchObject({ held: { risk: "delete", name: "Delete" } });
    r.broker.answer(r.broker.view().ask!.id, false);
    const listed = await post({ do: "run", steps: [{ line: 1, text: "", tidy: "discard", do: "act", act: press }] });
    expect(listed.run.stop.why.refused).toBe("denied"); // his No holds for a list too
    expect(mac.ids()).toEqual([100, 6]);
    await post({ do: "release", close: "yes" });
    expect(mac.ids()).toEqual([100, 6]);
    expect(mac.sent.filter((s) => s.startsWith("click"))).toEqual([]);
  } finally {
    Object.assign(desktopApiDeps, before);
  }
});

test("the rest is gone after 10 minutes, a new list, a locked screen or a lost connection", async () => {
  const lose: ((r: Rig) => unknown)[] = [
    (r) => r.rig.advance(601_000, 30_000), (r) => run(r, [press("Close")]), (r) => (r.rig.emit({ ev: "screen", locked: true }), r.rig.emit({ ev: "screen", locked: false })), (r) => r.rig.die(),
  ];
  for (const [i, how] of [() => {}, ...lose].entries()) {
    const r = makeRig();
    onScreen(r);
    const find = r.rig.on.find!;
    r.rig.on.find = () => Promise.reject(new HelperError("not-found", "none"));
    await run(r, [press("Name")]);
    r.rig.on.find = find;
    await how(r);
    await settle();
    expect(why(await goOn(r))).toBe(i === 0 ? "ok" : "see-first");
  }
});
