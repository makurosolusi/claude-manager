import { afterEach, describe, expect, spyOn, test } from "bun:test";
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { CliError } from "../src/cli.error.ts";
import { notesCommand } from "../src/commands/notes.command.ts";
import { exportNoteAsset, stageNoteImage, storeStaged } from "../src/notes/notes.assets.ts";
import { notesRoot } from "../src/notes/notes.paths.ts";
import { useTempHome } from "./test.home.ts";

// `claude-manager notes asset <sha>`: a picture stored with a note is copied to a temp file a manager can Read.
useTempHome();
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4]); // test-only: png magic bytes
const code = (fn: () => unknown): string | undefined => { try { fn(); } catch (e) { return e instanceof CliError ? e.reason : "other"; } };
const copies: string[] = [];
afterEach(() => { for (const f of copies.splice(0)) rmSync(f, { force: true }); });

describe("notes asset", () => {
  test("copies the stored picture and prints the path of the copy", () => {
    const { sha } = storeStaged(stageNoteImage(PNG), "-p");
    const logged: string[] = [];
    const log = spyOn(console, "log").mockImplementation((s: string) => void logged.push(s));
    try {
      expect(notesCommand.run(["asset", sha, "--project=-p"])).toBe(0);
    } finally {
      log.mockRestore();
    }
    copies.push(...logged);
    expect(logged).toHaveLength(1);
    expect(logged[0]).toEndWith(`-p-${sha}.png`);
    expect(new Uint8Array(readFileSync(logged[0]!))).toEqual(PNG);
  });

  test("a bad sha, a bad project and an unknown picture are refused", () => {
    const { sha } = storeStaged(stageNoteImage(PNG), "-p");
    expect(code(() => exportNoteAsset("-p", "../../claude-connection.json"))).toBe("invalid");
    expect(code(() => exportNoteAsset("-p", sha.slice(0, 63)))).toBe("invalid");
    expect(code(() => exportNoteAsset("../evil", sha))).toBe("invalid");
    expect(code(() => exportNoteAsset("-p", "0".repeat(64)))).toBe("not_found");
    expect(code(() => exportNoteAsset("-other", sha))).toBe("not_found");
  });

  test("a file in assets/ that is not an image is not copied", () => {
    const sha = "a".repeat(64);
    const { sha: real } = storeStaged(stageNoteImage(PNG), "-p");
    writeFileSync(join(notesRoot(), "-p", "assets", `${sha}.png`), "token=secret");
    expect(real).not.toBe(sha);
    expect(() => exportNoteAsset("-p", sha)).toThrow("image: use png, jpeg, webp or gif");
  });

  test("needs exactly one sha and the asset subcommand", () => {
    expect(() => notesCommand.run(["asset"])).toThrow("needs exactly one sha");
    expect(() => notesCommand.run(["list"])).toThrow("unknown subcommand");
  });
});
