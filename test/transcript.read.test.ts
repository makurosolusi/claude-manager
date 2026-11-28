import { describe, expect, test } from "bun:test";
import { appendFileSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { CHUNK_BYTES, findTranscript, MAX_PAGE_LIMIT, readPage } from "../src/managers/transcript.read.ts";
import { useTempHome } from "./test.home.ts";

const ID = "4b0cf840-1111-4222-8333-444455556666"; // test-only synthetic session id
const home = useTempHome();

const user = (n: number, text = `question ${n}`) => JSON.stringify({ type: "user", uuid: `u${n}`, timestamp: "2026-11-28T10:00:00Z", message: { role: "user", content: text } });
const asst = (n: number, text: string) =>
  JSON.stringify({ type: "assistant", uuid: `a${n}`, message: { model: "m", content: [{ type: "text", text }, { type: "tool_use", id: "t", name: "Read", input: {} }] } });

function writeTranscript(lines: string[], project = "-tmp-proj"): string {
  const dir = join(home.claude, "projects", project);
  mkdirSync(dir, { recursive: true });
  const path = join(dir, `${ID}.jsonl`);
  writeFileSync(path, lines.map((l) => `${l}\n`).join(""));
  return path;
}

function pageAll(path: string, limit: number) {
  const ids: string[] = [];
  let before: number | null | undefined;
  let skipped = 0;
  do {
    const p = readPage(path, { before, limit, showUserText: true });
    ids.unshift(...p.items.map((i) => i.id));
    skipped += p.skipped;
    before = p.before;
  } while (before !== null);
  return { ids, skipped };
}

describe("findTranscript", () => {
  test("rejects ids that are not UUIDs, including path tricks", () => {
    for (const bad of ["", "../../etc/passwd", `${ID}/../x`, "abc", `${ID}.jsonl`, ID.replace("4b0c", "zzzz")]) expect(findTranscript(bad)).toBeNull();
  });
  test("finds the transcript under any project dir, null when absent or no projects dir", () => {
    expect(findTranscript(ID)).toBeNull();
    const path = writeTranscript([user(1)]);
    expect(findTranscript(ID)).toBe(path);
  });
});

describe("readPage", () => {
  test("pages across 64 KiB chunk boundaries with multi-byte text and a line larger than a chunk", () => {
    const lines: string[] = [];
    for (let i = 0; i < 300; i++) lines.push(i % 2 ? asst(i, `réponse ${i} ${"é".repeat(900)}`) : user(i, `日本語 ${i} ${"x".repeat(700)}`));
    lines.splice(150, 0, user(1000, "big ".repeat(CHUNK_BYTES))); // one line of 256 KiB
    const path = writeTranscript(lines);
    const expected = lines.map((l) => JSON.parse(l).uuid);
    for (const limit of [1, 7, 50]) {
      const { ids, skipped } = pageAll(path, limit);
      expect(ids).toEqual(expected);
      expect(skipped).toBe(0);
    }
    const first = readPage(path, { limit: 50, showUserText: true });
    expect(first.items).toHaveLength(50);
    expect(first.items.at(-1)!.id).toBe("a299");
    expect(first.items.find((i) => i.role === "assistant")!.tools).toEqual(["Read"]);
  });

  test("limit is capped at the maximum page size", () => {
    const path = writeTranscript(Array.from({ length: MAX_PAGE_LIMIT + 10 }, (_, i) => user(i)));
    expect(readPage(path, { limit: 9999, showUserText: true }).items).toHaveLength(MAX_PAGE_LIMIT);
  });

  test("cursor stays valid after the file is appended", () => {
    const path = writeTranscript(Array.from({ length: 20 }, (_, i) => user(i)));
    const p1 = readPage(path, { limit: 5, showUserText: true });
    expect(p1.items.map((i) => i.id)).toEqual(["u15", "u16", "u17", "u18", "u19"]);
    appendFileSync(path, `${user(20)}\n${user(21)}\n`);
    const p2 = readPage(path, { before: p1.before, limit: 5, showUserText: true });
    expect(p2.items.map((i) => i.id)).toEqual(["u10", "u11", "u12", "u13", "u14"]);
    expect(readPage(path, { limit: 2, showUserText: true }).items.map((i) => i.id)).toEqual(["u20", "u21"]);
  });

  test("a line still being written is left for the next fetch", () => {
    const path = writeTranscript([user(1), user(2)]);
    appendFileSync(path, user(3).slice(0, 20)); // no newline, cut mid-JSON
    expect(readPage(path, { showUserText: true }).items.map((i) => i.id)).toEqual(["u1", "u2"]);
  });

  test("unknown entry types, meta, tool results, sidechains and bad JSON are skipped and counted", () => {
    const toolResult = JSON.stringify({ type: "user", uuid: "r1", message: { content: [{ type: "tool_result", content: "x" }] } });
    const meta = JSON.stringify({ type: "user", uuid: "m1", isMeta: true, message: { content: "hidden" } });
    const side = JSON.stringify({ type: "assistant", uuid: "s1", isSidechain: true, message: { content: [{ type: "text", text: "sub" }] } });
    const path = writeTranscript([user(1), '{"type":"file-history-snapshot"}', "not json {", toolResult, meta, side, '{"type":"future-thing","x":1}', asst(2, "done")]);
    const p = readPage(path, { showUserText: true });
    expect(p.items.map((i) => i.id)).toEqual(["u1", "a2"]);
    expect(p.skipped).toBe(6);
    expect(p.before).toBeNull();
  });

  test("hides user text when showUserText is false, matching storePromptText", () => {
    const path = writeTranscript([user(1, "secret prompt"), asst(2, "answer")]);
    const items = readPage(path, { showUserText: false }).items;
    expect(items[0]!.text).toBe("");
    expect(items[1]!.text).toBe("answer");
  });

  test("empty file gives an empty page", () => {
    const path = writeTranscript([]);
    expect(readPage(path, { showUserText: true })).toEqual({ items: [], before: null, skipped: 0 });
  });
});
