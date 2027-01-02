import { expect, test } from "bun:test";
import { drainAlerts } from "../src/alerts/alerts.queue.ts";
import { readSvg, runDesktop } from "../src/commands/desktop.command.ts";
import type { AgentCall } from "../src/desktop/desktop.types.ts";
import { realBrokerDeps } from "../src/server/desktop.deps.ts";
import { leftNote, undecidedText } from "../src/server/desktop.say.ts";
import { ALERT_TEXT_MAX } from "../src/verify/verify.types.ts";
import { A, B, MIN, type Rig, see, why } from "./desktop.rig.ts";
import { asking, key, list, MAIL, NOTES, start, to, type, UNDECIDED } from "./desktop.tidy.rig.ts";
import { useTempHome } from "./test.home.ts";

// The agent decides what becomes of the text it typed (docs/plans/asked-for-it-t2812.md, part C): the real command on the real broker with a
// fake Mac. 100 is the window the agent opens, 6 the owner's.

useTempHome();

const ASKS = ("tidied" in UNDECIDED && UNDECIDED.tidied?.[0]) || "";
const NOTE = { id: A.id, text: 'You left 1 window open on the Mac with text you typed: "Untitled" in TextEdit. Close it (release --close) or say that the owner asked for it (release --keep).' };
const HIS = 'Released.\nLeft open: "Untitled" in TextEdit, the owner or another agent may have used it.';

/** `claude-manager desktop release …` of this agent: its exit code and what it prints. */
async function release(r: Rig, ...flags: string[]): Promise<[number, string]> {
  const out: string[] = [];
  const code = await runDesktop(["release", ...flags], {
    api: () => async (_method, _path, body) => ({ status: 200, body: await r.broker.agent({ ...(body as AgentCall), agent: A }) }),
    caller: { agent: true, id: A.id, by: `manager:${A.id}` }, out: (s) => out.push(s), err: (s) => out.push(s),
    sleep: async () => {}, now: () => 0, stdin: async () => "", readSvg,
  });
  return [code, out.join("\n")];
}
/** A trial of the agent, behind the owner's window unless it stays in front. */
async function trial(inFront = false) {
  const { r, mac } = start(NOTES);
  await list(r, [key("cmd+n"), type("a trial"), ...(inFront ? [] : [to("Notes")])]);
  return { r, mac };
}

test("1, 2: a plain release asks with exit code 1 and frees the Mac; --close then closes it with its text", async () => {
  for (const inFront of [false, true]) {
    const { r, mac } = await trial(inFront);
    expect(await release(r)).toEqual([1, ASKS]);
    expect(r.broker.view().user).toBeNull();
    expect(mac.ids()).toContain(100);
    await see(r, B); // the next agent gets the Mac at once
    expect(await release(r)).toEqual([1, ASKS]); // also while another one works
    expect(r.broker.view().user?.name).toBe("Beta");
    await r.broker.agent({ agent: B, do: "release" });
    expect(await release(r, "--close")).toEqual([0, "Released.\nClosed 1 window you had opened."]);
    expect([mac.ids(), asking(r, 100)]).toEqual([[6], false]);
    await r.rig.advance(25 * MIN);
    expect(r.rig.notes).toEqual([]);
  }
});

const LETTER = 'Left open: "Untitled" in TextEdit, with text you typed before your last release. If the owner does not want it, close it by itself.';

test("--close after a later trial leaves the letter that an earlier release named, and names it once", async () => {
  const { r, mac } = await trial();
  expect(await release(r)).toEqual([1, ASKS]);
  await list(r, [key("cmd+n"), type("another trial"), to("Notes")]);
  expect(mac.ids()).toHaveLength(3);
  expect(await release(r, "--close")).toEqual([0, `Released.\nClosed 1 window you had opened.\n${LETTER}`]);
  expect(mac.wins.map((w) => [w.id, w.text])).toContainEqual([100, "a trial"]);
  expect([mac.ids(), asking(r, 100)]).toEqual([[6, 100], false]);
  for (const flags of [[], ["--close"], []]) expect(await release(r, ...flags)).toEqual([0, "Released."]);
  await r.rig.advance(25 * MIN);
  expect([mac.ids(), r.rig.notes]).toEqual([[6, 100], []]);
});

test("a release that names both again lets --close close both; a look in between is no step", async () => {
  const { r, mac } = await trial();
  await release(r);
  await list(r, [key("cmd+n"), type("another trial"), to("Notes")]);
  expect((await release(r))[0]).toBe(1);
  await see(r);
  expect(await release(r, "--close")).toEqual([0, "Released.\nClosed 2 windows you had opened."]);
  expect(mac.ids()).toEqual([6]);
});

test("--close closes what no release named: at once, and after the reminder of 10 minutes", async () => {
  for (const wait of [0, 11]) {
    const { r, mac } = await trial();
    await r.rig.advance(wait * MIN);
    expect(r.rig.notes).toEqual(wait ? [NOTE] : []);
    const [code, said] = await release(r, "--close");
    expect([code, said, mac.ids()]).toEqual([0, "Released.\nClosed 1 window you had opened.", [6]]);
  }
});

test("an empty window of earlier work is closed by --close", async () => {
  const { r, mac } = start(NOTES);
  await list(r, [key("cmd+n")]);
  expect((await release(r))[0]).toBe(0); // in front: it stays
  expect(mac.ids()).toContain(100);
  await list(r, [to("Notes"), key("cmd+l")]);
  expect(await release(r, "--close")).toEqual([0, "Released.\nClosed 1 window you had opened."]);
  expect(mac.ids()).toEqual([6]);
});

test("3: --keep leaves it, and nothing more is said about it", async () => {
  for (const first of [false, true]) {
    const { r, mac } = await trial();
    if (first) expect((await release(r))[0]).toBe(1);
    expect(await release(r, "--keep")).toEqual([0, "Released."]);
    await r.rig.advance(25 * MIN);
    expect(await release(r)).toEqual([0, "Released."]);
    expect(await release(r, "--close")).toEqual([0, "Released."]);
    expect([mac.ids(), r.rig.notes, r.broker.view().user]).toEqual([[6, 100], [], null]);
  }
});

test("--keep and --close together, or --keep elsewhere, are a usage error and nothing is sent", async () => {
  const { r, mac } = await trial();
  const before = r.rig.calls.length;
  await expect(release(r, "--keep", "--close")).rejects.toThrow("--keep and --close do not go together");
  const io = { api: () => { throw new Error("sent"); } } as unknown as Parameters<typeof runDesktop>[1];
  await expect(runDesktop(["see", "--keep"], { ...io, caller: { agent: true, id: "x", by: "manager:x" } })).rejects.toThrow("--keep works with release only");
  expect([r.rig.calls.length, mac.ids()]).toEqual([before, [6, 100]]);
});

test("4: without typed text a plain release closes it", async () => {
  const { r, mac } = start(NOTES);
  await list(r, [key("cmd+n"), to("Notes")]);
  expect(await release(r)).toEqual([0, "Released.\nClosed 1 window you had opened."]);
  expect(mac.ids()).toEqual([6]);
});

test("5: a window the owner clicked is his, before a release and between the release and the note", async () => {
  for (const first of [false, true]) {
    const { r, mac } = await trial();
    if (first) expect((await release(r))[0]).toBe(1);
    mac.ownerClicks(100);
    await r.rig.advance(6_000);
    expect(await release(r)).toEqual([0, first ? "Released." : HIS]);
    await r.rig.advance(25 * MIN);
    expect([mac.ids(), r.rig.notes]).toEqual([[100, 6], []]);
    expect(await release(r, "--close")).toEqual([0, HIS]);
    expect(mac.ids()).toEqual([100, 6]);
  }
});

test("6: without a release the empty one is closed after 10 minutes, and one note tells of the one with text", async () => {
  const { r, mac } = start(NOTES, MAIL);
  await list(r, [key("cmd+n"), type("a trial"), to("Notes"), key("cmd+n"), to("Notes")]);
  expect(mac.ids()).toHaveLength(4);
  await r.rig.advance(9 * MIN);
  expect([mac.ids().length, r.rig.notes]).toEqual([4, []]);
  await r.rig.advance(2 * MIN);
  expect([mac.ids(), r.rig.notes]).toEqual([[6, 100, 7], [NOTE]]);
  await r.rig.advance(60 * MIN);
  expect(r.rig.notes).toEqual([NOTE]);
  expect(await release(r)).toEqual([1, ASKS]); // still known
  await r.rig.advance(25 * MIN);
  expect(r.rig.notes).toEqual([NOTE]);
});

test("after a plain release nobody acted on, the note comes 10 minutes later, also for a window in front and while another agent works", async () => {
  for (const other of [false, true]) {
    const { r } = await trial(true);
    await r.rig.advance(5 * MIN);
    expect((await release(r))[0]).toBe(1);
    await r.rig.advance(9 * MIN);
    expect(r.rig.notes).toEqual([]);
    if (other) await r.broker.agent({ agent: B, do: "see", image: true, behind: "Mail" });
    await r.rig.advance(2 * MIN);
    expect(r.rig.notes).toEqual([NOTE]);
  }
});

test("a note that cannot be written is tried again, and comes once", async () => {
  const { r } = await trial();
  const { tell } = r.deps, saved = console.error, logged: string[] = [];
  let fails = 2;
  r.deps.tell = (id, text) => {
    if (fails-- > 0) throw new Error("disk full");
    tell(id, text);
  };
  console.error = (...a: unknown[]) => void logged.push(a.join(" "));
  try {
    await r.rig.advance(25 * MIN);
  } finally {
    console.error = saved;
  }
  expect(r.rig.notes).toEqual([NOTE]);
  expect(logged).toEqual(Array(2).fill("desktop: tell agent-a what it left open: disk full"));
});

test("7: half an hour later --close still knows it; it asks about saving, so it stays and is named", async () => {
  for (const first of [false, true]) {
    const { r, mac } = await trial();
    if (first) await release(r);
    await r.rig.advance(30 * MIN);
    expect(await release(r, "--close")).toEqual([0, 'Released.\nLeft open: "Untitled" in TextEdit. It may also hold text of the owner, so nothing in it is dropped.']);
    expect([mac.ids(), mac.wins.find((w) => w.id === 100)?.text, asking(r, 100)]).toEqual([[6, 100], "a trial", false]);
    expect(mac.sent.slice(-2)).toEqual(["close 100", "cancel 100"]);
    expect(await release(r)).toEqual([0, "Released."]); // it was decided
    await r.rig.advance(25 * MIN);
    expect(r.rig.notes).toHaveLength(1);
    await list(r, [to("Untitled — Edited"), type("more"), to("Notes")]);
    expect(await release(r)).toEqual([1, ASKS]); // new text, a new decision
  }
});

test("8: nothing is asked or noted of what the owner ordered by voice", async () => {
  const { r, mac } = start(NOTES), voice = { id: "quick-voice", name: "Voice" };
  await list(r, [key("cmd+n"), type("a letter"), to("Notes")], voice);
  expect(await r.broker.agent({ agent: voice, do: "release" })).toEqual({ ok: true });
  await r.rig.advance(25 * MIN);
  expect([mac.ids(), r.rig.notes]).toEqual([[6, 100], []]);
});

test("9: after a Stop or turned off everything is forgotten", async () => {
  for (const off of [false, true]) {
    const { r, mac } = await trial();
    expect((await release(r))[0]).toBe(1);
    if (off) await r.broker.disable();
    else r.broker.stop();
    await r.rig.advance(25 * MIN);
    expect([mac.ids(), r.rig.notes]).toEqual([[6, 100], []]);
    const again = await r.broker.agent({ agent: A, do: "release" });
    if (off) expect(why(again)).toBe("off");
    else expect(again).toEqual({ ok: true });
  }
});

test("10: a window somebody closed meanwhile is not named", async () => {
  for (const first of [false, true]) {
    const { r, mac } = await trial();
    if (first) expect((await release(r))[0]).toBe(1);
    mac.wins = mac.wins.filter((w) => w.id !== 100);
    expect(await release(r)).toEqual([0, "Released."]);
    await r.rig.advance(25 * MIN);
    expect(r.rig.notes).toEqual([]);
  }
});

test("the sentences for more than one, and a note that fits the queue with every name too long", () => {
  const two = ["Untitled", "Untitled 2"].map((t) => ({ name: `"${t}"`, kind: "window" as const, app: "TextEdit" }));
  expect(undecidedText(two)).toBe('Released, but 2 windows still hold text you typed: "Untitled" in TextEdit, "Untitled 2" in TextEdit. Was it a trial? claude-manager desktop release --close. Did the owner ask for it? claude-manager desktop release --keep.');
  expect(leftNote(two)).toBe('You left 2 windows open on the Mac with text you typed: "Untitled" in TextEdit, "Untitled 2" in TextEdit. Close them (release --close) or say that the owner asked for them (release --keep).');
  const many = Array.from({ length: 30 }, () => ({ name: `"${"x".repeat(80)}"`, kind: "window" as const, app: "A program with a long name" }));
  for (const all of [many, many.slice(0, 1), [...two, ...many]]) expect(leftNote(all).length).toBeLessThanOrEqual(ALERT_TEXT_MAX);
  expect(leftNote(many)).toContain("and 29 more. Close them (release --close)");
  expect(leftNote(many)).toEndWith("(release --keep).");
});

test("the real note lands in the queue that the chat's hooks read", () => {
  realBrokerDeps().tell(A.id, NOTE.text);
  expect(drainAlerts(A.id)).toEqual([NOTE.text]);
  expect(drainAlerts(B.id)).toEqual([]);
});
