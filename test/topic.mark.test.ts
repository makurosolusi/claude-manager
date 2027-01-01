import { describe, expect, test } from "bun:test";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { mapLine, newMapState, type UiEvent } from "../src/host/chat.events.ts";
import { heldBack, takeMarks } from "../src/managers/topic.mark.ts";
import { answerAfter } from "../src/telegram/telegram.pending.transcript.ts";

const RAW = "[T-1196] Done: the list.\n## [T-12] Voice\n[link](x) [ ] todo\n## [T-7]\n\n## Title\n[T-1](url)\n[T-2]: ref\n[T-3]\t \nmid [T-4] text\n#### [T-5] \r\nend\n[T-6]";
const CLEAN = "Done: the list.\n## Voice\n[link](x) [ ] todo\n\n## Title\n[T-1](url)\n[T-2]: ref\n\nmid [T-4] text\nend\n";

const stream = (type: string, more: object = {}) => ({ type: "stream_event", event: { type, ...more } });
const delta = (text: string) => stream("content_block_delta", { delta: { type: "text_delta", text } });
const assistant = (...texts: string[]) => ({ type: "assistant", message: { id: "m1", content: texts.map((text) => ({ type: "text", text })) } });

/** The text a client has after these chunks of one streamed block. */
function streamed(chunks: string[]): string {
  const st = newMapState();
  const lines = [stream("message_start", { message: { id: "m1" } }), stream("content_block_start"), ...chunks.map(delta), stream("content_block_stop")];
  return lines.map((l) => mapLine(l, st)).map((e: UiEvent | null) => (e?.type === "delta" ? e.text : "")).join("");
}

describe("takeMarks", () => {
  test("takes markers off line starts and says where each part begins", () => {
    const r = takeMarks(RAW);
    expect(r.text).toBe(CLEAN);
    expect(r.marks.map((m) => m.id)).toEqual([1196, 12, 7, 3, 5, 6]);
    expect(r.marks.slice(0, 3).map((m) => r.text.slice(m.at, m.at + 8))).toEqual(["Done: th", "## Voice", "\n## Titl"]);
  });
  test("a marker after a sentence opens a paragraph of its own; one a sentence only speaks of stays", () => {
    const r = takeMarks("[T-1] Words are kept. [T-2] The judge sent it back: **look again!** [T-3] [T-4] Both wait.");
    expect(r.text).toBe("Words are kept.\n\nThe judge sent it back: **look again!**\n\nBoth wait.");
    expect(r.marks.map((m) => [m.id, r.text.slice(m.at, m.at + 4)])).toEqual([[1, "Word"], [2, "The "], [3, "Both"], [4, "Both"]]);
    const stays = ["See [T-4] first.", "See it. [T-4] and [T-5] wait.", "Done. [T-4]", "Done. [T-4]\nNext", "- One. [T-4] Two", "2. One. [T-4] Two", "> One. [T-4] Two", "| One. [T-4] Two |",
      "## One. [T-4] Two", "    one. [T-4] Two", "`x. [T-4] Y`", "Link. [T-4](url) Two", "```\nOne. [T-4] Two\n```", "e.g. [T-4] sudah", "  [T-4] Two", "Juga: [T-4] Two"];
    for (const text of stays) expect(takeMarks(text)).toEqual({ text, marks: [] });
    expect(takeMarks("Ok. [T-4] \u{1F44D} done").marks).toHaveLength(1);
  });
  test("a line start is held only while it could still be a marker", () => {
    for (const line of ["[l", "[ ", "## T", "x", "[T-x", "[T-]", "[T-1](", "##x", "##### "]) expect(heldBack(line)).toBe(false);
    for (const line of ["", "[", "[T-", "[T-12", "[T-12]", "[T-12]  ", "##", "## ", "## [T-1] "]) expect(heldBack(line)).toBe(true);
  });
});

describe("streamed deltas", () => {
  test("give the same clean text at every delta boundary", () => {
    for (let i = 0; i <= RAW.length; i++) {
      for (let j = i; j <= RAW.length; j++) expect(streamed([RAW.slice(0, i), RAW.slice(i, j), RAW.slice(j)])).toBe(CLEAN);
    }
    expect(streamed([...RAW])).toBe(CLEAN);
  });
  test("give the same clean text when a marker follows a sentence, at every delta boundary", () => {
    for (const raw of ["[T-1] One. [T-2] Two! [T-3][T-4] Three.  [T-5] and. [T-6](u) X. [T-7] ", "- One. [T-2] Two\nOne. [T-2] Two. [T-", "Hm... [x] `a. [T-1] B` Ok. [T-1]  \n. [T-2] \u{1F44D}. [T-", "```\nA. [T-1] B\n```\nA. [T-1]\tB. "]) {
      const clean = takeMarks(raw).text;
      for (let i = 0; i <= raw.length; i++) expect(streamed([raw.slice(0, i), raw.slice(i)])).toBe(clean);
      expect(streamed([...raw])).toBe(clean);
    }
  });
  test("a half marker at a block's end is released, and a new message starts at a line start", () => {
    expect(streamed(["a\n[T-"])).toBe("a\n[T-");
    const st = newMapState();
    mapLine(delta("mid"), st);
    mapLine(stream("message_start", { message: { id: "m2" } }), st);
    expect(mapLine(delta("[T-1] x"), st)).toMatchObject({ msgId: "m2", text: "x" });
  });
  test("nothing held is streamed after the whole message arrived", () => {
    const st = newMapState();
    expect(mapLine(delta("[T-"), st)).toBeNull();
    mapLine(assistant("[T-"), st);
    expect(mapLine(stream("content_block_stop"), st)).toBeNull();
    mapLine(stream("message_start", { message: { id: "m2" } }), st);
    expect(mapLine(delta("Done. [T-"), st)).toMatchObject({ text: "Done." });
    mapLine(assistant("Done. [T-"), st);
    expect(mapLine(stream("content_block_stop"), st)).toBeNull();
  });
});

test("a reply found again in the transcript has no markers, and a bare marker is no reply", async () => {
  const path = join(tmpdir(), `topic-mark-${crypto.randomUUID()}.jsonl`);
  const lines = [{ type: "user", uuid: "u1", message: { content: "hi" } }, assistant("## [T-2]"), assistant("[T-3] done")];
  await Bun.write(path, lines.map((l) => `${JSON.stringify(l)}\n`).join(""));
  try {
    expect(await answerAfter(path, "u1")).toEqual(["done"]);
  } finally {
    await Bun.file(path).delete();
  }
});

describe("message event", () => {
  test("has the clean text and marks, each block starting a line", () => {
    expect(mapLine(assistant("[T-1] one.", "[T-2] two"), newMapState())).toEqual({
      type: "message", msgId: "m1", text: "one.two", toolUses: [], marks: [{ at: 0, id: 1 }, { at: 4, id: 2 }],
    });
  });
  test("has no marks field without a marker", () => {
    expect(mapLine(assistant("plain"), newMapState())).toEqual({ type: "message", msgId: "m1", text: "plain", toolUses: [] });
  });
});
