import { describe, expect, test } from "bun:test";
import { chmodSync, mkdirSync, readdirSync, readFileSync, realpathSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { atomicWrite } from "../src/server/workspace.atomic.ts";
import { applyOp, writeText } from "../src/server/workspace.files.ts";
import { saveIntoProject } from "../src/server/workspace.upload.ts";
import { useTempHome } from "./test.home.ts";
import { expectMode, posixOnly } from "./test.platform.ts";

const ctx = useTempHome();
const project = () => {
  const root = join(ctx.home, "code", "p");
  mkdirSync(root, { recursive: true });
  return realpathSync(root);
};
const bytes = (s: string) => new TextEncoder().encode(s);
const leftovers = (dir: string) => readdirSync(dir).filter((n) => n.endsWith(".tmp"));

describe("atomic writes", () => {
  test("a save keeps the file mode and leaves no temp file", () => {
    const root = project();
    writeFileSync(join(root, "run.sh"), "old");
    chmodSync(join(root, "run.sh"), 0o755);
    writeText(root, "run.sh", "new", "*");
    expect(readFileSync(join(root, "run.sh"), "utf8")).toBe("new");
    expectMode(join(root, "run.sh"), 0o755);
    expect(leftovers(root)).toEqual([]);
  });

  posixOnly("chmod 555").test("a failed write leaves the old content and removes its temp file", () => {
    const root = project();
    writeFileSync(join(root, "a.txt"), "old");
    chmodSync(root, 0o555); // the temp file cannot be created
    try {
      expect(() => atomicWrite(join(root, "a.txt"), bytes("new"))).toThrow();
    } finally {
      chmodSync(root, 0o755);
    }
    expect(readFileSync(join(root, "a.txt"), "utf8")).toBe("old");
    expect(leftovers(root)).toEqual([]);
  });

  test("a symlink to a file inside the root is written through, not replaced", () => {
    const root = project();
    writeFileSync(join(root, "real.txt"), "old");
    symlinkSync("real.txt", join(root, "link.txt"));
    writeText(root, "link.txt", "new", "*");
    expect(statSync(join(root, "link.txt")).isFile()).toBe(true);
    expect(readFileSync(join(root, "real.txt"), "utf8")).toBe("new");
    expect(readFileSync(join(root, "link.txt"), "utf8")).toBe("new");
  });

  test("a symlink leading out of the root is still refused", () => {
    const root = project();
    const outside = join(ctx.home, "outside.txt");
    writeFileSync(outside, "keep");
    symlinkSync(outside, join(root, "out.txt"));
    expect(() => writeText(root, "out.txt", "x", "*")).toThrow();
    expect(readFileSync(outside, "utf8")).toBe("keep");
  });

  test("create and upload never replace an existing file", () => {
    const root = project();
    writeFileSync(join(root, "a.txt"), "mine");
    expect(() => applyOp(root, { op: "create", path: "a.txt", text: "x" })).toThrow(/already exists/);
    expect(readFileSync(join(root, "a.txt"), "utf8")).toBe("mine");
    expect(saveIntoProject(root, "", "a.txt", bytes("up")).name).toBe("a (1).txt");
    expect(readFileSync(join(root, "a.txt"), "utf8")).toBe("mine");
    expect(leftovers(root)).toEqual([]);
  });

  test("create writes a new file with the given text", () => {
    const root = project();
    applyOp(root, { op: "create", path: "n.txt", text: "hi" });
    expect(readFileSync(join(root, "n.txt"), "utf8")).toBe("hi");
    expectMode(join(root, "n.txt"), 0o644 & ~process.umask());
  });
});
