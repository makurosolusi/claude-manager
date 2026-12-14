import { describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { brainFile } from "../src/brain/brain.paths.ts";
import { MIRROR_FILE, writeMirror } from "../src/brain/brain.mirror.ts";
import { applyOps } from "../src/brain/brain.ops.ts";
import { emptyBrain } from "../src/brain/brain.types.ts";
import { useTempHome } from "./test.home.ts";
import { expectMode } from "./test.platform.ts";

const home = useTempHome();
const KEY = "-proj";
// Real clock: writeMirror() reads Date.now() and drops notes older than 120d, so a fixed date would age out.
const NOW = new Date().toISOString();
const brain = () =>
  applyOps(emptyBrain(), [{ op: "add", section: "goal", text: "ship v0.6.1" }, { op: "add", section: "tasks", text: "write tests" }], { source: "owner", now: NOW }).brain;
const memDir = () => join(home.claude, "projects", KEY, "memory");

describe("writeMirror", () => {
  test("creates the mirror (0600) with the summary and a pointer, and the index line", () => {
    expect(writeMirror(memDir(), KEY, brain())).toBe(true);
    const text = readFileSync(join(memDir(), MIRROR_FILE), "utf8");
    expect(text).toContain("ship v0.6.1");
    expect(text).toContain("write tests");
    expect(text).toContain(`Full brain: ${brainFile(KEY)}`);
    expectMode(join(memDir(), MIRROR_FILE), 0o600);
    expect(readFileSync(join(memDir(), "MEMORY.md"), "utf8")).toBe("- [Project brain (claude-manager)](claude_manager_brain.md): goal, state, decisions; kept by claude-manager\n");
  });

  test("adds the index line once and leaves the rest of MEMORY.md untouched", () => {
    mkdirSync(memDir(), { recursive: true });
    const mine = "# Notes\n- [Mine](mine.md): keep me\n\n  odd   spacing stays";
    writeFileSync(join(memDir(), "MEMORY.md"), mine);
    writeMirror(memDir(), KEY, brain());
    writeMirror(memDir(), KEY, brain());
    const index = readFileSync(join(memDir(), "MEMORY.md"), "utf8");
    expect(index.startsWith(`${mine}\n- [Project brain`)).toBe(true);
    expect(index.split("claude_manager_brain.md").length - 1).toBe(1);
  });

  test("overwrites the mirror on every call", () => {
    writeMirror(memDir(), KEY, brain());
    const b = applyOps(brain(), [{ op: "add", section: "state", text: "now at step 9" }], { source: "owner", now: NOW }).brain;
    writeMirror(memDir(), KEY, b);
    expect(readFileSync(join(memDir(), MIRROR_FILE), "utf8")).toContain("now at step 9");
  });

  test("skips when mirroring is disabled or auto memory is off", () => {
    expect(writeMirror(memDir(), KEY, brain(), { settings: { brainMirrorToAutoMemory: false } })).toBe(false);
    expect(writeMirror(memDir(), KEY, brain(), { autoMemoryEnabled: false })).toBe(false);
    expect(existsSync(memDir())).toBe(false);
  });

  test("skips an empty brain", () => {
    expect(writeMirror(memDir(), KEY, emptyBrain())).toBe(false);
    expect(existsSync(memDir())).toBe(false);
  });
});
