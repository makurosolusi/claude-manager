import { expect, test } from "bun:test";
import { app, close, CLOSED, key, list, MAIL, NOTES, start, type } from "./desktop.tidy.rig.ts";
import { useTempHome } from "./test.home.ts";

// A program that the agent itself started may bring back a draft of the owner late. `release --close` drops the agent's text there only
// when no window is on the screen, or was, that nobody recorded. The other proofs are in desktop.tidy.proof.test.ts.

useTempHome();

/** TextEdit is not running, and shows one empty window when it starts. */
function fresh() {
  const { r, mac } = start(MAIL);
  mac.starts = [{ title: "Untitled" }];
  return { r, mac };
}
/** Its first cmd+n gives the owner's draft (101), and the window it really makes comes later. */
function lateDraft() {
  const { r, mac } = fresh(), press = r.rig.on.act!;
  let drafts = 0, onType = () => {};
  r.rig.on.act = (f) => {
    const got = press(f), a = f.act as { verb: string; keys?: string };
    if (a.keys === "cmd+n" && !drafts++) mac.wins[0]!.text = "the owner's draft";
    if (a.verb === "type") onType();
    return got;
  };
  return { r, mac, real: () => mac.open({ pid: 10, title: "Untitled" }), onType: (f: () => void) => void (onType = f) };
}

test("what the agent opened and typed is dropped, one window or two; windows that are never shown do not count", async () => {
  for (const [more, ids] of [[[], [101, 100, 7]], [[key("cmd+n"), type("two")], [102, 101, 100, 7]]] as const) {
    const { r, mac } = fresh();
    await list(r, [app("TextEdit"), key("cmd+n"), type("one"), ...more]);
    expect(mac.ids()).toEqual([...ids]);
    const of = (onScreen: boolean) => r.deps.windows(onScreen)!.filter((w) => w.pid === 10).length;
    expect(of(false) - of(true)).toBe(5);
    expect(await close(r)).toEqual({ ok: true, tidied: [`Closed ${ids.length - 1} windows you had opened.`] });
    expect(mac.ids()).toEqual([7]);
  }
});

test("the question about saving is a window of the program too, and does not stop the drop", async () => {
  const { r, mac } = fresh();
  await list(r, [app("TextEdit"), key("cmd+n"), type("x")]);
  const look = r.rig.on.see!, asked: number[] = [];
  r.rig.on.see = (f) => (asked.push(r.deps.windows(true)!.filter((w) => w.pid === 10 && !mac.ids().includes(w.id)).length), look(f));
  await close(r);
  expect(asked.at(-1)).toBe(1);
  expect(mac.ids()).toEqual([7]);
});

test("a draft of the owner that shows after the agent typed keeps both, in front, behind another program, or closed again", async () => {
  for (const how of ["front", "behind", "closed again", "minimised"]) {
    const { r, mac } = fresh();
    await list(r, [app("TextEdit"), key("cmd+n"), type("x")]);
    mac.open({ pid: 10, title: "Untitled", text: "the owner's draft" });
    if (how === "behind") mac.raise(7);
    else if (how !== "front") {
      mac.raise(101);
      await r.rig.advance(3_000);
      mac.wins = mac.wins.filter((w) => w.id !== 102);
      const windows = r.deps.windows;
      if (how === "minimised") r.deps.windows = (onScreen) => [...windows(onScreen)!, ...(onScreen ? [] : [{ id: 102, pid: 10 }])];
    }
    const got = await close(r);
    expect([how, mac.wins.find((w) => w.id === 101)?.text]).toEqual([how, "x"]);
    if (how === "front" || how === "behind") expect(mac.wins.find((w) => w.id === 102)?.text).toBe("the owner's draft");
    expect(mac.sent.filter((s) => s.startsWith("click"))).toEqual([]);
    expect(got).toMatchObject({ ok: true, tidied: expect.arrayContaining([expect.stringMatching(/^Left open: "Untitled" in TextEdit/)]) });
  }
});

const LATE: [when: string, later: (d: ReturnType<typeof lateDraft>) => unknown][] = [
  ["in the next step, behind the draft", () => {}],
  ["after the list", ({ real }) => real()],
  ["between two lists", async ({ r, mac, real }) => (real(), mac.raise(101), await list(r, [type(" more")]))],
  ["never, and the windows cannot be read", ({ mac }) => (mac.blind = true)],
  ["after the list, and is closed again", async ({ r, mac, real }) => {
    real();
    mac.raise(101);
    await r.rig.advance(3_000);
    mac.wins = mac.wins.filter((w) => w.id !== 102);
  }],
];
for (const [when, later] of LATE) {
  test(`a draft that comes back in the step of cmd+n stays; the window of that step shows ${when}`, async () => {
    const d = lateDraft(), { r, mac } = d;
    if (later === LATE[0]![1]) d.onType(() => (d.real(), mac.raise(101)));
    await list(r, [app("TextEdit"), key("cmd+n"), type("x")]);
    await later(d);
    const got = await close(r);
    expect(mac.wins.find((w) => w.id === 101)?.text).toBeDefined();
    expect(mac.sent.filter((s) => s.startsWith("click"))).toEqual([]);
    expect(got).toMatchObject({ ok: true, tidied: expect.arrayContaining([expect.stringMatching(/^Left open: "Untitled" in TextEdit/)]) });
  });
}

test("in a program that ran before, the owner's other windows do not matter, and stay", async () => {
  const { r, mac } = start(NOTES, { id: 5, pid: 10, title: "Letter", text: "his" });
  r.rig.running = ["com.apple.TextEdit"];
  await list(r, [app("TextEdit"), key("cmd+n"), type("x")]);
  expect(await close(r)).toEqual(CLOSED);
  expect(mac.ids()).toEqual([6, 5]);
});
