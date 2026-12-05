import { describe, expect, test } from "bun:test";
import { lstatSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { listCommands, listSkills } from "../src/claude/md.catalog.ts";
import { listMemory } from "../src/claude/memory.read.ts";
import { patchSettingsFile } from "../src/claude/settings.write.ts";
import { etagOf, writeTextAtomic } from "../src/claude/text.file.ts";
import { claudeMemoryModule } from "../src/server/claude.memory.api.ts";
import { makeClaudeSettingsModule } from "../src/server/claude.settings.api.ts";
import { sha256 } from "../src/storage/json.file.ts";
import { makeProject, put, write } from "./claude.fixture.ts";
import { useTempHome } from "./test.home.ts";
import { slash } from "./test.platform.ts";

// v0.8.0 sweep: user-scope dotfile links, outside skill files, 412 messages and the ancestor walk (PLAN/17 review).

const ctx = useTempHome();
const LEAK = "LEAKED-DESCRIPTION-0451"; // test-only
const userMd = () => join(ctx.claude, "CLAUDE.md");
const linkUser = (name: string, real: string) => symlinkSync(real, join(ctx.claude, name));
const idOf = (path: string) => sha256(path).slice(0, 16);

describe("user-scope dotfile links", () => {
  test("settings.json and CLAUDE.md linked to a same-named file under HOME are written through and stay links", async () => {
    mkdirSync(ctx.claude, { recursive: true });
    const settings = put(join(ctx.home, "dotfiles", "claude", "settings.json"), "{}\n");
    linkUser("settings.json", settings);
    await patchSettingsFile(join(ctx.claude, "settings.json"), etagOf("{}\n"), (o) => void (o.model = "m"), { scope: "user" });
    expect(readFileSync(settings, "utf8")).toContain('"model": "m"');
    const md = put(join(ctx.home, "dotfiles", "claude", "CLAUDE.md"), "# mine\n");
    linkUser("CLAUDE.md", md);
    const row = (await listMemory(null)).find((r) => slash(r.path_display) === "~/.claude/CLAUDE.md")!;
    expect(row).toMatchObject({ flags: [], editable: true, description: "mine" });
    const res = await write(claudeMemoryModule, makeProject(ctx.home).db, "PUT", "/api/claude/memory", { id: row.id, text: "# new\n" }, { headers: { "if-match": etagOf("# mine\n") } });
    expect(res.status).toBe(200);
    expect(readFileSync(md, "utf8")).toBe("# new\n");
    expect(lstatSync(userMd()).isSymbolicLink()).toBe(true);
  });

  test("refused: a different basename, a target outside HOME, a secret path, and any project-scope link", async () => {
    mkdirSync(ctx.claude, { recursive: true });
    const outside = mkdtempSync(join(tmpdir(), "cm-out-"));
    try {
      const cases = [
        put(join(ctx.home, "dotfiles", "claude-main.md"), "x\n"),
        put(join(outside, "CLAUDE.md"), "x\n"),
        put(join(ctx.home, ".aws", "CLAUDE.md"), "x\n"),
      ];
      for (const target of cases) {
        rmSync(userMd(), { force: true });
        symlinkSync(target, userMd());
        const row = (await listMemory(null)).find((r) => slash(r.path_display) === "~/.claude/CLAUDE.md")!;
        expect(row).toMatchObject({ flags: ["outside-project"], editable: false, description: null });
        await expect(writeTextAtomic(userMd(), "# overwritten\n")).rejects.toThrow("link to somewhere else");
        expect(readFileSync(target, "utf8")).toBe("x\n");
      }
      const { cwd } = makeProject(ctx.home);
      const dot = put(join(ctx.home, "dotfiles", "CLAUDE.md"), "x\n");
      symlinkSync(dot, join(cwd, "CLAUDE.md"));
      await expect(writeTextAtomic(join(cwd, "CLAUDE.md"), "# overwritten\n")).rejects.toThrow("link to somewhere else");
      expect(readFileSync(dot, "utf8")).toBe("x\n");
    } finally {
      rmSync(outside, { recursive: true, force: true });
    }
  });
});

describe("skill and command files outside the allowed roots", () => {
  test("are listed with outside-project and their description is never read", async () => {
    const outside = mkdtempSync(join(tmpdir(), "cm-out-"));
    try {
      put(join(outside, "skill", "SKILL.md"), `---\ndescription: ${LEAK}\n---\nbody\n`);
      put(join(outside, "cmd.md"), `${LEAK}\n`);
      put(join(ctx.claude, "skills", "fine", "SKILL.md"), "---\ndescription: ok one\n---\n");
      mkdirSync(join(ctx.claude, "commands"), { recursive: true });
      symlinkSync(join(outside, "skill"), join(ctx.claude, "skills", "evil"));
      symlinkSync(join(outside, "cmd.md"), join(ctx.claude, "commands", "evil.md"));
      const skills = await listSkills(null);
      expect(skills.find((s) => s.name === "evil")).toMatchObject({ flags: ["outside-project"], description: null, bytes: 0, lines: 0 });
      expect(skills.find((s) => s.name === "fine")).toMatchObject({ description: "ok one", flags: [] });
      const commands = await listCommands(null);
      expect(commands.find((c) => c.name === "evil")).toMatchObject({ flags: ["outside-project"], description: null });
      expect(JSON.stringify([skills, commands])).not.toContain(LEAK);
    } finally {
      rmSync(outside, { recursive: true, force: true });
    }
  });
});

describe("412 messages carry no absolute path", () => {
  test("PUT /memory and PATCH /settings name only the file", async () => {
    const { db } = makeProject(ctx.home);
    put(userMd(), "# a\n");
    const mem = await write(claudeMemoryModule, db, "PUT", "/api/claude/memory", { id: idOf(userMd()), text: "x" }, { headers: { "if-match": "stale" } });
    expect(mem.status).toBe(412);
    const settingsPath = put(join(ctx.claude, "settings.json"), {});
    const set = await write(makeClaudeSettingsModule({ managed: () => [] }), db, "PATCH", "/api/claude/settings", { scope: "user", key: "spinnerTipsEnabled", value: false }, { headers: { "if-match": "stale" } });
    expect(set.status).toBe(412);
    for (const [res, name] of [[mem, "CLAUDE.md"], [set, "settings.json"]] as const) {
      const text = await res.text();
      expect(text).toContain(`${name} changed on disk`);
      expect(text).not.toContain(ctx.home);
      expect(text).not.toContain(tmpdir());
    }
    expect(readFileSync(settingsPath, "utf8")).toBe("{}\n");
  });
});

describe("ancestor walk stops at HOME", () => {
  test("a CLAUDE.md above HOME is not listed, HOME/CLAUDE.md is, HOME/.claude/CLAUDE.md appears once as user scope", async () => {
    const fake = join(ctx.home, "fakehome");
    process.env.HOME = fake;
    process.env.CLAUDE_CONFIG_DIR = join(fake, ".claude");
    put(join(ctx.home, "CLAUDE.md"), "# above home\n");
    put(join(fake, "CLAUDE.md"), "# home\n");
    put(join(fake, ".claude", "CLAUDE.md"), "# user\n");
    const cwd = join(fake, "code", "proj");
    mkdirSync(cwd, { recursive: true });
    const rows = (await listMemory(cwd)).filter((r) => r.scope !== "managed");
    const shown = rows.map((r) => slash(r.path_display));
    expect(shown).toContain("~/CLAUDE.md");
    expect(shown.every((p) => p.startsWith("~/"))).toBe(true);
    const user = rows.filter((r) => slash(r.path_display) === "~/.claude/CLAUDE.md");
    expect(user.map((r) => r.scope)).toEqual(["user"]);
    expect(rows.find((r) => slash(r.path_display) === "~/CLAUDE.md")!.scope).toBe("ancestor");
  });
});
