// C1: a long answer he has not read stands at its first line; following, short answers and his own scrolling stay as they were.
import { describe, expect, test } from "bun:test";
import { join } from "node:path";
import { ANSWER_MARGIN_PX, standAt } from "../src/web/lib/stick.bottom.ts";
import { answerFor, readAnswer, saveAnswerRead } from "../src/web/lib/chat.read.ts";

const scene = async (name: string) => {
  const p = Bun.spawn([process.execPath, join(import.meta.dir, "fixtures", "stick.answer.probe.ts"), name], { stdout: "pipe", stderr: "inherit" });
  return JSON.parse((await new Response(p.stdout).text()).trim().split("\n").at(-1)!) as { top: number; end: number; atBottom: boolean; reading: boolean; unseen: number };
};

describe("where the view stands when an answer lands", () => {
  test("long and unread: at its first line, and the answer he is on does not count as missed", async () => {
    expect(await scene("long")).toEqual({ top: 1000 - ANSWER_MARGIN_PX, end: 1500, atBottom: false, reading: true, unseen: 0 });
  });
  test("short, or already read: at the end", async () => {
    expect(await scene("short")).toMatchObject({ top: 800, end: 800, atBottom: true, reading: false });
    expect(await scene("read")).toMatchObject({ top: 1500, end: 1500, atBottom: true, reading: false });
  });
  test("an answer that gets its real height only once drawn still opens at its first line", async () => {
    expect(await scene("grows")).toMatchObject({ top: 1000 - ANSWER_MARGIN_PX, atBottom: false, reading: true });
  });
  test("never fights him: scrolled up before, or scrolling on the answer, the view stays where he put it", async () => {
    expect(await scene("scrolledUp")).toMatchObject({ top: 100, atBottom: false, reading: false });
    expect(await scene("hisScroll")).toMatchObject({ top: 1200, atBottom: false });
  });
  test("a running answer is followed at the bottom, also after a short one", async () => {
    expect(await scene("nextTurn")).toMatchObject({ top: 2800, end: 2800, atBottom: true });
    expect(await scene("follow")).toMatchObject({ top: 2000, end: 2000, atBottom: true, reading: false });
  });
  test("Jump to end goes to the end and is done", async () => {
    expect(await scene("jump")).toMatchObject({ top: 1500, atBottom: true, reading: false });
  });
});

test("standAt: only when the first line would be above the view at the end", () => {
  const m = { scrollHeight: 2000, scrollTop: 0, clientHeight: 400 };
  expect(standAt(m, 1000)).toBe(1000 - ANSWER_MARGIN_PX);
  expect(standAt(m, 1700)).toBeNull();
  expect(standAt(m, 5)).toBe(0);
});

describe("which answer counts", () => {
  const msg = (id: string, role: string, text: string) => ({ id, role, text });
  test("the last thing said, by Claude, in words, with nothing running", () => {
    expect(answerFor([msg("q", "user", "hi"), msg("a", "assistant", "yes")], [], false)?.id).toBe("a");
    expect(answerFor([msg("q", "user", "hi"), msg("a", "assistant", "yes")], [], true)).toBeNull();
    expect(answerFor([msg("a", "assistant", "yes"), msg("q", "user", "more")], [], false)).toBeNull();
    expect(answerFor([msg("a", "assistant", "")], [], false)).toBeNull();
    expect(answerFor([], [msg("old", "assistant", "from before")], false)?.id).toBe("old");
    expect(answerFor([], [], false)).toBeNull();
  });
  test("one answer has one mark, live and from the transcript, and it does not hold the text", () => {
    const live = answerFor([msg("msg_1", "assistant", "All done.")], [], false)!.mark;
    expect(answerFor([], [msg("uuid-9", "assistant", "All done.")], false)!.mark).toBe(live);
    expect(answerFor([msg("msg_1", "assistant", "All done!")], [], false)!.mark).not.toBe(live);
    expect(live).not.toContain("done");
  });
  test("read is remembered per chat; blocked storage reads as unread", () => {
    const m = new Map<string, string>();
    const store = { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v) };
    expect(readAnswer("c1", store)).toBeNull();
    saveAnswerRead("c1", "a", store);
    expect(readAnswer("c1", store)).toBe("a");
    expect(readAnswer("c2", store)).toBeNull();
    const blocked = { getItem: () => { throw new Error("blocked"); }, setItem: () => { throw new Error("blocked"); } };
    expect(readAnswer("c1", blocked)).toBeNull();
    expect(() => saveAnswerRead("c1", "a", blocked)).not.toThrow();
  });
});
