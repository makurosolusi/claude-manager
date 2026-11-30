import { describe, expect, test } from "bun:test";
import { mkdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { LINKED_VIEW_ONLY_MESSAGE } from "../src/claude/md.write.ts";
import { maskDeep } from "../src/claude/secret.mask.ts";
import { identityOf, readPinned } from "../src/claude/text.file.ts";
import { claudeExtModule } from "../src/server/claude.ext.api.ts";
import { claudeMemoryModule } from "../src/server/claude.memory.api.ts";
import type { MdEntry } from "../src/server/claude.types.ts";
import { updateKnown } from "../src/web/components/claude.plugins.row.tsx";
import { shortHash } from "../src/web/lib/claude.text.ts";
import { get, makeProject, put, write } from "./claude.fixture.ts";
import { useTempHome } from "./test.home.ts";

// Review fixes on the Claude page: hook event names are not secret keys, versions compare as semver, linked skills are view-only, reads stay pinned.

const ctx = useTempHome();

describe("masking", () => {
  test("hooks.SessionStart is shown with its command masked, not hidden; real secrets stay masked", () => {
    const out = maskDeep({ hooks: { SessionStart: [{ hooks: [{ type: "command", command: "echo hi" }, { type: "command", command: "run --token abc123def" }] }] }, sessionId: "x", session_key: "y" }) as Record<string, any>;
    expect(out.hooks.SessionStart[0].hooks[0].type).toBe("command");
    expect(out.hooks.SessionStart[0].hooks[0].command).toBe("echo hi");
    expect(JSON.stringify(out.hooks.SessionStart[0].hooks[1])).not.toContain("abc123def");
    expect(out.sessionId).not.toBe("x");
    expect(out.session_key).not.toBe("y");
  });
});

describe("web helpers", () => {
  test("updateKnown only fires for a newer semver", () => {
    expect(updateKnown("1.2.0", "1.10.0")).toBe(true);
    expect(updateKnown("2.0.0", "1.9.9")).toBe(false);
    expect(updateKnown("1.0.0", "1.0.0+build7")).toBe(false);
    expect(updateKnown("1.0.0-rc.1", "1.0.0")).toBe(true);
    expect(updateKnown("1.0.0", "1.0.0-rc.1")).toBe(false);
  });
  test("shortHash cuts hex hashes only", () => {
    expect(shortHash("10.10.10")).toBe("10.10.10");
    expect(shortHash("0123456789abcdef")).toBe("0123456");
    expect(shortHash("1234567")).toBe("1234567");
  });
});

describe("PUT on a linked skill", () => {
  test("answers the view-only message, not the masking reason", async () => {
    const { db, cwd } = makeProject(ctx.home);
    const target = put(join(ctx.home, ".agents", "skills", "linked", "SKILL.md"), "---\ndescription: linked\n---\nbody\n");
    mkdirSync(join(ctx.claude, "skills"), { recursive: true });
    symlinkSync(dirname(target), join(ctx.claude, "skills", "linked"));
    const rows = (await (await get(claudeExtModule, db, `/api/claude/skills?project=${encodeURIComponent(cwd)}`)).json()) as MdEntry[];
    const id = rows.find((r) => r.name === "linked")!.id;
    const res = await write(claudeMemoryModule, db, "PUT", `/api/claude/file?project=${encodeURIComponent(cwd)}`, { id, text: "x" }, { headers: { "if-match": "none" } });
    expect(res.status).toBe(409);
    expect(((await res.json()) as { error: string }).error).toBe(LINKED_VIEW_ONLY_MESSAGE);
  });
});

describe("readPinned", () => {
  test("reads the checked file, and refuses one swapped in between check and read", async () => {
    const real = join(ctx.home, "pin", "a.md");
    put(real, "checked");
    const id = identityOf(real)!;
    expect(await readPinned(id, 1000)).toBe("checked");
    const swap = () => {
      rmSync(real);
      writeFileSync(join(dirname(real), "other.md"), "secret elsewhere");
      symlinkSync(join(dirname(real), "other.md"), real); // the realpath now names a different inode
    };
    await expect(readPinned(id, 1000, swap)).rejects.toThrow(/changed while reading/);
  });
});
