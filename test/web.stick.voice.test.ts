// T-2748: while a message is read aloud the chat goes along with the voice, until he scrolls; then the view is his.
import { describe, expect, test } from "bun:test";
import { join } from "node:path";

interface Seen { top: number; room: number; atBottom: boolean; unseen: number; moves: string[]; tops?: number[]; under?: number; during?: { top: number; room: number }; away?: number; again?: number; first?: number; before?: number }
const scene = async (name: string) => {
  const p = Bun.spawn([process.execPath, join(import.meta.dir, "fixtures", "stick.voice.probe.ts"), name], { stdout: "pipe", stderr: "inherit" });
  return JSON.parse((await new Response(p.stdout).text()).trim().split("\n").at(-1)!) as Seen;
};

// The box is 400 px high and a sentence 20 px: in the middle it stands 190 px under the top.
describe("the view while a message is read", () => {
  test("a long answer: each sentence glides to the middle, the last one with room under it; then back to the end", async () => {
    const s = await scene("long");
    expect(s.tops).toEqual([810, 1410, 1910]);
    expect(s.under).toBe(110);
    expect(s).toMatchObject({ top: 1800, room: 0, atBottom: true });
    expect(s.moves.slice(0, -1).every((m) => m.startsWith("glide"))).toBe(true); // the last one sets the place it already has
  });
  test("a short last answer stands in the middle and glides back to the end, also in a chat that does not fill its box", async () => {
    expect(await scene("short")).toMatchObject({ during: { top: 680, room: 180 }, top: 500, room: 0, atBottom: true, moves: ["glide 680", "glide 500", "set 500"] });
    expect(await scene("tiny")).toMatchObject({ during: { top: 60 }, top: 0, room: 0, atBottom: true });
  });
  test("an answer still being written: the view stays with the voice, and nothing counts as missed", async () => {
    expect(await scene("writing")).toMatchObject({ top: 1710, atBottom: true, unseen: 0 });
  });
  test("two messages in a turn: from the first to the second", async () => {
    expect(await scene("two")).toMatchObject({ first: 910, top: 1510 });
  });
  test("a sentence not found in its message moves nothing", async () => {
    expect(await scene("unfound")).toMatchObject({ top: 1800, moves: [] });
  });
  test("another manager's voice: the chat stays at its end", async () => {
    expect(await scene("other")).toMatchObject({ top: 2100, room: 0, atBottom: true });
  });
});

describe("his own hand", () => {
  test("he scrolls: the view is his, also at the next sentence and when the reply ends", async () => {
    expect(await scene("wheel")).toMatchObject({ away: 0, top: 0, atBottom: false });
    expect(await scene("nudge")).toMatchObject({ top: 850, moves: ["glide 910"] });
  });
  test("back at the passage it follows again", async () => {
    expect(await scene("wheelBack")).toMatchObject({ again: 1410, top: 1610 });
  });
  test("a finger that only taps, as on Pause, does not end it", async () => {
    expect(await scene("tap")).toMatchObject({ top: 1410 });
  });
  test("Stop leaves the view where it is", async () => {
    expect(await scene("stop")).toMatchObject({ top: 910, atBottom: false, moves: ["glide 910"] });
  });
  test("he asks for the passage: it comes to the middle, now or once it is read", async () => {
    expect(await scene("ask")).toMatchObject({ before: 0, top: 1410 });
    expect(await scene("askFirst")).toMatchObject({ top: 1410 });
  });
  test("his own send and Jump to latest win over the voice", async () => {
    expect(await scene("send")).toMatchObject({ top: 1800, room: 0, atBottom: true });
    expect(await scene("jump")).toMatchObject({ top: 1800, room: 0, atBottom: true });
  });
});
