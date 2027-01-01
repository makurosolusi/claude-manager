import { expect, test } from "bun:test";
import { HelperError } from "../src/desktop/desktop.client.ts";
import type { Snap } from "../src/desktop/desktop.types.ts";
import { A, B, MIN, type Rig, see } from "./desktop.rig.ts";
import { app, AREA, asking, close, CLOSED, key, list, MAIL, NOTES, start, type } from "./desktop.tidy.rig.ts";
import { useTempHome } from "./test.home.ts";

// A program that the agent itself started may bring back a draft of the owner late. `release --close` drops the agent's text there only
// when no window is on the screen, or was, that nobody recorded; and in the window it started with only when that was seen to be empty
// before the agent's first step. The other proofs are in desktop.tidy.proof.test.ts.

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

const HINT = 'Left open: "Untitled" in TextEdit, with text you typed. If it was only a test: claude-manager desktop release --close';
const HIS = 'Left open: "Untitled" in TextEdit. It may also hold text of the owner, so nothing in it is dropped.';
const clicks = (sent: string[]) => sent.filter((s) => s.startsWith("click"));
/** It stays with its text, Delete was never pressed, and no question is left on the screen. */
async function stays({ r, mac }: ReturnType<typeof fresh>, line = HIS) {
  const text = mac.wins.find((w) => w.id === 100)!.text;
  expect(await close(r)).toEqual({ ok: true, tidied: [line] });
  expect([mac.wins.find((w) => w.id === 100)?.text, clicks(mac.sent), asking(r, 100)]).toEqual([text, [], false]);
}
/** A look that fits is followed by a read, and nothing else here reads. */
const reads = (r: Rig) => r.rig.count("read");

test("text in the empty window a program started with is dropped, at once or after a first release", async () => {
  for (const first of [false, true]) {
    const { r, mac } = fresh();
    await list(r, [app("TextEdit"), type("a test")]);
    if (first) expect(await r.broker.agent({ agent: A, do: "release" })).toEqual({ ok: true, tidied: [HINT] });
    expect(await close(r)).toEqual(CLOSED);
    expect(mac.ids()).toEqual([7]);
    expect(mac.sent).toEqual(["type 100", "close 100", "click 100"]);
  }
});

test("it is looked at once, before the first step that may change it, and no other window is", async () => {
  const { r } = fresh();
  await list(r, [app("TextEdit"), type("one"), type("two"), key("backspace")]);
  await list(r, [type("three")]);
  expect(reads(r)).toBe(1);
  const calls = r.rig.calls.map((c) => c.m);
  expect(calls.indexOf("read")).toBeLessThan(calls.indexOf("act"));

  const other = start(NOTES);
  await list(other.r, [key("cmd+n"), type("one"), type("two")]);
  expect(reads(other.r)).toBe(0);
  const both = fresh();
  await list(both.r, [app("TextEdit"), key("cmd+n"), type("one")]);
  expect(reads(both.r)).toBe(0);
});

test("a window that already held something stays, and its first release gives no hint", async () => {
  for (const read of [undefined, () => ({ text: "" })]) { // the "Edited" in its title is enough
    const d = fresh();
    d.mac.starts = [{ title: "Untitled", text: "his draft" }];
    if (read) d.r.rig.on.read = read;
    await list(d.r, [app("TextEdit"), type("x")]);
    expect(await d.r.broker.agent({ agent: A, do: "release" })).toEqual({ ok: true, tidied: ['Left open: "Untitled" in TextEdit, with text you typed. It may also hold text of the owner, so nothing in it is dropped.'] });
    await stays(d);
  }
  // Its title does not always tell.
  const d = fresh();
  d.r.rig.on.read = () => ({ text: "his" });
  await list(d.r, [app("TextEdit"), type("x")]);
  await stays(d);
});

test("a look that is cut, fails or does not fit proves nothing", async () => {
  // `fail` and `seen` change the first one only: the step and the list look too, and see what is there.
  const fail = (m: "see" | "read") => ({ rig }: Rig) => {
    const works = rig.on[m];
    rig.on[m] = () => (rig.on[m] = works, Promise.reject(new HelperError("not-found", "Not there.")));
  };
  const seen = (change: (snap: Snap) => object) => (r: Rig) => {
    const look = r.rig.on.see!;
    r.rig.on.see = async (f) => {
      r.rig.on.see = look;
      return change(((await look(f)) as unknown as { snap: Snap }).snap) as Record<string, unknown>;
    };
  };
  const cases: Record<string, (r: Rig) => unknown> = {
    partly: seen((snap) => ({ snap, partly: true })),
    "two text areas": seen((snap) => ({ snap: { ...snap, nodes: [...snap.nodes, { ...AREA, ref: 901 }] } })),
    "no text area": seen((snap) => ({ snap: { ...snap, nodes: [] } })),
    "another window": seen((snap) => ({ snap: { ...snap, windowId: 7 } })),
    "no look": fail("see"),
    "not read": fail("read"),
    "read in part": (r) => (r.rig.on.read = () => ({ text: "", more: 10 })),
  };
  for (const [what, set] of Object.entries(cases)) {
    const d = fresh(), { see: look, read } = d.r.rig.on;
    set(d.r);
    await list(d.r, [app("TextEdit"), type("x")]);
    Object.assign(d.r.rig.on, { see: look, read });
    const before = reads(d.r);
    await list(d.r, [type("y")]);
    expect([what, reads(d.r)]).toEqual([what, before]); // it is not tried again
    await stays(d);
  }
});

test("a step before the look, of this agent or another, leaves nothing to prove", async () => {
  const d = fresh();
  await list(d.r, [app("TextEdit")]);
  await d.r.broker.agent({ agent: A, do: "act", act: { verb: "key", snap: await see(d.r), keys: "backspace" } });
  await list(d.r, [type("x")]);
  expect(d.r.rig.count("read")).toBe(0);
  await stays(d);

  const other = fresh();
  await list(other.r, [app("TextEdit")]);
  await other.r.rig.advance(121_000); // A is idle, so B gets the Mac
  await list(other.r, [type("from B")], B);
  await other.r.broker.agent({ agent: B, do: "release" });
  await list(other.r, [type("x")]);
  expect(other.r.rig.count("read")).toBe(0);
  await stays(other, 'Left open: "Untitled" in TextEdit, the owner or another agent may have used it.');
});

test("only TextEdit's empty text area is believed; another program's window stays", async () => {
  const { r, mac } = start(NOTES);
  mac.starts = [{ title: "Untitled" }];
  await list(r, [app("Mail"), type("x")]);
  expect(reads(r)).toBe(0);
  expect(await close(r)).toEqual({ ok: true, tidied: ['Left open: "Untitled" in Mail. It may also hold text of the owner, so nothing in it is dropped.'] });
  expect([mac.ids(), mac.sent.at(-1), asking(r, 100)]).toEqual([[100, 6], "cancel 100", false]);
});

const menuTab = { do: "act", act: { verb: "choose", path: ["File", "New Tab"] } };
for (const [how, opens] of [["cmd+t", key("cmd+t")], ["the menu", menuTab]] as const) {
  test(`a tab opened with ${how} hides the first one, which may hold text of the owner: the window stays`, async () => {
    // Before the agent typed anything, and after the window was seen to be empty.
    for (const steps of [[opens, type("x")], [type("x"), opens, type("y")]]) {
      const { r, mac } = fresh();
      mac.starts = [{ title: "", tabs: ["Untitled"], ...(steps.length === 2 ? { text: "his draft" } : {}) }];
      mac.asks = true;
      await list(r, [app("TextEdit"), ...steps]);
      expect(mac.tabs(100)).toHaveLength(2);
      expect(reads(r)).toBe(steps.length - 2);
      expect(JSON.stringify(await close(r))).toContain("It may also hold text of the owner");
      expect([mac.ids(), mac.tabs(100)?.[0], clicks(mac.sent), asking(r, 100)]).toEqual([[100, 7], "Untitled", [], false]);
    }
  });
}

test("a second text area when it is closed: the question is taken back", async () => {
  const d = fresh();
  await list(d.r, [app("TextEdit"), type("x")]);
  expect(reads(d.r)).toBe(1);
  const look = d.r.rig.on.see!;
  d.r.rig.on.see = async (f) => {
    const { snap } = (await look(f)) as unknown as { snap: Snap };
    return { snap: { ...snap, nodes: [...snap.nodes, { ...AREA, ref: 901 }] } };
  };
  await stays(d, 'Left open: "Untitled" in TextEdit.');
  expect(d.mac.sent.at(-1)).toBe("cancel 100");
});

test("a list with the numbers of an older look gets no second one", async () => {
  const d = fresh();
  await list(d.r, [app("TextEdit")]);
  const snap = await see(d.r);
  const got = await d.r.broker.agent({ agent: A, do: "run", snap, steps: [{ line: 1, text: "", ...type("x") }] });
  expect(got.ok && got.run?.stop).toBeUndefined();
  expect(reads(d.r)).toBe(0);
  await stays(d);
});

test("the owner's hand in that window, or a time without watching, keeps its text", async () => {
  const his = fresh();
  await list(his.r, [app("TextEdit"), type("x")]);
  his.mac.ownerClicks(100);
  await his.r.rig.advance(6_000);
  await stays(his, 'Left open: "Untitled" in TextEdit, the owner or another agent may have used it.');

  const unwatched = fresh();
  await list(unwatched.r, [app("TextEdit"), type("x")]);
  unwatched.r.rig.skip(3 * MIN);
  unwatched.mac.raise(7);
  await stays(unwatched);
});

test("in a program that ran before, the owner's other windows do not matter, and stay", async () => {
  const { r, mac } = start(NOTES, { id: 5, pid: 10, title: "Letter", text: "his" });
  r.rig.running = ["com.apple.TextEdit"];
  await list(r, [app("TextEdit"), key("cmd+n"), type("x")]);
  expect(await close(r)).toEqual(CLOSED);
  expect(mac.ids()).toEqual([6, 5]);
});

/** The program runs without a window, and bringing it to the front makes an empty one (100). */
function bare(name = "TextEdit", bundleId = "com.apple.TextEdit", pid = 10, made: { title: string; tabs?: string[]; text?: string } = { title: "Untitled" }) {
  // The window that is there before is of another program.
  const { r, mac } = start(pid === 1 ? NOTES : MAIL), open = r.deps.openApp!;
  r.rig.running = [bundleId];
  r.deps.openApp = async (path) => {
    if (path === name) mac.open({ pid, ...made });
    await open(path);
  };
  return { r, mac };
}
const menuNew = { do: "act", act: { verb: "choose", path: ["File", "New"] } };

test("an empty window that came when a running program was brought to the front is closed with its text", async () => {
  for (const before of [[menuNew], []]) {
    const { r, mac } = bare();
    await list(r, [app("TextEdit"), ...before, type("uji")]);
    expect(await r.broker.agent({ agent: A, do: "release" })).toEqual({ ok: true, tidied: [HINT] });
    expect(await close(r)).toEqual(CLOSED);
    expect(mac.ids()).toEqual([7]);
    expect(mac.sent).toEqual(["type 100", "close 100", "click 100"]);
    expect(reads(r)).toBe(1);
  }
});

test("such a window stays when it was not seen to be empty", async () => {
  const cases: Record<string, [made: { title: string; text?: string }, set: (r: Rig) => void]> = {
    "holds text": [{ title: "Untitled" }, (r) => (r.rig.on.read = () => ({ text: "his" }))],
    // Its text reads "" here, so only the "Edited" in its title speaks against it.
    "says Edited": [{ title: "Untitled", text: "his" }, (r) => (r.rig.on.read = () => ({ text: "" }))],
    partly: [{ title: "Untitled" }, (r) => {
      const look = r.rig.on.see!;
      r.rig.on.see = async (f) => ({ ...(await look(f)), partly: true });
    }],
    "no look": [{ title: "Untitled" }, (r) => { // the first one only: the step looks too
      const works = r.rig.on.see!;
      r.rig.on.see = () => (r.rig.on.see = works, Promise.reject(new HelperError("not-found", "Not there.")));
    }],
  };
  for (const [what, [made, set]] of Object.entries(cases)) {
    const d = bare("TextEdit", "com.apple.TextEdit", 10, made), { see: look } = d.r.rig.on;
    set(d.r);
    await list(d.r, [app("TextEdit"), type("x")]);
    const calls = d.r.rig.calls.map((c) => c.m);
    expect([what, calls.slice(0, calls.indexOf("act")).includes("see")]).toEqual([what, true]);
    d.r.rig.on.see = look;
    await stays(d);
  }
});

test("such a window of another program is not looked at, and stays", async () => {
  const d = bare("Mail", "com.apple.mail", 1);
  await list(d.r, [app("Mail"), type("x")]);
  expect(reads(d.r)).toBe(0);
  await stays(d, 'Left open: "Untitled" in Mail. It may also hold text of the owner, so nothing in it is dropped.');
});

test("such a window stays after a new tab, the owner's hand, or another agent", async () => {
  const tab = bare("TextEdit", "com.apple.TextEdit", 10, { title: "", tabs: ["Untitled"] });
  tab.mac.asks = true;
  await list(tab.r, [app("TextEdit"), type("x"), key("cmd+t"), type("y")]);
  expect(reads(tab.r)).toBe(1);
  expect(JSON.stringify(await close(tab.r))).toContain("It may also hold text of the owner");
  expect([tab.mac.ids(), clicks(tab.mac.sent)]).toEqual([[100, 7], []]);

  const used = 'Left open: "Untitled" in TextEdit, the owner or another agent may have used it.';
  const his = bare();
  await list(his.r, [app("TextEdit"), type("x")]);
  his.mac.ownerClicks(100);
  await his.r.rig.advance(6_000);
  expect(reads(his.r)).toBe(1);
  await stays(his, used);

  const other = bare();
  await list(other.r, [app("TextEdit"), type("x")]);
  await other.r.rig.advance(121_000); // A is idle, so B gets the Mac
  await list(other.r, [type("from B")], B);
  await other.r.broker.agent({ agent: B, do: "release" });
  expect(reads(other.r)).toBe(1);
  await stays(other, used);
});

test("a second text area in such a window when it is closed: the question is taken back", async () => {
  const d = bare();
  await list(d.r, [app("TextEdit"), type("x")]);
  const look = d.r.rig.on.see!;
  d.r.rig.on.see = async (f) => {
    const { snap } = (await look(f)) as unknown as { snap: Snap };
    return { snap: { ...snap, nodes: [...snap.nodes, { ...AREA, ref: 901 }] } };
  };
  await stays(d, 'Left open: "Untitled" in TextEdit.');
  expect(d.mac.sent.at(-1)).toBe("cancel 100");
});

test("a window of the owner that only came to the front is never closed", async () => {
  const { r, mac } = start(MAIL, { id: 5, pid: 10, title: "Untitled" });
  r.rig.running = ["com.apple.TextEdit"];
  await list(r, [app("TextEdit"), type("x")]);
  expect(await close(r)).toEqual({ ok: true });
  expect([mac.ids(), mac.sent, reads(r)]).toEqual([[5, 7], ["type 5"], 0]);
});
