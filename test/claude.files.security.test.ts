import type { Database } from "bun:sqlite";
import { beforeEach, describe, expect, test } from "bun:test";
import { existsSync, linkSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { knownProjects } from "../src/claude/claude.projects.ts";
import { listSkills } from "../src/claude/md.catalog.ts";
import { ownedKeys } from "../src/claude/settings.keys.ts";
import { backupFile, backupSuffixFor, FileTooLargeError, readTextCapped, writeTextAtomic } from "../src/claude/text.file.ts";
import { openDb } from "../src/db/db.schema.ts";
import { hostStatePath } from "../src/host/host.paths.ts";
import type { Manifest } from "../src/install/install.manifest.ts";
import type { FileView, MdEntry } from "../src/server/claude.types.ts";
import { claudeMemoryModule as mod } from "../src/server/claude.memory.api.ts";
import { sha256 } from "../src/storage/json.file.ts";
import { useTempHome } from "./test.home.ts";
import { slash } from "./test.platform.ts";

// PLAN/17 review: @imports and symlinks must not read or write outside the project, claudeDir() and plugin roots.

const home = useTempHome();
const PORT = 5762;
const BASE = `http://127.0.0.1:${PORT}`;
const TOKEN = "t".repeat(64); // test-only token
const LEAK = "machine example.test login me password hunter2-LEAK"; // test-only secret content
let cwd = "";
let db: Database;

const put = (file: string, content: string) => {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, content);
  return file;
};
const idFor = (path: string) => sha256(path).slice(0, 16);
const url = (path: string, extra = "") => new URL(`${BASE}/api/claude/${path}?project=${encodeURIComponent(cwd)}${extra}`);
const raw = async (path: string, extra = "") => {
  const res = (await mod.read(db, url(path, extra)))!;
  return { status: res.status, text: await res.text() };
};
const list = async () => JSON.parse((await raw("memory")).text) as MdEntry[];
const putMemory = (id: string, text: string, etag = "none") =>
  mod.write(
    new Request(url("memory"), { method: "PUT", headers: { origin: BASE, "content-type": "application/json", "x-cm-token": TOKEN, "if-match": etag }, body: JSON.stringify({ id, text }) }),
    db, "/api/claude/memory", { readOnly: false, token: TOKEN }, PORT,
  );

beforeEach(() => {
  cwd = join(home.home, "code", "proj"); // two levels deep, so ../../outside stays inside the temp home
  mkdirSync(cwd, { recursive: true });
  put(hostStatePath(), JSON.stringify({ version: 1, managers: [{ cwd }], pins: {} }));
  db = openDb();
});

describe("@imports", () => {
  test("@~/.netrc and @../../outside/secret are neither listed nor served; an in-project import is", async () => {
    const netrc = put(join(home.home, ".netrc"), `${LEAK}\n`);
    const outside = put(join(home.home, "outside", "secret"), `${LEAK}\n`);
    put(join(cwd, "notes", "ok.md"), "# fine\n");
    put(join(cwd, "CLAUDE.md"), "# p\n@~/.netrc\n@../../outside/secret\n@notes/ok.md\n");
    const memory = await raw("memory");
    expect(memory.text).not.toContain("hunter2");
    const imports = (JSON.parse(memory.text) as MdEntry[]).filter((r) => r.kind === "import");
    expect(imports.map((r) => r.name)).toEqual(["ok.md"]);
    for (const p of [netrc, outside]) {
      const res = await raw("file", `&id=${idFor(p)}`);
      expect(res.status).toBe(404);
      expect(res.text).not.toContain("hunter2");
    }
    const ok = await raw("file", `&id=${imports[0]!.id}`);
    expect(ok.status).toBe(200);
    expect((JSON.parse(ok.text) as FileView).text).toBe("# fine\n");
  });

  test("an in-project import that is a symlink out, or a symlinked rule, is not read", async () => {
    const target = put(join(home.home, "outside", "notes.md"), `${LEAK}\n`);
    mkdirSync(join(cwd, ".claude", "rules"), { recursive: true });
    symlinkSync(target, join(cwd, "linked.md"));
    symlinkSync(target, join(cwd, ".claude", "rules", "r.md"));
    put(join(cwd, "CLAUDE.md"), "@linked.md\n");
    const memory = await raw("memory");
    expect(memory.text).not.toContain("hunter2");
    expect((JSON.parse(memory.text) as MdEntry[]).map((r) => r.name)).not.toContain("linked.md");
    expect((await raw("file", `&id=${idFor(join(cwd, ".claude", "rules", "r.md"))}`)).status).toBe(404);
  });
});

describe("symlinked CLAUDE.md", () => {
  test("a canonical CLAUDE.md linked outside is listed as outside-project, not served, and PUT is 409", async () => {
    const target = put(join(home.home, "outside", "CLAUDE.md"), `${LEAK}\n`);
    symlinkSync(target, join(cwd, "CLAUDE.md"));
    const row = (await list()).find((r) => slash(r.path_display) === "~/code/proj/CLAUDE.md")!;
    expect(row).toMatchObject({ flags: ["outside-project"], bytes: 0, lines: 0, description: null, editable: false });
    expect((await raw("file", `&id=${row.id}`)).status).toBe(404);
    const res = await putMemory(row.id, "# overwritten\n", sha256(`${LEAK}\n`));
    expect(res.status).toBe(409);
    expect(((await res.json()) as { error: string }).error).toContain("link to somewhere else");
    expect(readFileSync(target, "utf8")).toBe(`${LEAK}\n`);
    expect(existsSync(join(home.app, "backups"))).toBe(false); // no backup of the outside file
  });

  test("a link inside claudeDir (dotfiles under ~/.claude) is still written through", async () => {
    const target = put(join(home.claude, "dotfiles", "CLAUDE.md"), "# user\n");
    symlinkSync(target, join(home.claude, "CLAUDE.md"));
    await writeTextAtomic(join(home.claude, "CLAUDE.md"), "# new\n");
    expect(readFileSync(target, "utf8")).toBe("# new\n");
  });
});

describe("backups and messages", () => {
  test("backupSuffixFor differs per real file; each backup has a .source line naming its file", async () => {
    const a = put(join(cwd, "CLAUDE.md"), "a\n");
    const b = put(join(cwd, ".claude", "CLAUDE.md"), "b\n");
    expect(backupSuffixFor("md", "project", a)).toMatch(/^claude-md-project-[0-9a-f]{8}-CLAUDE\.md$/);
    expect(backupSuffixFor("md", "project", a)).not.toBe(backupSuffixFor("md", "project", b));
    const backup = (await backupFile(a, backupSuffixFor("md", "project", a)))!;
    expect(readFileSync(backup, "utf8")).toBe("a\n");
    expect(slash(readFileSync(`${backup}.source`, "utf8"))).toBe("~/code/proj/CLAUDE.md\n");
  });

  test("FileTooLargeError names only the basename", async () => {
    const big = put(join(cwd, "big.md"), "x".repeat(100));
    const err = await readTextCapped(big, 10).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(FileTooLargeError);
    expect((err as Error).message).toBe("big.md is 100 bytes, over the 10 byte limit");
  });

  test("ownedKeys matches a manifest path through a symlink", () => {
    const real = put(join(home.claude, "dotfiles", "settings.json"), "{}");
    const link = join(home.claude, "settings.json");
    symlinkSync(real, link);
    const manifest: Manifest = {
      version: 1,
      installs: { u: { scope: "user", agentsDir: "", settingsPath: real, files: {}, settings: { keys: { model: { written: "x" } } }, installedAt: "" } },
    };
    expect([...ownedKeys(manifest, link)]).toEqual(["model"]);
  });
});

describe("symlinked user skills", () => {
  const skills = () => listSkills(knownProjects(db).find((p) => p.cwd === cwd)!);
  const linkSkill = (name: string, target: string) => {
    mkdirSync(join(home.claude, "skills"), { recursive: true });
    symlinkSync(dirname(target), join(home.claude, "skills", name));
  };

  test("a user skill linked into ~/.agents is described, served and view-only", async () => {
    linkSkill("linked", put(join(home.home, ".agents", "skills", "linked", "SKILL.md"), "---\ndescription: Does linked things\n---\nbody\n"));
    const row = (await skills()).find((r) => r.name === "linked")!;
    expect(row).toMatchObject({ description: "Does linked things", flags: [], editable: false });
    const file = JSON.parse((await raw("file", `&id=${row.id}`)).text) as FileView;
    expect(file.editable).toBe(false);
    expect(file.text).toContain("body");
  });

  test("a skill linked to a secret folder, or a hard-linked SKILL.md, is refused", async () => {
    linkSkill("secret", put(join(home.home, ".ssh", "SKILL.md"), `${LEAK}\n`));
    const real = put(join(home.home, ".agents", "skills", "hard", "SKILL.md"), "hard\n");
    mkdirSync(join(home.claude, "skills", "hard"), { recursive: true });
    linkSync(real, join(home.claude, "skills", "hard", "SKILL.md"));
    const rows = await skills();
    for (const n of ["secret", "hard"]) expect(rows.find((r) => r.name === n)).toMatchObject({ flags: ["outside-project"], description: null, editable: false });
    expect(JSON.stringify(rows)).not.toContain("hunter2");
  });

  test("a project skill linked outside the project stays refused", async () => {
    const target = put(join(home.home, "outside", "skills", "p", "SKILL.md"), "---\ndescription: nope\n---\n");
    mkdirSync(join(cwd, ".claude", "skills"), { recursive: true });
    symlinkSync(dirname(target), join(cwd, ".claude", "skills", "p"));
    expect((await skills()).find((r) => r.name === "p")).toMatchObject({ flags: ["outside-project"], description: null });
  });
});
