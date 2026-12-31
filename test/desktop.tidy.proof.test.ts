import { expect, test } from "bun:test";
import { HelperError } from "../src/desktop/desktop.client.ts";
import type { ActResult, Agent, Step } from "../src/desktop/desktop.types.ts";
import { A, act, B, desk, makeRig, MIN, type Rig, see, type Win } from "./desktop.rig.ts";
import { useTempHome } from "./test.home.ts";

// `release --close` drops text only when everything speaks for it: the agent's own step made the window, only that agent typed in it, and
// the owner's hand was watched since then. The rest of closing is in desktop.tidy.test.ts.

useTempHome();

const NOTES: Win = { id: 6, pid: 10, title: "Notes" };
const MAIL: Win = { id: 7, pid: 1, title: "Inbox" };
const SAFARI: Win = { id: 8, pid: 20, title: "", tabs: ["News"] };
const start = (...wins: Win[]) => {
  const r = makeRig();
  return { r, mac: desk(r, wins.map((w) => ({ ...w, ...(w.tabs ? { tabs: [...w.tabs] } : {}) }))) };
};
const key = (keys: string) => ({ do: "act", act: { verb: "key", keys } }) as const;
const type = (text: string) => ({ do: "act", act: { verb: "type", text } }) as const;
const to = (title: string) => ({ do: "front", place: { at: "window", title } }) as const;
const app = (name: string) => ({ do: "app", name }) as const;
async function list(r: Rig, steps: object[], agent: Agent = A) {
  const got = await r.broker.agent({ agent, do: "run", steps: steps.map((s, i) => ({ line: i + 1, text: "", ...s }) as Step) });
  if (!got.ok || !got.run) throw new Error(JSON.stringify(got));
  expect(got.run.stop).toBeUndefined();
  return got.run.done;
}
const close = (r: Rig, agent: Agent = A): Promise<ActResult> => r.broker.agent({ agent, do: "release", close: true });
const CLOSED: ActResult = { ok: true, tidied: ["Closed 1 window you had opened."] };

test("the good case: made by its own step, typed, never touched: closed and the text dropped, without a question", async () => {
  const { r, mac } = start(NOTES);
  await list(r, [key("cmd+n"), type("a test")]);
  await r.rig.advance(MIN);
  expect(await close(r)).toEqual(CLOSED);
  expect(mac.ids()).toEqual([6]);
  expect(mac.sent.slice(2)).toEqual(["close 100", "click 100"]);
  expect(r.rig.audits.filter((a) => a.decision === "ask")).toEqual([]);
});

test("while an agent thinks, the watch on the owner's hand is kept on for 10 minutes at most", async () => {
  const { r, mac } = start(NOTES);
  await list(r, [key("cmd+n"), type("a test")]);
  const before = r.rig.count("settle");
  await r.rig.advance(5 * MIN);
  const kept = r.rig.count("settle") - before;
  expect(kept).toBeGreaterThanOrEqual(4);
  expect(kept).toBeLessThanOrEqual(5);
  expect(r.rig.last("settle")).toEqual({ fills: true });
  expect(r.broker.view().user).toBeNull(); // another agent may work meanwhile
  expect(await close(r)).toEqual(CLOSED);
  expect(mac.ids()).toEqual([6]);

  const late = start(NOTES);
  await list(late.r, [key("cmd+n"), type("a test")]);
  await late.r.rig.advance(11 * MIN);
  const total = late.r.rig.count("settle");
  await late.r.rig.advance(5 * MIN);
  expect(late.r.rig.count("settle")).toBe(total);
  await close(late.r);
  expect(late.mac.ids()).toEqual([100, 6]);
});

test("nothing recorded, no request between the lists", async () => {
  const { r } = start(NOTES);
  await list(r, [key("cmd+l")]);
  const before = r.rig.calls.length;
  await r.rig.advance(110_000);
  expect(r.rig.calls.slice(before)).toEqual([]);
});

test("the owner's hand was not watched for three minutes: the text stays, whatever came to the front since", async () => {
  // The helper refuses, so the watch ends; or nothing ran here at all, so not even a look between tells of it.
  for (const how of ["refused", "asleep"]) {
    const { r, mac } = start(NOTES, MAIL);
    await list(r, [key("cmd+n"), type("a test")]);
    r.rig.on.settle = () => Promise.reject(new HelperError("permission", "no brake"));
    if (how === "asleep") r.rig.skip(3 * MIN);
    else await r.rig.advance(3 * MIN);
    mac.wins[0]!.text = "a test, and what the owner wrote";
    mac.raise(7);
    delete r.rig.on.settle;
    const got = await close(r);
    expect(mac.ids()).toEqual([7, 100, 6]);
    expect(mac.wins[1]!.text).toContain("the owner");
    expect(mac.sent.filter((s) => s.startsWith("click"))).toEqual([]);
    expect(got).toMatchObject({ ok: true, tidied: [expect.stringMatching(/^Left open: "Untitled" in TextEdit/)] });
  }
});

test("a new list after an unwatched time does not make up for it", async () => {
  const { r, mac } = start(NOTES);
  await list(r, [key("cmd+n"), type("a test")]);
  r.rig.skip(3 * MIN);
  await list(r, [type(" more")]);
  await close(r);
  expect(mac.ids()).toEqual([100, 6]);
  expect(mac.sent.at(-1)).toBe("esc 100");
});

test("a lost connection ends the watch", async () => {
  const { r, mac } = start(NOTES);
  await list(r, [key("cmd+n"), type("a test")]);
  r.rig.die();
  await close(r);
  expect(mac.ids()).toEqual([100, 6]);
  expect(mac.sent.filter((s) => s.startsWith("click"))).toEqual([]);
});

test("the window a program starts with is never used as a new one, nor its text dropped", async () => {
  const { r, mac } = start(MAIL);
  mac.starts = [{ title: "Untitled" }]; // it may hold what the owner never saved
  await list(r, [app("TextEdit"), key("cmd+n"), type("x")]);
  expect(mac.ids()).toEqual([101, 100, 7]);
  mac.wins.find((w) => w.id === 100)!.text = "the owner's";
  const got = await close(r);
  expect(mac.ids()).toEqual([100, 7]);
  expect(mac.sent.filter((s) => s.startsWith("click"))).toEqual(["click 101"]);
  expect(got).toMatchObject({ tidied: ["Closed 1 window you had opened.", expect.stringMatching(/^Left open: /)] });

  const typed = start(MAIL);
  typed.mac.starts = [{ title: "Untitled" }];
  await list(typed.r, [app("TextEdit"), type("x")]);
  await close(typed.r);
  expect(typed.mac.ids()).toEqual([100, 7]);
  expect(typed.mac.sent).not.toContain("click 100");
});

/** TextEdit is started and shows one window; its first cmd+n gives the owner's draft (101), and the window it really makes comes later. */
function lateDraft() {
  const { r, mac } = start(MAIL);
  mac.starts = [{ title: "Untitled" }];
  const press = r.rig.on.act!;
  let drafts = 0, onType = () => {};
  r.rig.on.act = (f) => {
    const got = press(f), a = f.act as { verb: string; keys?: string };
    if (a.keys === "cmd+n" && !drafts++) mac.wins[0]!.text = "the owner's draft";
    if (a.verb === "type") onType();
    return got;
  };
  return { r, mac, real: () => mac.open({ pid: 10, title: "Untitled" }), onType: (f: () => void) => void (onType = f) };
}

test("a program just started: what the agent opened and typed is dropped, one window or two", async () => {
  for (const [more, ids] of [[[], [101, 100, 7]], [[key("cmd+n"), type("two")], [102, 101, 100, 7]]] as const) {
    const { r, mac } = start(MAIL);
    mac.starts = [{ title: "Untitled" }];
    await list(r, [app("TextEdit"), key("cmd+n"), type("one"), ...more]);
    expect(mac.ids()).toEqual([...ids]);
    expect(await close(r)).toEqual({ ok: true, tidied: [`Closed ${ids.length - 1} windows you had opened.`] });
    expect(mac.ids()).toEqual([7]);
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

test("a clock that was set back proves no watch", async () => {
  for (const back of [60 * MIN, 1_000]) {
    const { r, mac } = start(NOTES);
    await list(r, [key("cmd+n"), type("a test")]);
    r.rig.skip(-back);
    await close(r);
    expect(mac.ids()).toEqual([100, 6]);
    expect(mac.sent.filter((s) => s.startsWith("click"))).toEqual([]);
  }
});

test("a window that turned up beside the agent's step is never dropped with text", async () => {
  for (const both of [false, true]) {
    const { r, mac } = start(NOTES);
    const press = r.rig.on.act!;
    // Without a step that opens one, or two at once: nobody can say which is the agent's.
    r.rig.on.act = (f) => {
      const got = press(f), a = f.act as { keys?: string };
      if (a.keys === (both ? "cmd+n" : "cmd+l")) mac.open({ pid: 10, title: "Untitled" });
      return got;
    };
    await list(r, [key(both ? "cmd+n" : "cmd+l"), type("a test")]);
    await close(r);
    expect(mac.wins.filter((w) => w.text)).toHaveLength(1);
    expect(mac.sent.filter((s) => s.startsWith("click"))).toEqual([]);
  }
});

test("another agent worked in the window: neither release closes it", async () => {
  for (const how of ["list", "single"]) {
    const { r, mac } = start(NOTES);
    await list(r, [key("cmd+n"), type("from A")]);
    await r.rig.advance(121_000); // A is idle, so B gets the Mac
    if (how === "list") await list(r, [type("from B")], B);
    else expect((await act(r, { verb: "type", snap: await see(r, B), text: "from B" }, B)).ok).toBe(true);
    await r.broker.agent({ agent: B, do: "release" });
    const got = await close(r);
    expect(got).toEqual({ ok: true, tidied: ['Left open: "Untitled" in TextEdit, the owner or another agent may have used it.'] });
    expect(await close(r, B)).toEqual({ ok: true });
    expect(mac.ids()).toEqual([100, 6]);
    expect(mac.sent).toHaveLength(3);
  }
});

test("a program the agent started stays when all its windows are closed", async () => {
  const { r, mac } = start(MAIL);
  mac.starts = [{ title: "", tabs: ["Start Page"] }];
  const kill = process.kill, killed: unknown[] = [];
  process.kill = ((...a: unknown[]) => killed.push(a)) as never;
  try {
    await list(r, [app("Safari"), to("Inbox")]);
    expect(await close(r)).toEqual(CLOSED);
  } finally {
    process.kill = kill;
  }
  expect([mac.ids(), killed, "endApp" in r.deps]).toEqual([[7], [], false]);
});

test("a question that is not surely the one about saving gets esc", async () => {
  const save = ["Delete", "Cancel", "Save"];
  const cases: [buttons: string[], page: string[], drops: boolean][] = [
    [["Löschen", "Abbrechen", "Sichern"], ["Delete"], false],
    [["Löschen", "Abbrechen", "Sichern"], save, false],
    [save, ["Delete"], false],
    [save, ["Cancel"], false],
    [["Delete", "Cancel"], [], false],
    [["Delete", "Save"], [], false],
    [["Don’t Save", "Cancel", "Save…"], ["Send"], true],
    [["Hapus", "Batal", "Simpan…"], [], true],
  ];
  for (const [buttons, page, drops] of cases) {
    const { r, mac } = start(NOTES);
    await list(r, [key("cmd+n"), type("a test")]);
    Object.assign(mac, { buttons, page });
    await close(r);
    expect(mac.ids()).toEqual(drops ? [6] : [100, 6]);
    expect(mac.sent.at(-1)).toBe(drops ? "click 100" : "esc 100");
    expect(mac.sent.filter((s) => s.startsWith("click"))).toHaveLength(drops ? 1 : 0);
  }
});

test("a look that did not read the whole window proves nothing", async () => {
  const { r, mac } = start(NOTES);
  await list(r, [key("cmd+n"), type("a test")]);
  const look = r.rig.on.see!;
  r.rig.on.see = async (f) => ({ ...(await look(f)), partly: true });
  await close(r);
  expect(mac.ids()).toEqual([100, 6]);
  expect(mac.sent.at(-1)).toBe("esc 100");
});

test("a pop-up that becomes the main window after the click on the tab gets no cmd+w", async () => {
  const { r, mac } = start(SAFARI);
  await list(r, [key("cmd+t"), type("youtube.com"), key("enter")]);
  mac.wins[0]!.on = 0; // another tab is in front, so the agent's is clicked first
  const press = r.rig.on.act!;
  r.rig.on.act = (f) => {
    const got = press(f);
    if ((f.act as { verb: string }).verb === "click" && mac.wins.length === 1) mac.open({ pid: 20, title: "", tabs: ["Bank"] });
    return got;
  };
  await close(r);
  expect(mac.sent.filter((s) => s.startsWith("cmd+w"))).toEqual([]);
  expect(mac.wins.map((w) => w.tabs)).toEqual([["Bank"], ["News", "YouTube"]]);
});
