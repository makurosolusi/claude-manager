import { afterEach, beforeEach, expect, test } from "bun:test";
import { HelperError } from "../src/desktop/desktop.client.ts";
import { badSteps } from "../src/desktop/desktop.gate.ts";
import type { ActResult, Agent, Ask, Named, Probe, Reason, RunView, Step, StepAct } from "../src/desktop/desktop.types.ts";
import { runText } from "../src/desktop/desktop.look.ts";
import { REFUSAL_TEXT } from "../src/desktop/desktop.words.ts";
import { halfDone, inList, refusal } from "../src/server/desktop.say.ts";
import { A, B, makeRig, moving, NEVER, probeOf, type Rig, see, settle, target, wait, why } from "./desktop.rig.ts";
import { useTempHome } from "./test.home.ts";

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

const run = (r: Rig, steps: Step[], o: { agent?: Agent; snap?: string; signal?: AbortSignal } = {}) => {
  expect(badSteps(steps, o.snap)).toBeNull();
  return r.broker.agent({ agent: o.agent ?? A, do: "run", steps, ...(o.snap ? { snap: o.snap } : {}) }, o.signal);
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
async function during(first: Probe, turns: Probe[], s: Step) {
  const r = makeRig();
  const got = moving(r, first, turns);
  const going = run(r, [s]);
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
      await run(r, [s]);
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
  expect(r.rig.calls.filter((c) => c.m === "find").map((c) => c.fields)).toEqual([2_500, 2_500, 1_000].map((wait) => ({ named: { name: "Done" }, wait, scroll: false, pid: 1 })));
  r.rig.on.find = missing;
  expect(reason(listOf(await run(r, [waitFor("Done", 3_000, true), press("Reload")])))).toBe("not-found");
  expect(r.rig.last("find")).toMatchObject({ gone: true, wait: 500 });
  expect(pressed(r)).toBe(0);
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
  const told = [...all, halfDone(), halfDone(3)].flatMap((x) => [x, { ...x, message: `${x.message} Part of it may be done: check first.` }]);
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
    [{ app: "Safari", bundleId: "com.apple.Safari", title: "Mouse & keyboard · claude-manager" }, false],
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
