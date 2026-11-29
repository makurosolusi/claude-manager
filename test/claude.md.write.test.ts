import { describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, readdirSync, readFileSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import { mdTemplate } from "../src/claude/md.write.ts";
import { MAX_MD_EDIT_BYTES, SECRET_REASON } from "../src/claude/memory.write.ts";
import { etagOf, LINK_OUTSIDE_MESSAGE } from "../src/claude/text.file.ts";
import { claudeExtModule } from "../src/server/claude.ext.api.ts";
import { claudeMemoryModule } from "../src/server/claude.memory.api.ts";
import type { FileView, MdEntry } from "../src/server/claude.types.ts";
import { get, makeProject, projectQuery, put, RO, write } from "./claude.fixture.ts";
import { useTempHome } from "./test.home.ts";

// Edits of skills, commands and rules (PUT /file) and new skills and commands (POST /skills/new), PLAN/18 §9.

const ctx = useTempHome();
const SECRET = "sk-ant-api03-PLANTEDmdSecret000001"; // test-only
const etag = (path: string) => etagOf(readFileSync(path, "utf8"));
const backups = () => (existsSync(join(ctx.app, "backups")) ? readdirSync(join(ctx.app, "backups")) : []);

async function entries(list: "skills" | "commands" | "memory", db: ReturnType<typeof makeProject>["db"], cwd: string | null): Promise<MdEntry[]> {
  const mod = list === "memory" ? claudeMemoryModule : claudeExtModule;
  return (await (await get(mod, db, `/api/claude/${list}${projectQuery(cwd)}`)).json()) as MdEntry[];
}
const find = (rows: MdEntry[], name: string) => rows.find((r) => r.name === name)!;
function putFile(db: ReturnType<typeof makeProject>["db"], cwd: string | null, id: string, text: string, ifMatch: string | null) {
  return write(claudeMemoryModule, db, "PUT", `/api/claude/file${projectQuery(cwd)}`, { id, text }, { headers: ifMatch === null ? {} : { "if-match": ifMatch } });
}
const create = (db: ReturnType<typeof makeProject>["db"], cwd: string | null, body: unknown) => write(claudeExtModule, db, "POST", `/api/claude/skills/new${projectQuery(cwd)}`, body);
const errorOf = async (res: Response) => ((await res.json()) as { error: string }).error;

describe("PUT /api/claude/file", () => {
  test("a user skill, a project command and user and project rules are editable; each save keeps a backup", async () => {
    const { db, cwd } = makeProject(ctx.home);
    const files = {
      skill: put(join(ctx.claude, "skills", "demo", "SKILL.md"), "---\ndescription: demo\n---\nold\n"),
      command: put(join(cwd, ".claude", "commands", "ship-it.md"), "old command\n"),
      userRule: put(join(ctx.claude, "rules", "style.md"), "old rule\n"),
      projectRule: put(join(cwd, ".claude", "rules", "team.md"), "old team rule\n"),
    };
    const memory = await entries("memory", db, cwd);
    const ids = {
      skill: find(await entries("skills", db, cwd), "demo"), command: find(await entries("commands", db, cwd), "ship-it"),
      userRule: memory.find((e) => e.kind === "rule" && e.scope === "user")!, projectRule: memory.find((e) => e.kind === "rule" && e.scope === "project")!,
    };
    for (const [k, path] of Object.entries(files) as [keyof typeof files, string][]) {
      expect({ k, editable: ids[k].editable }).toEqual({ k, editable: true });
      const res = await putFile(db, cwd, ids[k].id, `new ${k}\n`, etag(path));
      expect({ k, status: res.status }).toEqual({ k, status: 200 });
      expect(((await res.json()) as FileView).text).toBe(`new ${k}\n`);
      expect(readFileSync(path, "utf8")).toBe(`new ${k}\n`);
    }
    expect(backups().filter((f) => f.includes("claude-md-") && !f.endsWith(".source"))).toHaveLength(4);
  });

  test("If-Match: missing is 428, stale is 412; text over 60 KiB is 413", async () => {
    const { db, cwd } = makeProject(ctx.home);
    const path = put(join(ctx.claude, "skills", "demo", "SKILL.md"), "body\n");
    const { id } = find(await entries("skills", db, cwd), "demo");
    expect((await putFile(db, cwd, id, "x", null)).status).toBe(428);
    expect((await putFile(db, cwd, id, "x", "stale")).status).toBe(412);
    expect((await putFile(db, cwd, id, "x".repeat(MAX_MD_EDIT_BYTES + 1), etag(path))).status).toBe(413);
    expect(readFileSync(path, "utf8")).toBe("body\n");
  });

  test("a plugin skill is 409 and stays unchanged", async () => {
    const { db, cwd } = makeProject(ctx.home);
    const plugin = join(ctx.claude, "plugins", "cache", "mkt", "plug", "1.0.0");
    const path = put(join(plugin, "skills", "ps", "SKILL.md"), "---\ndescription: from plugin\n---\n");
    put(join(ctx.claude, "plugins", "installed_plugins.json"), { version: 2, plugins: { "plug@mkt": [{ scope: "user", installPath: plugin }] } });
    put(join(ctx.claude, "settings.json"), { enabledPlugins: { "plug@mkt": true } });
    const row = find(await entries("skills", db, cwd), "plug:ps");
    expect(row).toMatchObject({ scope: "plugin", editable: false });
    const res = await putFile(db, cwd, row.id, "hijack", etag(path));
    expect(res.status).toBe(409);
    expect(readFileSync(path, "utf8")).toBe("---\ndescription: from plugin\n---\n");
  });

  test("a skill holding a secret is served masked, not editable, and a save is 409", async () => {
    const { db, cwd } = makeProject(ctx.home);
    const path = put(join(ctx.claude, "skills", "keyed", "SKILL.md"), `use ${SECRET}\n`);
    const row = find(await entries("skills", db, cwd), "keyed");
    expect(row.editable).toBe(false);
    const view = (await (await get(claudeMemoryModule, db, `/api/claude/file${projectQuery(cwd)}&id=${row.id}`)).json()) as FileView;
    expect(view).toMatchObject({ editable: false, masked: true });
    const res = await putFile(db, cwd, row.id, "x", etag(path));
    expect(res.status).toBe(409);
    expect(await errorOf(res)).toBe(SECRET_REASON);
    expect(readFileSync(path, "utf8")).toContain(SECRET);
  });

  test("a project command linked outside the project is 409 and the target is untouched", async () => {
    const { db, cwd } = makeProject(ctx.home);
    const outside = put(join(ctx.home, "elsewhere", "cmd.md"), "outside\n");
    mkdirSync(join(cwd, ".claude", "commands"), { recursive: true });
    symlinkSync(outside, join(cwd, ".claude", "commands", "linked.md"));
    const row = find(await entries("commands", db, cwd), "linked");
    expect(row.editable).toBe(false);
    const res = await putFile(db, cwd, row.id, "x", etag(outside));
    expect(res.status).toBe(409);
    expect(await errorOf(res)).toBe(LINK_OUTSIDE_MESSAGE);
    expect(readFileSync(outside, "utf8")).toBe("outside\n");
  });

  test("CLAUDE.md files (canonical or ancestor) are 409 here; an unknown id is 404", async () => {
    const { db, cwd } = makeProject(ctx.home);
    put(join(ctx.home, "code", "CLAUDE.md"), "ancestor\n");
    const memory = await entries("memory", db, cwd);
    const ancestor = memory.find((e) => e.scope === "ancestor")!;
    const canonical = memory.find((e) => e.scope === "user" && e.kind === "claude-md")!;
    expect((await putFile(db, cwd, ancestor.id, "x", etagOf("ancestor\n"))).status).toBe(409);
    expect((await putFile(db, cwd, canonical.id, "x", "none")).status).toBe(409);
    expect(readFileSync(join(ctx.home, "code", "CLAUDE.md"), "utf8")).toBe("ancestor\n");
    expect((await putFile(db, cwd, "0123456789abcdef", "x", "none")).status).toBe(404);
  });

  test("read-only mode is 403", async () => {
    const { db, cwd } = makeProject(ctx.home);
    const path = put(join(ctx.claude, "skills", "demo", "SKILL.md"), "body\n");
    const { id } = find(await entries("skills", db, cwd), "demo");
    const res = await write(claudeMemoryModule, db, "PUT", `/api/claude/file${projectQuery(cwd)}`, { id, text: "x" }, { headers: { "if-match": etag(path) }, session: RO });
    expect(res.status).toBe(403);
    expect(readFileSync(path, "utf8")).toBe("body\n");
  });
});

describe("POST /api/claude/skills/new", () => {
  test("creates a user skill and a project command from the template; the id matches the listing", async () => {
    const { db, cwd } = makeProject(ctx.home);
    const res = await create(db, cwd, { kind: "skill", scope: "user", name: "my-skill" });
    expect(res.status).toBe(200);
    const { id } = (await res.json()) as { id: string };
    const skill = join(ctx.claude, "skills", "my-skill", "SKILL.md");
    expect(readFileSync(skill, "utf8")).toBe(mdTemplate("skill", "my-skill"));
    expect(readFileSync(skill, "utf8")).toStartWith("---\nname: my-skill\ndescription: ");
    expect(find(await entries("skills", db, cwd), "my-skill")).toMatchObject({ id, scope: "user", editable: true });
    expect((await create(db, cwd, { kind: "command", scope: "project", name: "release-notes" })).status).toBe(200);
    expect(readFileSync(join(cwd, ".claude", "commands", "release-notes.md"), "utf8")).toBe(mdTemplate("command", "release-notes"));
    expect(find(await entries("commands", db, cwd), "release-notes").scope).toBe("project");
  });

  test("an existing name is 409 and the file is kept", async () => {
    const { db, cwd } = makeProject(ctx.home);
    const path = put(join(ctx.claude, "commands", "taken.md"), "mine\n");
    put(join(ctx.claude, "skills", "half", "notes.txt"), "a dir without SKILL.md still counts\n");
    expect((await create(db, cwd, { kind: "command", scope: "user", name: "taken" })).status).toBe(409);
    expect((await create(db, cwd, { kind: "skill", scope: "user", name: "half" })).status).toBe(409);
    expect(readFileSync(path, "utf8")).toBe("mine\n");
  });

  test("bad names, kinds and scopes are 400; project scope without a project is 400", async () => {
    const { db, cwd } = makeProject(ctx.home);
    for (const name of ["Bad", "-x", "a_b", "a b", "../up", "x".repeat(65), "", 7]) {
      expect({ name, status: (await create(db, cwd, { kind: "skill", scope: "user", name })).status }).toEqual({ name, status: 400 });
    }
    expect((await create(db, cwd, { kind: "agent", scope: "user", name: "ok" })).status).toBe(400);
    expect((await create(db, cwd, { kind: "skill", scope: "local", name: "ok" })).status).toBe(400);
    expect((await create(db, null, { kind: "skill", scope: "project", name: "ok" })).status).toBe(400);
    expect(existsSync(join(ctx.claude, "skills"))).toBe(false);
  });

  test("a project .claude dir linked outside the project is 409 and nothing is written there", async () => {
    const { db, cwd } = makeProject(ctx.home);
    const outside = join(ctx.home, "elsewhere-claude");
    mkdirSync(outside, { recursive: true });
    symlinkSync(outside, join(cwd, ".claude"));
    expect((await create(db, cwd, { kind: "skill", scope: "project", name: "x" })).status).toBe(409);
    expect(readdirSync(outside)).toEqual([]);
  });

  test("read-only mode is 403", async () => {
    const { db, cwd } = makeProject(ctx.home);
    const res = await write(claudeExtModule, db, "POST", `/api/claude/skills/new${projectQuery(cwd)}`, { kind: "skill", scope: "user", name: "x" }, { session: RO });
    expect(res.status).toBe(403);
    expect(existsSync(join(ctx.claude, "skills", "x"))).toBe(false);
  });
});
