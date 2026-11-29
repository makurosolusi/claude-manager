import type { Database } from "bun:sqlite";
import { beforeEach, describe, expect, test } from "bun:test";
import { linkSync, mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { listCommands } from "../src/claude/md.catalog.ts";
import { enabledPluginRoots } from "../src/claude/md.plugins.ts";
import { OUTSIDE_FLAG } from "../src/claude/memory.read.ts";
import { openDb } from "../src/db/db.schema.ts";
import { hostStatePath } from "../src/host/host.paths.ts";
import type { FileView, MdEntry } from "../src/server/claude.types.ts";
import { claudeMemoryModule as mod } from "../src/server/claude.memory.api.ts";
import { sha256 } from "../src/storage/json.file.ts";
import { useTempHome } from "./test.home.ts";

// v0.8.0 re-review B1: GET /memory and GET /file (no token) must never serve Claude Code config, history or transcripts,
// whether reached by an @import or a link. Test-only values throughout.

const home = useTempHome();
const BASE = "http://127.0.0.1:5763";
const SHORT = "hunter2pass"; // test-only: too short for prose masking, caught only by key-aware masking
let cwd = "";
let db: Database;

const put = (file: string, content: string) => {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, content);
  return file;
};
const idFor = (path: string) => sha256(path).slice(0, 16);
const raw = async (path: string, extra = "") => {
  const res = (await mod.read(db, new URL(`${BASE}/api/claude/${path}?project=${encodeURIComponent(cwd)}${extra}`)))!;
  return { status: res.status, text: await res.text() };
};
const project = () => ({ cwd, root: cwd, name: "proj", path_display: "~/code/proj", manager: false });

beforeEach(() => {
  cwd = join(home.home, "code", "proj");
  mkdirSync(cwd, { recursive: true });
  put(hostStatePath(), JSON.stringify({ version: 1, managers: [{ cwd }], pins: {} }));
  db = openDb();
});

describe("claudeDir() is markdown only, and config files never", () => {
  test("settings.json, history.jsonl, a transcript and a command linked to settings.json are not listed or served", async () => {
    const settings = put(join(home.claude, "settings.json"), `{ "env": { "DB_PASSWORD": "${SHORT}" } }\n`);
    const history = put(join(home.claude, "history.jsonl"), `{"display":"${SHORT}"}\n`);
    const transcript = put(join(home.claude, "projects", "x", "y.jsonl"), `{"message":"${SHORT}"}\n`);
    const notes = put(join(home.claude, "notes.json"), `{"a":"${SHORT}"}\n`);
    const command = join(cwd, ".claude", "commands", "x.md");
    mkdirSync(dirname(command), { recursive: true });
    symlinkSync(settings, command);
    put(join(cwd, "CLAUDE.md"), "# p\n@~/.claude/settings.json\n@~/.claude/history.jsonl\n@~/.claude/projects/x/y.jsonl\n@~/.claude/notes.json\n@.claude/commands/x.md\n");
    const memory = await raw("memory");
    expect(memory.status).toBe(200);
    expect(memory.text).not.toContain(SHORT);
    expect((JSON.parse(memory.text) as MdEntry[]).filter((r) => r.kind === "import")).toEqual([]);
    for (const p of [settings, history, transcript, notes, command]) {
      const res = await raw("file", `&id=${idFor(p)}`);
      expect(res.status).toBe(404);
      expect(res.text).not.toContain(SHORT);
    }
    const row = (await listCommands(project())).find((r) => r.name === "x")!;
    expect(row).toMatchObject({ flags: [OUTSIDE_FLAG], description: null, bytes: 0 });
  });

  test("a project .mcp.json or settings.json import is refused too", async () => {
    put(join(cwd, ".claude", "settings.json"), `{ "env": { "DB_PASSWORD": "${SHORT}" } }\n`);
    put(join(cwd, "config", "settings.json"), `{ "token": "${SHORT}" }\n`);
    put(join(cwd, "CLAUDE.md"), "@.claude/settings.json\n@config/settings.json\n@.mcp.json\n");
    const memory = await raw("memory");
    expect(memory.text).not.toContain(SHORT);
    expect((JSON.parse(memory.text) as MdEntry[]).filter((r) => r.kind === "import")).toEqual([]);
  });
});

describe("GET /file masking", () => {
  test("an in-project JSON import is masked key-aware, shown masked and not editable", async () => {
    put(join(cwd, "package.json"), `{ "name": "app", "config": { "password": "${SHORT}" } }\n`);
    put(join(cwd, "CLAUDE.md"), "@package.json\n");
    const imp = (JSON.parse((await raw("memory")).text) as MdEntry[]).find((r) => r.kind === "import")!;
    expect(imp.name).toBe("package.json");
    const res = await raw("file", `&id=${imp.id}`);
    expect(res.status).toBe(200);
    const view = JSON.parse(res.text) as FileView;
    expect(view).toMatchObject({ masked: true, editable: false });
    expect(view.text).not.toContain(SHORT);
    expect(JSON.parse(view.text).name).toBe("app");
  });
});

describe("hard links", () => {
  test("an in-project file with a second hard link is neither listed as an import nor served", async () => {
    const outside = put(join(home.home, "outside", "secret.md"), `${SHORT}\n`);
    linkSync(outside, join(cwd, "notes.md"));
    put(join(cwd, "CLAUDE.md"), "@notes.md\n");
    const memory = await raw("memory");
    expect(memory.text).not.toContain(SHORT);
    expect((JSON.parse(memory.text) as MdEntry[]).map((r) => r.name)).not.toContain("notes.md");
    expect((await raw("file", `&id=${idFor(join(cwd, "notes.md"))}`)).status).toBe(404);
  });
});

describe("enabledPluginRoots", () => {
  test("an installPath outside the plugins dir (\"/\") is ignored; one inside is kept", async () => {
    const plugins = join(home.claude, "plugins");
    const good = join(plugins, "cache", "good");
    mkdirSync(good, { recursive: true });
    put(join(home.claude, "settings.json"), JSON.stringify({ enabledPlugins: { "evil@m": true, "good@m": true } }));
    put(join(plugins, "installed_plugins.json"), JSON.stringify({
      plugins: { "evil@m": [{ scope: "user", installPath: "/" }], "good@m": [{ scope: "user", installPath: good }] },
    }));
    expect((await enabledPluginRoots(project())).map((p) => p.id)).toEqual(["good@m"]);
  });
});
