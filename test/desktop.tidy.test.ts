import { afterEach, beforeEach, expect, test } from "bun:test";
import { badSteps } from "../src/desktop/desktop.gate.ts";
import { HelperError } from "../src/desktop/desktop.client.ts";
import type { ActResult, Agent, Step } from "../src/desktop/desktop.types.ts";
import { A, ask, B, MIN, NEVER, type Rig, see, settle, wait, type Win, why } from "./desktop.rig.ts";
import { asking, escs, start } from "./desktop.tidy.rig.ts";
import { useTempHome } from "./test.home.ts";

// What an agent opened is closed again, on the real broker with a fake Mac. The numbers are the cases of docs/plans/desktop-reuse-tidy-2026-12.md
// and of its brief; 1 to 5, 11, 20, 21 and 26 are in desktop.runs.test.ts; when text may be dropped is in desktop.tidy.proof.test.ts. Beside each window of an agent stands one of the owner with the same program and title: id 5, and it must stay.

useTempHome();
const saved = console.error;
let logged: string[] = [];
beforeEach(() => {
  logged = [];
  console.error = (...a: unknown[]) => void logged.push(a.join(" "));
});
afterEach(() => void (console.error = saved));

const CLOSE = "claude-manager desktop release --close";
const OWN: Win = { id: 5, pid: 10, title: "Untitled" };
const NOTES: Win = { id: 6, pid: 10, title: "Notes" };
const MAIL: Win = { id: 7, pid: 1, title: "Inbox" };
const key = (keys: string) => ({ do: "act", act: { verb: "key", keys } }) as const;
const type = (text: string) => ({ do: "act", act: { verb: "type", text } }) as const;
const to = (title: string) => ({ do: "front", place: { at: "window", title } }) as const;
const app = (name: string) => ({ do: "app", name }) as const;
async function list(r: Rig, steps: object[], agent: Agent = A) {
  const all = steps.map((s, i) => ({ line: i + 1, text: "", ...s }) as Step);
  expect(badSteps(all, undefined, undefined)).toBeNull();
  const got = await r.broker.agent({ agent, do: "run", steps: all });
  if (!got.ok || !got.run) throw new Error(JSON.stringify(got));
  expect(got.run.stop).toBeUndefined();
  return got.run.done;
}
const release = (r: Rig, close = false, agent: Agent = A): Promise<ActResult> => r.broker.agent({ agent, do: "release", ...(close ? { close: true } : {}) });

test("6: two empty windows are closed after the return to the old one; the owner's with the same title stays", async () => {
  const { r, mac } = start(NOTES, OWN, MAIL);
  await list(r, [key("cmd+n"), to("Notes"), key("cmd+n"), to("Notes")]);
  expect(mac.ids()).toHaveLength(5);
  expect(await release(r)).toEqual({ ok: true, tidied: ["Closed 2 windows you had opened."] });
  expect(mac.ids()).toEqual([6, 5, 7]);
  expect(r.broker.view().user).toBeNull();
});

test("7, 25: typed text stays and is told once", async () => {
  const { r, mac } = start(NOTES, OWN);
  await list(r, [key("cmd+n"), type("a test"), to("Notes")]);
  expect(await release(r)).toEqual({ ok: true, tidied: [`Left open: "Untitled" in TextEdit, with text you typed. If it was only a test: ${CLOSE}`] });
  expect(await release(r)).toEqual({ ok: true });
  expect(mac.ids()).toEqual([6, 100, 5]);
  expect(mac.sent).toEqual(["cmd+n 6", "type 100"]);
});

test("8: with --close the typed text is dropped without a question, also after a first release", async () => {
  for (const first of [false, true]) {
    const { r, mac } = start(NOTES, OWN);
    await list(r, [key("cmd+n"), type("a test")]);
    if (first) await release(r);
    expect(await release(r, true)).toEqual({ ok: true, tidied: ["Closed 1 window you had opened."] });
    expect(mac.ids()).toEqual([6, 5]);
    expect(mac.sent.slice(2)).toEqual(["close 100", "click 100"]);
    expect(r.rig.audits.filter((a) => a.decision === "ask")).toEqual([]);
    expect(await release(r, true)).toEqual({ ok: true });
  }
});

test("9: typed, saved and not in front: closed", async () => {
  const { r, mac } = start(NOTES, OWN);
  await list(r, [key("cmd+n"), type("a letter"), key("cmd+s"), to("Notes")]);
  expect(await release(r)).toEqual({ ok: true, tidied: ["Closed 1 window you had opened."] });
  expect(mac.ids()).toEqual([6, 5]);
});

const SAFARI: Win = { id: 8, pid: 20, title: "", tabs: ["News"] };
const youtube = [key("cmd+t"), type("youtube.com"), key("enter")];

test("10: a page in front stays and is told; --close closes that tab and no other", async () => {
  const { r, mac } = start(SAFARI, MAIL);
  await list(r, youtube);
  expect(await release(r)).toEqual({ ok: true, tidied: [`Left open: "YouTube" in Safari, in front. If the owner did not ask for it: ${CLOSE}`] });
  expect(mac.tabs(8)).toEqual(["News", "YouTube"]);
  expect(await release(r, true)).toEqual({ ok: true, tidied: ["Closed 1 tab you had opened."] });
  expect(mac.tabs(8)).toEqual(["News"]);
});

test("a tab behind another program is closed, but not while cmd+w would reach another window of the browser", async () => {
  const { r, mac } = start(SAFARI, { id: 9, pid: 20, title: "", tabs: ["Bank"] }, MAIL);
  await list(r, [...youtube, to("Inbox")]);
  mac.wins = [7, 9, 8].map((id) => mac.wins.find((w) => w.id === id)!);
  expect(await release(r)).toEqual({ ok: true, tidied: ['Left open: "YouTube" in Safari.'] });
  expect([mac.tabs(8), mac.tabs(9)]).toEqual([["News", "YouTube"], ["Bank"]]);
  mac.wins = [7, 8, 9].map((id) => mac.wins.find((w) => w.id === id)!);
  expect(await release(r, true)).toEqual({ ok: true, tidied: ["Closed 1 tab you had opened."] });
  expect([mac.tabs(8), mac.tabs(9)]).toEqual([["News"], ["Bank"]]);
});

test("12: a window the owner clicked stays, also with --close and typed text", async () => {
  for (const close of [false, true]) {
    const { r, mac } = start(NOTES, OWN);
    await list(r, [key("cmd+n"), type("a test"), to("Notes")]);
    mac.ownerClicks(100);
    await r.rig.advance(6_000);
    mac.ownerClicks(6);
    await r.rig.advance(6_000);
    expect(await release(r, close)).toEqual({ ok: true, tidied: ['Left open: "Untitled" in TextEdit, the owner or another agent may have used it.'] });
    expect(mac.ids()).toEqual([6, 100, 5]);
    expect(mac.sent).toHaveLength(2);
  }
});

test("13: a window that asks to save stays, and its question is taken back with its own button", async () => {
  const { r, mac } = start(NOTES, OWN);
  await list(r, [key("cmd+n"), to("Notes")]);
  mac.asks = true;
  expect(await release(r)).toEqual({ ok: true, tidied: ['Left open: "Untitled" in TextEdit.'] });
  expect(mac.ids()).toEqual([6, 100, 5]);
  expect(mac.sent.slice(1).map((s) => s.split(" ")[0])).toEqual(["close", "cancel"]);
  expect([asking(r, 100), escs(r)]).toEqual([false, 0]);
});

test("13: without one Cancel it gets esc, and a question that still stands is told", async () => {
  for (const [buttons, page] of [[["Delete", "Save"], []], [["Delete", "Cancel", "Save"], ["Cancel"]]] as const) {
    const { r, mac } = start(NOTES, OWN);
    await list(r, [key("cmd+n"), to("Notes")]);
    Object.assign(mac, { asks: true, buttons, page });
    expect(await release(r)).toEqual({ ok: true, tidied: ['Left open: "Untitled" in TextEdit. Its question before closing may still be on the screen: look, and cancel it.'] });
    expect([mac.sent.at(-1), asking(r, 100), escs(r)]).toEqual(["close 100", true, 1]);
  }
});

test("13: a question that went away by itself is not told again, one that still stands is", async () => {
  for (const gone of [true, false]) {
    const { r, mac } = start(NOTES, OWN);
    await list(r, [key("cmd+n"), to("Notes")]);
    Object.assign(mac, { asks: true, page: ["Cancel"] });
    expect(JSON.stringify(await release(r))).toContain("cancel it");
    mac.ownerClicks(100);
    if (gone) await r.rig.on.act!({ act: { verb: "key", keys: "esc" } });
    await r.rig.advance(6_000);
    expect(asking(r, 100)).toBe(!gone);
    const line = gone ? ", the owner or another agent may have used it." : ". Its question before closing may still be on the screen: look, and cancel it.";
    expect(await release(r, true)).toEqual({ ok: true, tidied: [`Left open: "Untitled" in TextEdit${line}`] });
  }
});

test("13: a tab whose page asks before it closes stays, and its question is taken back", async () => {
  const { r, mac } = start(SAFARI, MAIL);
  await list(r, [...youtube, to("Inbox")]);
  const { act, see } = r.rig.on, asks = { text: "Leave this page?", buttons: ["Leave", "Cancel"] };
  let open = false;
  r.rig.on.act = (f) => {
    const a = f.act as { verb: string; keys?: string };
    if (a.keys === "cmd+w") return (open = true), { asks };
    if (a.verb === "click" && open) return (open = false), {};
    return act!(f);
  };
  r.rig.on.see = async (f) => (mac.page = open ? asks.buttons : [], see!(f));
  expect(await release(r)).toEqual({ ok: true, tidied: ['Left open: "YouTube" in Safari.'] });
  expect([open, escs(r), mac.tabs(8)]).toEqual([false, 0, ["News", "YouTube"]]);
});

test("14, 15: without a release it is closed after 10 minutes, or 60 s later while another agent works", async () => {
  for (const other of [false, true]) {
    const { r, mac } = start(NOTES, OWN);
    await list(r, [key("cmd+n"), to("Notes")]);
    await r.rig.advance(595_000);
    expect(mac.ids()).toHaveLength(3);
    if (other) await see(r, B);
    await r.rig.advance(10_000);
    expect(mac.ids()).toHaveLength(other ? 3 : 2);
    if (other) expect(r.broker.view().user?.name).toBe("Beta");
    if (other) await release(r, false, B);
    await r.rig.advance(MIN);
    expect(mac.ids()).toEqual([6, 5]);
    expect(r.broker.view().user).toBeNull();
    expect(await release(r)).toEqual({ ok: true });
  }
});

test("16: the empty window of a program the agent started is closed; the program is not named", async () => {
  const { r, mac } = start(MAIL);
  mac.starts = [{ title: "Untitled" }];
  await list(r, [app("TextEdit"), to("Inbox")]);
  expect(await release(r)).toEqual({ ok: true, tidied: ["Closed 1 window you had opened."] });
  expect(mac.ids()).toEqual([7]);
});

test("17: documents a started program brought back stay", async () => {
  const { r, mac } = start(MAIL);
  mac.starts = [{ title: "Letter" }, { title: "Untitled" }];
  await list(r, [app("TextEdit"), to("Inbox")]);
  await release(r);
  expect(mac.wins.map((w) => w.title)).toEqual(["Inbox", "Letter"]);
});

test("18: a Finder window that is not in front is closed, the owner's same one is not", async () => {
  const { r, mac } = start({ id: 5, pid: 30, title: "Recents" }, MAIL);
  await list(r, [key("cmd+n"), to("Inbox")]);
  expect(await release(r)).toEqual({ ok: true, tidied: ["Closed 1 window you had opened."] });
  expect(mac.ids()).toEqual([7, 5]);
});

test("19: of two tabs with the same title none is closed", async () => {
  const { r, mac } = start({ ...SAFARI, tabs: ["News", "YouTube", "youtube"] }, MAIL); // two of the owner: so none is used either
  await list(r, [...youtube, to("Inbox")]);
  for (const close of [false, true]) await release(r, close);
  expect(mac.tabs(8)).toEqual(["News", "YouTube", "youtube", "YouTube"]);
  expect(mac.sent).not.toContain("cmd+w 8");
});

test("22: a release withdraws the agent's question, then closes", async () => {
  const { r, mac } = start(NOTES, OWN);
  await list(r, [key("cmd+n"), to("Notes")]);
  const { probe } = r.rig.on;
  delete r.rig.on.probe;
  await ask(r);
  r.rig.on.probe = probe;
  expect(r.broker.view().ask).not.toBeNull();
  expect(await release(r)).toEqual({ ok: true, tidied: ["Closed 1 window you had opened."] });
  expect(r.broker.view().ask).toBeNull();
  expect(mac.ids()).toEqual([6, 5]);
});

test("23: the owner's hand ends it at once, and what is left is named", async () => {
  const { r, mac } = start(NOTES, OWN);
  await list(r, [key("cmd+n"), to("Notes"), key("cmd+n"), to("Notes")]);
  r.rig.on.settle = () => (r.rig.emit({ ev: "owner" }), {});
  expect(await release(r, true)).toMatchObject({ ok: true, tidied: ["Closed 1 window you had opened.", 'Left open: "Untitled" in TextEdit.'] });
  expect(mac.sent.filter((s) => s.startsWith("close"))).toHaveLength(1);
  expect(mac.ids()).toHaveLength(3);
});

test("24: each release closes only what that agent opened", async () => {
  const { r, mac } = start(NOTES, OWN);
  await list(r, [key("cmd+n"), to("Notes")]);
  await r.rig.advance(121_000); // A is idle, so B gets the Mac
  await list(r, [key("cmd+n"), to("Notes")], B);
  expect(await release(r, true, B)).toEqual({ ok: true, tidied: ["Closed 1 window you had opened."] });
  expect(mac.ids()).toEqual([6, 100, 5]);
  await release(r);
  expect(mac.ids()).toEqual([6, 5]);
});

test("a helper that does not answer keeps the Mac for 8 s at most", async () => {
  const { r, mac } = start(NOTES, OWN);
  await list(r, [key("cmd+n"), to("Notes")]);
  r.rig.on.front = () => NEVER;
  const going = release(r);
  await r.rig.advance(7_000);
  expect(r.broker.view().user?.name).toBe("Alpha");
  await r.rig.advance(1_000);
  expect(await going).toEqual({ ok: true, tidied: ['Left open: "Untitled" in TextEdit.'] });
  expect(r.broker.view().user).toBeNull();
  expect(mac.ids()).toHaveLength(3);
});

test("a lost helper or a Stop fails no release, and no title is written down", async () => {
  const { r, mac } = start(NOTES, OWN);
  await list(r, [key("cmd+n"), to("Notes")]);
  r.rig.on.act = () => Promise.reject(new HelperError("helper", "broken"));
  expect((await release(r)).ok).toBe(true);
  r.broker.stop();
  await settle();
  expect(why(await wait(r))).toBe("stopped");
  expect((await release(r, true)).ok).toBe(true);
  expect(mac.ids()).toHaveLength(3);
  expect(logged.join("\n")).not.toContain("Untitled");
});
