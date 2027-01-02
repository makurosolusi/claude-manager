import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { HelperError } from "../src/desktop/desktop.client.ts";
import { CLEAR_FORM, OLD_DASHBOARD, OLD_HELPER, withNeeds } from "../src/desktop/desktop.controls.ts";
import { badInput, badSteps } from "../src/desktop/desktop.gate.ts";
import { runText } from "../src/desktop/desktop.look.ts";
import { parseSteps } from "../src/desktop/desktop.steps.ts";
import { type Act, type ActResult, type RunView, SPEAKS, SPEAKS_CLEAR, type Step } from "../src/desktop/desktop.types.ts";
import { clearedText, isClearedText, NO_NOTIFICATIONS, someStayed } from "../src/desktop/desktop.words.ts";
import { A, act, makeRig, MIN, NEVER, NONE, probeOf, type Reply, type Rig, target, why } from "./desktop.rig.ts";
import { useTempHome } from "./test.home.ts";

// `clear notifications` on the real broker with a fake helper. The numbers are the cases of docs/plans/asked-for-it-t2812.md, part B.

useTempHome();
const saved = { error: console.error, warn: console.warn };
let logged: string[] = [];
beforeEach(() => {
  logged = [];
  console.error = console.warn = (...a: unknown[]) => void logged.push(a.join(" "));
});
afterEach(() => void Object.assign(console, saved));

const CLEAR = "clear notifications";
const ORDER = "tutup semua notifikasi itu";
const MAYBE = "Some notifications may already be closed.";
const ASKED = "Clear all notifications in Notification Center?";
const PROBE = { hash: "clear-notifications", spot: "clear-notifications", pid: 77, app: "NotificationCenter", bundleId: "com.apple.notificationcenterui", title: "", target: target("", { role: "AXGroup" }), crop: undefined };
const single = (over: Record<string, unknown> = {}) => ({ verb: "clear", snap: "notifications", ...over }) as Act;

function steps(list: string): Step[] {
  const got = parseSteps(list, { readSvg: () => "" });
  if (!got.ok) throw new Error(got.error);
  return got.steps;
}
const errorOf = (list: string) => {
  const got = parseSteps(list, { readSvg: () => "" });
  return got.ok ? null : got.error;
};

interface Center { there: number; stay: number; clears: () => Reply }
/** A Mac with `there` notifications, of which `stay` cannot be closed. `said`: what the owner wrote. */
function rigOf(there: number, o: { stay?: number; asks?: "nothing" | "risky"; lang?: "en" | "id"; said?: string } = {}) {
  const r = makeRig();
  const center: Center = {
    there, stay: o.stay ?? 0,
    clears() {
      const typed = center.there - center.stay;
      center.there = center.stay;
      return { outcome: typed ? "done" : "sent", typed };
    },
  };
  r.rig.config = { enabled: true, lang: o.lang ?? "en", ...(o.asks ? { asks: o.asks } : {}) };
  r.rig.on.hello = () => ({ version: "1", grants: { ax: true, screen: true }, speaks: 4 });
  r.rig.on.probe = ({ act: a }) => ({ probe: (a as Act).verb === "clear" ? { ...PROBE, notifications: center.there } : probeOf("Reload") });
  r.rig.on.act = ({ act: a }) => ((a as Act).verb === "clear" ? center.clears() : {});
  if (o.said) {
    r.rig.asked.said[A.id] = [{ text: o.said, at: 1_000_000 - 2 * MIN }];
    r.rig.asked.word = "asked";
  }
  return { r, center };
}
/** Sends the list as the command does, and lets its time pass. */
async function run(r: Rig, list: string, behind?: string): Promise<ActResult> {
  const all = withNeeds(steps(list));
  expect(badSteps(all, undefined, behind)).toBeNull();
  const going = r.broker.agent({ agent: A, do: "run", steps: all, ...(behind ? { behind } : {}) });
  await r.rig.advance(3_000, 250);
  return going;
}
async function rest(r: Rig): Promise<ActResult> {
  const going = r.broker.agent({ agent: A, do: "rest" });
  await r.rig.advance(3_000, 250);
  return going;
}
function listOf(got: ActResult): RunView {
  if (!got.ok || !got.run) throw new Error(`no list: ${JSON.stringify(got)}`);
  return got.run;
}
const notes = (v: RunView) => v.done.map((d) => d.note);
const counts = (r: Rig) => [r.rig.count("act"), r.rig.count("card")];

describe("the line", () => {
  test("is clear notifications and nothing else", () => {
    expect(steps(CLEAR)).toMatchObject([{ do: "act", act: { verb: "clear" }, text: CLEAR }]);
    for (const bad of ["clear", 'clear "x"', 'clear "notifications"', "clear desktop", `${CLEAR} in "Settings"`, `${CLEAR} in notifications`, `${CLEAR} now`, `${CLEAR} as "none: nothing happens"`]) {
      expect([bad, errorOf(bad)]).toEqual([bad, expect.stringContaining("clear notifications")]);
    }
  });

  test("raw input with anything beside it is refused as bad input", () => {
    expect(badInput(single())).toBeNull();
    for (const more of [{ at: { ref: 1 } }, { text: "x" }, { what: "all" }]) expect(badInput(single(more))).toBe(CLEAR_FORM);
    const [line] = steps(CLEAR) as [Step];
    for (const more of [{ place: { at: "notifications" } }, { claim: NONE }, { set: true }, { act: { verb: "clear", snap: "s" } }, { act: { verb: "clear", at: { name: "x" } } }]) {
      expect(badSteps([{ ...line, ...more }])).toEqual({ line: 1, what: CLEAR_FORM });
    }
  });

  test("only a list that holds it asks for the newer number, which an older dashboard refuses", () => {
    const needs = (list: string) => withNeeds(steps(list))[0];
    expect(needs(`click "Save"\n${CLEAR}`)).toMatchObject({ do: "needs", v: SPEAKS_CLEAR });
    expect(needs('set "Volume" 40%')).toMatchObject({ do: "needs", v: SPEAKS });
    expect(needs('click "Save"')).toMatchObject({ do: "act" });
    expect([SPEAKS, SPEAKS_CLEAR]).toEqual([2, 4]); // a dashboard of today refuses every number above its own 2
    for (const v of [3, 5]) expect(badSteps([{ line: 1, text: "", do: "needs", v }, ...steps(CLEAR)])).toEqual({ line: 0, what: OLD_DASHBOARD });
  });
});

test("what came of it, in words", () => {
  const rows: [number, number | null, string, boolean][] = [
    [13, 0, "Closed 13 notifications.", false], [1, 0, "Closed 1 notification.", false], [11, 2, "Closed 11 notifications, 2 stayed.", true],
    [0, 3, "No notification was closed, 3 stayed.", true], [0, 0, NO_NOTIFICATIONS, false], [4, null, "Closed 4 notifications. It could not be seen whether others stayed.", true],
  ];
  for (const [closed, left, text, stayed] of rows) {
    expect(clearedText(closed, left)).toBe(text);
    expect([isClearedText(text), someStayed(text)]).toEqual([true, stayed]);
  }
  for (const note of [undefined, "sent", "already so", "Closed"]) expect(isClearedText(note)).toBe(false);
});

test("1: with the choice nothing it goes at once, in front and behind, and says how many", async () => {
  for (const behind of [undefined, "Mail"]) {
    const { r } = rigOf(13, { asks: "nothing" });
    const got = listOf(await run(r, CLEAR, behind));
    expect([notes(got), got.stop, counts(r)]).toEqual([["Closed 13 notifications."], undefined, [1, 0]]);
    expect(r.rig.last("act")).toMatchObject({ act: { verb: "clear" }, expect: "clear-notifications" });
    expect(r.rig.last("act")).not.toHaveProperty("behind");
    expect(runText(got, new Map([[1, CLEAR]]), false)).toContain("Closed 13 notifications.");
  }
});

test("2: what he ordered in his own words goes without a question, and the audit says so", async () => {
  const { r } = rigOf(13, { said: ORDER });
  expect(notes(listOf(await run(r, CLEAR)))).toEqual(["Closed 13 notifications."]);
  expect(counts(r)).toEqual([1, 0]);
  expect(r.rig.asked.asked).toEqual([{ said: [{ text: ORDER, minutes: 2 }], app: "Notification Center", does: "clearing all notifications", kind: "delete" }]);
  expect(r.rig.audits.find((a) => a.verb === "clear")).toMatchObject({ decision: "allow", by: "owner", closed: 13 });
  expect(r.rig.second.asked).toEqual([]);
});

test("3: not ordered: one question; Yes closes them, No is told as ever", async () => {
  for (const yes of [true, false]) {
    const { r } = rigOf(13);
    expect(listOf(await run(r, CLEAR))).toMatchObject({ done: [], stop: { line: 1 } });
    expect(counts(r)).toEqual([0, 1]);
    expect(r.rig.last("card")).toMatchObject({ title: ASKED, app: "Notification Center" });
    expect(r.broker.view().ask).toMatchObject({ verb: "clear", risk: "delete" });
    expect(r.broker.answer(r.broker.view().ask!.id, yes)).toBe(true);
    const got = await rest(r);
    if (yes) expect(notes(listOf(got))).toEqual(["Closed 13 notifications."]);
    else expect(JSON.stringify(got)).toContain('"denied"');
    expect(counts(r)).toEqual([yes ? 1 : 0, 1]);
  }
  const { r } = rigOf(13, { lang: "id" });
  await run(r, CLEAR);
  expect(r.rig.last("card")).toMatchObject({ title: "Tutup semua notifikasi di Notification Center?" });
});

test("3: a message that did not order it opens the question", async () => {
  const { r } = rigOf(13, { said: "read my notifications" });
  r.rig.asked.word = "unsure";
  expect(listOf(await run(r, CLEAR)).done).toEqual([]);
  expect(counts(r)).toEqual([0, 1]);
});

test("4: none there: no question, it is said, and the next step runs", async () => {
  const { r } = rigOf(0);
  const got = listOf(await run(r, `${CLEAR}\nkey esc`));
  expect([notes(got)[0], got.done.length, got.stop]).toEqual([NO_NOTIFICATIONS, 2, undefined]);
  expect(r.rig.calls.filter((c) => c.m === "act").map((c) => (c.fields.act as Act).verb)).toEqual(["key"]);
  expect(r.rig.count("card")).toBe(0);
});

test("twice in one list: the second finds none", async () => {
  const { r } = rigOf(3, { asks: "nothing" });
  expect(notes(listOf(await run(r, `${CLEAR}\n${CLEAR}`)))).toEqual(["Closed 3 notifications.", NO_NOTIFICATIONS]);
  expect(r.rig.count("act")).toBe(1);
});

test("5: some stay: said, never as Done, and the step did not fail", async () => {
  const { r } = rigOf(13, { stay: 2, asks: "nothing" });
  const got = listOf(await run(r, CLEAR));
  expect([notes(got), got.left, got.stop]).toEqual([["Closed 11 notifications, 2 stayed."], [], undefined]);
  const told = runText(got, new Map([[1, CLEAR]]), false);
  expect(told).toContain("2 stayed.");
  expect(told).not.toContain("Done");
});

test("5: none could be closed, or nobody can see what stayed", async () => {
  const stuck = rigOf(2, { stay: 2, asks: "nothing" });
  expect(notes(listOf(await run(stuck.r, CLEAR)))).toEqual(["No notification was closed, 2 stayed."]);
  const blind = rigOf(2, { asks: "nothing" });
  const clears = blind.center.clears;
  blind.center.clears = () => {
    blind.r.rig.on.probe = () => Promise.reject(new HelperError("changed", "The window is gone."));
    return clears();
  };
  expect(notes(listOf(await run(blind.r, CLEAR)))[0]).toBe("Closed 2 notifications. It could not be seen whether others stayed.");
});

test("6: new ones between the question and the Yes: it still holds", async () => {
  const { r, center } = rigOf(13);
  await run(r, CLEAR);
  center.there = 15;
  r.broker.answer(r.broker.view().ask!.id, true);
  expect(notes(listOf(await rest(r)))).toEqual(["Closed 15 notifications."]);
  expect(counts(r)).toEqual([1, 1]);
});

test("7: a Stop, his hand, or a helper that breaks off or falls silent: some may already be closed", async () => {
  const ends: [string, (r: Rig) => void, string][] = [
    ["Stop", (r) => void r.broker.stop(), "stopped"], ["his hand", (r) => r.rig.emit({ ev: "owner" }), "paused"], ["the helper ends", (r) => r.rig.die(), "helper"],
  ];
  for (const [name, end, reason] of ends) {
    const { r, center } = rigOf(13, { asks: "nothing" });
    center.clears = () => NEVER;
    if (name === "his hand") r.rig.on.act = () => new Promise((_, reject) => { // as the real helper: a cancel ends it, with what it closed
      r.rig.on.cancel = () => (reject(new HelperError("helper", "The action was ended.", 4, { answered: true, began: true })), {});
    });
    const going = r.broker.agent({ agent: A, do: "run", steps: withNeeds(steps(CLEAR)) });
    await r.rig.advance(500, 100);
    expect([name, r.rig.count("act")]).toEqual([name, 1]);
    end(r);
    await r.rig.advance(1_000, 100);
    const got = listOf(await going);
    expect([name, got.done, why(got.stop!.why)]).toEqual([name, [], reason as never]);
    expect(JSON.stringify(got.stop)).toContain(MAYBE);
    expect(JSON.stringify(got.stop)).not.toContain("typed");
    if (name === "his hand") expect(r.rig.audits.findLast((a) => a.verb === "clear")).toMatchObject({ note: "paused", closed: 4 });
  }
  const { r, center } = rigOf(13, { asks: "nothing" });
  center.clears = () => Promise.reject(new HelperError("stopped", "Stop was pressed.", 5, { answered: true, began: true }));
  expect(JSON.stringify(await run(r, CLEAR))).toContain(MAYBE);
  const last = r.rig.audits.findLast((a) => a.verb === "clear");
  expect(last).toMatchObject({ closed: 5 });
  expect(last).not.toHaveProperty("typed");
});

test("7: behind, his hand in another program ends nothing, as for every step there", async () => {
  const { r, center } = rigOf(13, { asks: "nothing" });
  const clears = center.clears;
  center.clears = () => (r.rig.emit({ ev: "owner" }), clears());
  expect(notes(listOf(await run(r, CLEAR, "Mail")))).toEqual(["Closed 13 notifications."]);
  expect(r.rig.count("cancel")).toBe(0);
});

test("8: an older helper gets nothing, and it is said once; its other steps go on as today", async () => {
  for (const speaks of [undefined, 2, 3]) {
    const { r } = rigOf(13, { asks: "nothing" });
    r.rig.on.hello = () => ({ version: "1", grants: { ax: true, screen: true }, ...(speaks ? { speaks } : {}) });
    const old = { ok: false, refused: "helper", message: OLD_HELPER } as const;
    expect(await run(r, `key esc\n${CLEAR}`)).toEqual(old);
    expect(await r.broker.agent({ agent: A, do: "run", steps: steps(CLEAR) })).toEqual(old); // what the caller says it needs is not trusted
    expect(await act(r, single())).toEqual(old);
    expect([r.rig.count("probe"), r.rig.count("act")]).toEqual([0, 0]);
    if (speaks) expect(await run(r, "key home\nwindow fill")).not.toMatchObject({ message: OLD_HELPER });
  }
});

test("9: the agent's word that nothing comes of it changes nothing, nor is the second look asked", async () => {
  const { r } = rigOf(13);
  r.rig.second.word = "none";
  expect(why(await act(r, single(), A, NONE))).toBe("held");
  expect([counts(r), r.rig.second.asked.length]).toEqual([[0, 1], 0]);
});

test("10: audit, live note, page and logs hold the count and never a text", async () => {
  const SECRET = "Made-up sender: lunch at noon";
  const { r } = rigOf(13);
  const probe = r.rig.on.probe!;
  // Not even when a helper sent one by mistake.
  r.rig.on.probe = async (f) => ({ probe: { ...((await probe(f)).probe as object), text: SECRET } });
  const seen: unknown[] = [await run(r, CLEAR), r.rig.note, r.broker.view(), r.rig.last("card")];
  r.broker.answer(r.broker.view().ask!.id, true);
  seen.push(await rest(r), r.broker.view(), r.rig.note, r.rig.audits, logged);
  expect(r.rig.audits.findLast((a) => a.verb === "clear")).toMatchObject({ app: "Notification Center",decision: "allow", closed: 13 });
  expect(r.broker.view().action).toMatchObject({ verb: "clear", name: "", app: "Notification Center" });
  expect(JSON.stringify(seen)).not.toContain(SECRET);
});
