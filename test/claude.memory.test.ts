import type { Database } from "bun:sqlite";
import { beforeEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { knownProjects } from "../src/claude/claude.projects.ts";
import { listMemoryFiles } from "../src/claude/memory.read.ts";
import { listSkills } from "../src/claude/md.catalog.ts";
import { openDb } from "../src/db/db.schema.ts";
import { hostStatePath } from "../src/host/host.paths.ts";
import type { FileView, MdEntry } from "../src/server/claude.types.ts";
import { claudeMemoryModule as mod } from "../src/server/claude.memory.api.ts";
import type { WriteSession } from "../src/server/write.guard.ts";
import { useTempHome } from "./test.home.ts";
import { slash } from "./test.platform.ts";

const home = useTempHome();
const PORT = 5761;
const BASE = `http://127.0.0.1:${PORT}`;
const TOKEN = "t".repeat(64); // test-only token
const RW: WriteSession = { readOnly: false, token: TOKEN };
const RO: WriteSession = { readOnly: true, token: null };
const SECRET = "sk-ant-api03-abcdefghijklmnop"; // test-only
const NO_ID = "0000000000000000";
const KIB = 1024;
let cwd = "";
let db: Database;

const put = (file: string, content: string) => {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, content);
};

beforeEach(() => {
  cwd = join(home.home, "proj");
  mkdirSync(cwd, { recursive: true });
  put(hostStatePath(), JSON.stringify({ version: 1, managers: [{ cwd }], pins: {} }));
  db = openDb();
});

const url = (path: string, project: string | null = cwd, extra = "") =>
  new URL(`${BASE}/api/claude/${path}${project === null ? "" : `?project=${encodeURIComponent(project)}`}${extra}`);
const getJson = async <T>(path: string, project: string | null = cwd, extra = ""): Promise<{ status: number; body: T }> => {
  const res = (await mod.read(db, url(path, project, extra)))!;
  return { status: res.status, body: (await res.json()) as T };
};
const list = async (project: string | null = cwd) => (await getJson<MdEntry[]>("memory", project)).body;
const names = (rows: MdEntry[]) => rows.filter((r) => r.scope !== "managed").map((r) => slash(r.path_display));
/** Claude Code's projects/ folder name for a cwd, written out here (not the product's encodePath): every character but A-Z, a-z and 0-9 becomes "-". */
const claudeFolder = (cwd: string) => cwd.replace(/[^A-Za-z0-9]/g, "-");
const view = async (id: string) => (await getJson<FileView>("file", cwd, `&id=${id}`)).body;
const idOf = async (path: string) => (await list()).find((e) => e.path_display === path.replace(home.home, "~"))!.id;

function putReq(body: unknown, over: { etag?: string | null; token?: string | null; project?: string | null; session?: WriteSession } = {}) {
  const headers: Record<string, string> = { origin: BASE, "content-type": "application/json" };
  if (over.token !== null) headers["x-cm-token"] = over.token ?? TOKEN;
  if (over.etag !== null) headers["if-match"] = over.etag ?? "none";
  const req = new Request(url("memory", over.project === undefined ? cwd : over.project), { method: "PUT", headers, body: JSON.stringify(body) });
  return mod.write(req, db, "/api/claude/memory", over.session ?? RW, PORT);
}

describe("load order", () => {
  test("lists managed-free files: user, rules, ancestors root first, local, project rules, imports, memory", async () => {
    put(join(home.claude, "CLAUDE.md"), "# user\n");
    put(join(home.claude, "rules", "r.md"), "rule\n");
    put(join(home.home, "CLAUDE.md"), "# ancestor\n");
    put(join(cwd, "CLAUDE.md"), "# project\n@notes/n.md\n");
    put(join(cwd, ".claude", "CLAUDE.md"), "# dot\n");
    put(join(cwd, "CLAUDE.local.md"), "# local\n");
    put(join(cwd, ".claude", "rules", "x.md"), "rule\n");
    put(join(cwd, "notes", "n.md"), "# imported\n");
    put(join(home.claude, "projects", claudeFolder(cwd), "memory", "MEMORY.md"), "# memory\n");
    expect(names(await list())).toEqual([
      "~/.claude/CLAUDE.md", "~/.claude/rules/r.md", "~/CLAUDE.md", "~/proj/CLAUDE.md", "~/proj/.claude/CLAUDE.md",
      "~/proj/CLAUDE.local.md", "~/proj/.claude/rules/x.md", "~/proj/notes/n.md", `~/.claude/projects/${claudeFolder(cwd)}/memory/MEMORY.md`,
    ]);
    const rows = await list();
    expect(rows.at(-1)!.kind).toBe("memory");
    expect(rows.find((r) => r.name === "n.md")).toMatchObject({ kind: "import", depth: 1 });
  });

  test("no project lists only user files, and a missing MEMORY.md is not shown", async () => {
    put(join(home.claude, "CLAUDE.md"), "# user\n");
    const rows = await list(null);
    expect(names(rows)).toEqual(["~/.claude/CLAUDE.md"]);
    expect((await list()).some((r) => r.kind === "memory")).toBe(false);
  });
});

describe("imports", () => {
  test("follows at most 4 hops", async () => {
    put(join(cwd, "CLAUDE.md"), "@a1.md\n");
    for (let i = 1; i <= 5; i++) put(join(cwd, `a${i}.md`), `@a${i + 1}.md\n`);
    const imports = (await list()).filter((r) => r.kind === "import");
    expect(imports.map((r) => [r.name, r.depth])).toEqual([["a1.md", 1], ["a2.md", 2], ["a3.md", 3], ["a4.md", 4]]);
  });

  test("stops on a cycle and never lists a file twice", async () => {
    put(join(cwd, "CLAUDE.md"), "@c.md\n");
    put(join(cwd, "c.md"), "@CLAUDE.md and @c.md\n");
    const rows = await list();
    expect(rows.filter((r) => r.name === "c.md")).toHaveLength(1);
    expect(rows.filter((r) => slash(r.path_display) === "~/proj/CLAUDE.md")).toHaveLength(1);
  });

  test("ignores @ in code spans and fences, and mentions without a path", async () => {
    put(join(cwd, "CLAUDE.md"), "`@code.md` and @dev\n```\n@fence.md\n```\n@real.md\n");
    for (const f of ["code.md", "fence.md", "real.md"]) put(join(cwd, f), "x\n");
    expect((await list()).filter((r) => r.kind === "import").map((r) => r.name)).toEqual(["real.md"]);
  });
});

describe("AGENTS.md", () => {
  test("counts only when the directory has no CLAUDE.md", async () => {
    put(join(cwd, "AGENTS.md"), "# agents\n");
    expect((await list()).map((r) => r.name)).toContain("AGENTS.md");
    put(join(cwd, "CLAUDE.md"), "# claude\n");
    expect((await list()).map((r) => r.name)).not.toContain("AGENTS.md");
  });
});

describe("PUT /memory", () => {
  test("creates a canonical file with etag none, backs up on the next edit and answers the new view", async () => {
    const id = (await list()).find((r) => slash(r.path_display) === "~/proj/CLAUDE.md")!.id;
    expect((await list()).find((r) => r.id === id)).toMatchObject({ editable: true, flags: ["missing"] });
    const first = await putReq({ id, text: "# hello\n" });
    expect(first.status).toBe(200);
    expect(readFileSync(join(cwd, "CLAUDE.md"), "utf8")).toBe("# hello\n");
    const v = (await first.json()) as FileView;
    expect(v).toMatchObject({ editable: true, masked: false, text: "# hello\n" });
    const second = await putReq({ id, text: "# two\n" }, { etag: v.etag });
    expect(second.status).toBe(200);
    expect(readdirSync(join(home.app, "backups")).some((f) => /-claude-md-project-[0-9a-f]{8}-CLAUDE\.md$/.test(f))).toBe(true);
  });

  test("answers 412 when stale and 428 without If-Match", async () => {
    put(join(cwd, "CLAUDE.md"), "# a\n");
    const id = await idOf(join(cwd, "CLAUDE.md"));
    expect((await putReq({ id, text: "x" }, { etag: "stale" })).status).toBe(412);
    expect((await putReq({ id, text: "x" }, { etag: null })).status).toBe(428);
    expect(readFileSync(join(cwd, "CLAUDE.md"), "utf8")).toBe("# a\n");
  });

  test("edits only canonical ids: an import is 409, an unknown id 404, bad input 400", async () => {
    put(join(cwd, "CLAUDE.md"), "@i.md\n");
    put(join(cwd, "i.md"), "# i\n");
    const imp = await idOf(join(cwd, "i.md"));
    const res = await putReq({ id: imp, text: "x" }, { etag: (await view(imp)).etag });
    expect(res.status).toBe(409);
    expect(readFileSync(join(cwd, "i.md"), "utf8")).toBe("# i\n");
    expect((await putReq({ id: NO_ID, text: "x" })).status).toBe(404);
    expect((await putReq({ id: "../etc/passwd", text: "x" })).status).toBe(400);
    expect((await putReq({ id: imp, text: 5 })).status).toBe(400);
  });

  test("rejects text over 60 KiB with 413", async () => {
    const id = await idOf(join(cwd, "CLAUDE.md"));
    expect((await putReq({ id, text: "a".repeat(60 * KIB + 1) })).status).toBe(413);
    expect((await putReq({ id, text: "a".repeat(60 * KIB) })).status).toBe(200);
  });

  test("a project that is not known is 404", async () => {
    put(join(cwd, "CLAUDE.md"), "# a\n");
    const id = await idOf(join(cwd, "CLAUDE.md"));
    expect((await putReq({ id, text: "x" }, { project: join(home.home, "other") })).status).toBe(404);
    expect((await getJson("memory", join(home.home, "other"))).status).toBe(404);
  });

  test("the write guard: no token and read-only mode are 403 and write nothing", async () => {
    put(join(cwd, "CLAUDE.md"), "# a\n");
    const id = await idOf(join(cwd, "CLAUDE.md"));
    expect((await putReq({ id, text: "x" }, { token: null })).status).toBe(403);
    expect((await putReq({ id, text: "x" }, { session: RO })).status).toBe(403);
    expect(readFileSync(join(cwd, "CLAUDE.md"), "utf8")).toBe("# a\n");
    expect(existsSync(join(home.app, "backups"))).toBe(false);
  });
});

describe("GET /file", () => {
  test("a secret-bearing file is served masked, is not editable and cannot be saved", async () => {
    put(join(cwd, "CLAUDE.md"), `# notes\nkey ${SECRET}\n`);
    const id = await idOf(join(cwd, "CLAUDE.md"));
    const res = (await mod.read(db, url("file", cwd, `&id=${id}`)))!;
    const raw = await res.text();
    expect(raw).not.toContain(SECRET);
    const v = JSON.parse(raw) as FileView;
    expect(v).toMatchObject({ masked: true, editable: false, reason: "looks like it holds a secret; edit it in your editor" });
    expect(v.text).toContain("[masked]");
    expect((await list()).find((r) => r.id === id)!.flags).toContain("secret");
    const save = await putReq({ id, text: v.text }, { etag: v.etag });
    expect(save.status).toBe(409);
    expect(readFileSync(join(cwd, "CLAUDE.md"), "utf8")).toContain(SECRET);
  });

  test("resolves skill ids from the catalog (a plain user skill is editable via PUT /file), and rejects bad or unknown ids", async () => {
    put(join(home.claude, "skills", "demo", "SKILL.md"), "---\ndescription: demo\n---\nbody\n");
    const project = knownProjects(db).find((p) => p.cwd === cwd)!;
    const skill = (await listSkills(project)).find((s) => s.name === "demo")!;
    const v = (await getJson<FileView>("file", cwd, `&id=${skill.id}`)).body;
    expect(v).toMatchObject({ id: skill.id, editable: true, masked: false });
    expect(v.text).toContain("body");
    expect((await getJson("file", cwd, `&id=${NO_ID}`)).status).toBe(404);
    expect((await getJson("file", cwd, "&id=zz")).status).toBe(400);
  });
});

describe("line counts and prose masking", () => {
  const SHA = "0123456789abcdef0123456789abcdef01234567"; // test-only: 40 lowercase hex, a git sha

  test("memory and skill rows carry a line count; a trailing newline adds none, a missing file has 0", async () => {
    put(join(cwd, "CLAUDE.md"), "a\nb\nc\n");
    put(join(home.claude, "skills", "demo", "SKILL.md"), "---\ndescription: demo\n---\nbody");
    const rows = await list();
    expect(rows.find((e) => slash(e.path_display) === "~/proj/CLAUDE.md")!.lines).toBe(3);
    expect(rows.find((e) => slash(e.path_display) === "~/.claude/CLAUDE.md")!.lines).toBe(0); // canonical but missing
    const project = knownProjects(db).find((p) => p.cwd === cwd)!;
    expect((await listSkills(project)).find((s) => s.name === "demo")!.lines).toBe(4);
  });

  test("a git sha in prose does not mark a CLAUDE.md secret or read-only; a real key still does", async () => {
    put(join(cwd, "CLAUDE.md"), `# Notes\nFixed in commit ${SHA}, see session 123e4567-e89b-12d3-a456-426614174000.\n`);
    let row = (await list()).find((e) => slash(e.path_display) === "~/proj/CLAUDE.md")!;
    expect(row.flags).not.toContain("secret");
    expect(row.editable).toBe(true);
    put(join(cwd, "CLAUDE.md"), `# Notes\nkey ${SECRET}\n`);
    row = (await list()).find((e) => slash(e.path_display) === "~/proj/CLAUDE.md")!;
    expect(row.flags).toContain("secret");
    expect(row.editable).toBe(false);
  });
});

test("auto memory is read from Claude Code's folder name: dots, underscores and separators all become -", async () => {
  put(join(home.claude, "projects", "-u-my-proj-x", "memory", "MEMORY.md"), "# memory\n"); // as Claude Code names /u/my.proj_x
  const rows = await listMemoryFiles("/u/my.proj_x");
  expect(rows.filter((r) => r.entry.kind === "memory").map((r) => slash(r.entry.path_display))).toEqual(["~/.claude/projects/-u-my-proj-x/memory/MEMORY.md"]);
});
