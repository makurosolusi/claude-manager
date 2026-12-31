import { expect, test } from "bun:test";
import { HelperError } from "../src/desktop/desktop.client.ts";
import { act, B, MIN, see, type Win } from "./desktop.rig.ts";
import { app, asking, close, CLOSED, escs, key, list, MAIL, NOTES, start, to, type } from "./desktop.tidy.rig.ts";
import { useTempHome } from "./test.home.ts";

// `release --close` drops text only when everything speaks for it: the agent's own step made the window, only that agent typed in it, and
// the owner's hand was watched since then. For a program just started see desktop.tidy.young.test.ts; the rest of closing is in
// desktop.tidy.test.ts.

useTempHome();

const SAFARI: Win = { id: 8, pid: 20, title: "", tabs: ["News"] };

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
  expect(mac.sent.at(-1)).toBe("cancel 100");
});

test("a lost connection ends the watch", async () => {
  const { r, mac } = start(NOTES);
  await list(r, [key("cmd+n"), type("a test")]);
  r.rig.die();
  await close(r);
  expect(mac.ids()).toEqual([100, 6]);
  expect(mac.sent.filter((s) => s.startsWith("click"))).toEqual([]);
});

test("the window a program starts with is never used as a new one, nor is text dropped that was in it", async () => {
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
  typed.mac.starts = [{ title: "Untitled", text: "the owner's" }];
  await list(typed.r, [app("TextEdit"), type("x")]);
  await close(typed.r);
  expect(typed.mac.ids()).toEqual([100, 7]);
  expect(typed.mac.sent).not.toContain("click 100");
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

test("a window that turned up beside the agent's step is dropped with its text only when it was seen to be empty", async () => {
  for (const both of [false, true]) {
    for (const held of [undefined, "catatan pemilik"]) {
      const { r, mac } = start({ ...NOTES, text: "catatan lain" });
      const press = r.rig.on.act!, turnedUp = both ? 101 : 100;
      // Without a step that opens one, or two at once: nobody can say which is the agent's.
      r.rig.on.act = (f) => {
        const a = f.act as { verb: string; keys?: string; text?: string }, before = mac.wins[0]!.text ?? "";
        const got = press(f);
        if (a.verb === "type") mac.wins[0]!.text = before + a.text; // typed behind what is there, as on a real one
        if (a.keys === (both ? "cmd+n" : "cmd+l")) mac.open({ pid: 10, title: "Untitled", text: held });
        return got;
      };
      await list(r, [key(both ? "cmd+n" : "cmd+l"), type("a test")]);
      await close(r);
      const withText = mac.wins.filter((w) => w.text).map((w) => [w.id, w.text]);
      expect(withText).toEqual([...(held ? [[turnedUp, `${held}a test`]] : []), [6, "catatan lain"]]);
      expect(mac.sent.filter((s) => s.startsWith("click"))).toEqual(held ? [] : [`click ${turnedUp}`]);
    }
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

test("a question that is not surely the one about saving is taken back: with its one Cancel, or else esc", async () => {
  const save = ["Delete", "Cancel", "Save"];
  const cases: [buttons: string[], page: string[], end: "click" | "cancel" | "esc"][] = [
    [["Löschen", "Abbrechen", "Sichern"], ["Delete"], "esc"],
    [["Löschen", "Abbrechen", "Sichern"], save, "esc"], // that Cancel is not in the question
    [save, ["Delete"], "cancel"],
    [save, ["Cancel"], "esc"],
    [["Delete", "Cancel"], [], "cancel"],
    [["Delete", "Save"], [], "esc"],
    [["Don’t Save", "Cancel", "Save…"], ["Send"], "click"],
    [["Hapus", "Batal", "Simpan…"], [], "click"],
  ];
  for (const [buttons, page, end] of cases) {
    const { r, mac } = start(NOTES);
    await list(r, [key("cmd+n"), type("a test")]);
    Object.assign(mac, { buttons, page });
    const got = await close(r);
    expect(mac.ids()).toEqual(end === "click" ? [6] : [100, 6]);
    expect(mac.sent.slice(2)).toEqual(["close 100", ...(end === "esc" ? [] : [`${end} 100`])]);
    expect([escs(r), JSON.stringify(got).includes("may still be on the screen")]).toEqual(end === "esc" ? [1, true] : [0, false]);
  }
});

test("a look that did not read the whole window proves nothing", async () => {
  const { r, mac } = start(NOTES);
  await list(r, [key("cmd+n"), type("a test")]);
  const look = r.rig.on.see!;
  r.rig.on.see = async (f) => ({ ...(await look(f)), partly: true });
  expect(JSON.stringify(await close(r))).toContain("may still be on the screen");
  expect(mac.ids()).toEqual([100, 6]);
  expect([mac.sent.at(-1), escs(r), asking(r, 100)]).toEqual(["close 100", 1, true]);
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
