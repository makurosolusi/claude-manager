import { describe, expect, test } from "bun:test";
import { parseBrainUpdate, parseBrainUpdateCounted } from "../src/brain/brain.update.ts";

const block = (body: string) => `Decided.\n\n\`\`\`BRAIN-UPDATE\n${body}\n\`\`\`\n`;

describe("parseBrainUpdate", () => {
  test("parses a valid {ops} block, accepting section ids and headings", () => {
    const text = block(
      JSON.stringify({
        ops: [
          { op: "add", section: "decisions", text: "Use Bun test", why: "already the runner" },
          { op: "add", section: "Open tasks", text: "write tests" },
          { op: "update", id: "b2", text: "new", section: "state" },
          { op: "done", id: "b4" },
          { op: "remove", id: "b9" },
        ],
      }),
    );
    expect(parseBrainUpdate(text)).toEqual([
      { op: "add", section: "decisions", text: "Use Bun test", why: "already the runner" },
      { op: "add", section: "tasks", text: "write tests" },
      { op: "update", id: "b2", text: "new", section: "state" },
      { op: "done", id: "b4" },
      { op: "remove", id: "b9" },
    ]);
  });

  test("a bare array works and the last block wins", () => {
    const text = block('[{"op":"done","id":"b1"}]') + block('[{"op":"done","id":"b2"}]');
    expect(parseBrainUpdate(text)).toEqual([{ op: "done", id: "b2" }]);
  });

  test("invalid ops are dropped and counted", () => {
    const text = block(
      JSON.stringify([
        { op: "add", section: "nope", text: "x" },
        { op: "add", section: "goal" },
        { op: "update", id: "b1" },
        { op: "pin", id: "b1", pinned: true },
        { op: "restore", section: "goal", item: {}, index: 0 },
        { op: "remove", id: "b1", section: "bogus" },
        "junk",
        { op: "add", section: "goal", text: "kept" },
      ]),
    );
    expect(parseBrainUpdateCounted(text)).toEqual({ ops: [{ op: "add", section: "goal", text: "kept" }], dropped: 7 });
  });

  test("no block, wrong fence or broken JSON gives null", () => {
    expect(parseBrainUpdate("just prose")).toBeNull();
    expect(parseBrainUpdate('```json\n{"ops":[]}\n```')).toBeNull();
    expect(parseBrainUpdate(block("{not json"))).toBeNull();
    expect(parseBrainUpdate(block('{"nope":1}'))).toBeNull();
  });

  test("an empty ops list is a valid empty update", () => {
    expect(parseBrainUpdate(block('{"ops":[]}'))).toEqual([]);
  });
});
