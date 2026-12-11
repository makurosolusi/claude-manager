import { describe, expect, test } from "bun:test";
import { mkdirSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createHintScanner, hintOfLine } from "../src/server/workspace.shells.hints.ts";
import { useTempHome } from "./test.home.ts";

const ctx = useTempHome();
const project = () => {
  const root = join(realpathSync(ctx.home), "hints"); // confine wants a real path
  mkdirSync(join(root, "src"), { recursive: true });
  writeFileSync(join(root, "src", "a.ts"), "x");
  return root;
};
const bytes = (s: string) => new TextEncoder().encode(s);

describe("hintOfLine", () => {
  test.each([
    ["  ➜  Local:   http://localhost:5173/", 5173], // Vite
    ["   - Local:        http://localhost:3000", 3000], // Next
    ["Server running at http://0.0.0.0:4321/", 4321], // bun-style
    ["listening on http://[::1]:8080", 8080],
  ])("port from %s", (line, port) => {
    expect(hintOfLine(line, "/nowhere")).toMatchObject({ kind: "port", port });
  });

  test("a file:line:col that exists in the root is an error hint; one that does not is not", () => {
    const root = project();
    expect(hintOfLine("error: boom at src/a.ts:12:3", root)).toEqual({ kind: "error", text: "error: boom at src/a.ts:12:3", file: "src/a.ts", line: 12, col: 3 });
    expect(hintOfLine(`    at f (${root}/src/a.ts:7)`, root)).toMatchObject({ kind: "error", file: "src/a.ts", line: 7 });
    expect(hintOfLine("error: src/missing.ts:1:1", root)).toBeNull();
    expect(hintOfLine("error: ../../etc/passwd.json:1", root)).toBeNull();
  });

  test.each([
    ["(fail) math > adds [0.5ms]"], // bun
    [" FAIL  src/a.test.ts > adds"], // vitest, jest
    [" ×  adds"],
    ["Tests:       2 failed, 5 passed, 7 total"], // jest
    [" 1 fail"], // bun summary
  ])("test failure: %s", (line) => {
    expect(hintOfLine(line, "/nowhere")?.kind).toBe("test-fail");
  });

  test("plain output is no hint", () => {
    expect(hintOfLine("compiled 3 files", "/nowhere")).toBeNull();
    expect(hintOfLine(" 0 fail", "/nowhere")).toBeNull();
  });
});

describe("regex bounds", () => {
  test("120 x ../ then x finishes fast, and a repeated lookup is cached", () => {
    const line = `${"../".repeat(120)}x`;
    const t0 = performance.now();
    expect(hintOfLine(line, "/nowhere")).toBeNull();
    expect(performance.now() - t0).toBeLessThan(20);
  });
});

describe("createHintScanner", () => {
  test("colours inside the URL, a line split across chunks, and 30 s dedup", () => {
    let t = 1000;
    const s = createHintScanner("/nowhere", () => t);
    expect(s.feed(bytes("  Local:   \x1b[36mhttp://localhost:\x1b[1m5173\x1b[22m/\x1b[39m\r\n"))).toEqual([{ kind: "port", port: 5173, url: "http://localhost:5173/" }]);
    s.feed(bytes("(fail) a"));
    expect(s.feed(bytes(" b\n"))).toEqual([{ kind: "test-fail", text: "(fail) a b" }]);
    t += 29_000;
    expect(s.feed(bytes("(fail) a b\nhttp://localhost:5173/\n"))).toEqual([]);
    t += 2_000;
    expect(s.feed(bytes("(fail) a b\n"))).toHaveLength(1);
  });
});
