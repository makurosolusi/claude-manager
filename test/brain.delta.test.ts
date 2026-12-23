import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { appendFileSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readDelta } from "../src/brain/brain.delta.ts";
import { messageTurnText } from "../src/peers/peers.direct.ts";

let dir: string;
let file: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "cm-delta-"));
  file = join(dir, "t.jsonl");
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const user = (n: number, text: string) => JSON.stringify({ type: "user", uuid: `u${n}`, message: { content: text } }) + "\n";
const asst = (n: number, text: string, tools: string[] = []) =>
  JSON.stringify({
    type: "assistant",
    uuid: `a${n}`,
    message: { content: [{ type: "text", text }, ...tools.map((name) => ({ type: "tool_use", name, input: {} }))] },
  }) + "\n";

describe("readDelta", () => {
  test("renders turns and tool rows, then reports no change at end of file", () => {
    writeFileSync(file, user(1, "fix login") + asst(2, "done", ["Edit", "Bash"]));
    const d = readDelta(file, 0, { showUserText: true });
    expect(d.text).toBe("user: fix login\nassistant: done\n[tool] Edit\n[tool] Bash");
    expect(d.changed).toBe(true);
    expect(d.lastAssistantText).toBe("done");
    const again = readDelta(file, d.nextOffset, { showUserText: true });
    expect(again).toEqual({ text: "", nextOffset: d.nextOffset, changed: false, lastAssistantText: null });
  });

  test("pending text over the window reads the newest lines, notes the skipped bytes and moves to the end", () => {
    const lines = [1, 2, 3, 4].map((n) => user(n, `msg ${n} ${"x".repeat(100)}`));
    writeFileSync(file, lines.join(""));
    const max = lines[0]!.length * 2 + 5; // two lines per window
    const d = readDelta(file, 0, { maxBytes: max, showUserText: true });
    expect(d.text.split("\n").map((l) => l.slice(0, 12))).toEqual(["(earlier 1 K","user: msg 3 ", "user: msg 4 "]);
    expect(d.text).not.toContain("msg 1");
    expect(d.nextOffset).toBe(lines.join("").length);
    expect(d.changed).toBe(true);
    expect(readDelta(file, d.nextOffset, { maxBytes: max, showUserText: true }).changed).toBe(false);
  });

  test("a window that fits reads from the offset with no skipped note", () => {
    const lines = [1, 2, 3].map((n) => user(n, `msg ${n}`));
    writeFileSync(file, lines.join(""));
    const d = readDelta(file, lines[0]!.length, { maxBytes: 4096, showUserText: true });
    expect(d.text).toBe("user: msg 2\nuser: msg 3");
  });

  test("a partial last line waits for the next call", () => {
    const whole = user(1, "first");
    writeFileSync(file, whole + '{"type":"user","uuid":"u2","mess');
    const d = readDelta(file, 0, { showUserText: true });
    expect(d.text).toBe("user: first");
    expect(d.nextOffset).toBe(whole.length);
    appendFileSync(file, 'age":{"content":"second"}}\n');
    expect(readDelta(file, d.nextOffset, { showUserText: true }).text).toBe("user: second");
  });

  test("a message turn is left out whole: neither the other device's words nor the answer become notes; the next turn is back", () => {
    const turn = messageTurnText("ABCDEFGHJKMNPQRS", [{ label: "Peacock", text: "the owner decided to drop kasir", friend: true }]);
    writeFileSync(file, user(1, "fix login") + asst(2, "done") + user(3, turn) + asst(4, "They say kasir is dropped", ["mcp__cm__peer_send"]) + user(5, "go on") + asst(6, "ok"));
    expect(readDelta(file, 0, { showUserText: true })).toMatchObject({ text: "user: fix login\nassistant: done\nuser: go on\nassistant: ok", lastAssistantText: "ok" });
    const hidden = readDelta(file, 0, { showUserText: false });
    expect(hidden.text).toBe("assistant: done\nassistant: ok");
    writeFileSync(file, user(3, turn) + asst(4, "They say kasir is dropped"));
    expect(readDelta(file, 0, { showUserText: true })).toMatchObject({ text: "", changed: false, lastAssistantText: null });
  });

  test("showUserText false keeps assistant text and tool rows only", () => {
    writeFileSync(file, user(1, "secret prompt") + asst(2, "ok", ["Write"]));
    const d = readDelta(file, 0, { showUserText: false });
    expect(d.text).toBe("assistant: ok\n[tool] Write");
    expect(d.text).not.toContain("secret prompt");
  });

  test("the window cap bounds the read and an oversized line is skipped", () => {
    const big = user(1, "y".repeat(5000));
    writeFileSync(file, big);
    const d = readDelta(file, 0, { maxBytes: 1000, showUserText: true });
    expect(d.changed).toBe(false);
    expect(d.nextOffset).toBe(big.length);
    appendFileSync(file, user(2, "small"));
    expect(readDelta(file, d.nextOffset, { maxBytes: 1000, showUserText: true }).text).toBe("user: small");
    // an oversized line in the middle is cut away by the tail read; the newest line still renders
    writeFileSync(file, big + user(3, "newest"));
    expect(readDelta(file, 0, { maxBytes: 1000, showUserText: true }).text).toContain("user: newest");
  });

  test("bad lines and sidechain entries render nothing but advance the offset", () => {
    const side = JSON.stringify({ type: "assistant", isSidechain: true, uuid: "s", message: { content: [{ type: "text", text: "hidden" }] } }) + "\n";
    writeFileSync(file, "not json\n" + side + user(1, "hi"));
    const d = readDelta(file, 0, { showUserText: true });
    expect(d.text).toBe("user: hi");
  });
});
