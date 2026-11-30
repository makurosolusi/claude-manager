import { describe, expect, test } from "bun:test";
import { chmodSync, linkSync, mkdirSync, readFileSync, realpathSync, renameSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileView, resolveFile } from "../src/claude/file.resolve.ts";
import { listSkills } from "../src/claude/md.catalog.ts";
import { listMemory } from "../src/claude/memory.read.ts";
import { writeMemoryFile } from "../src/claude/memory.write.ts";
import { readPinned, withPinned, type Judge } from "../src/claude/pinned.read.ts";
import { etagOf } from "../src/claude/text.file.ts";
import { claudeMemoryModule } from "../src/server/claude.memory.api.ts";
import type { ClaudeProject } from "../src/server/claude.types.ts";
import { get, makeProject, put, write } from "./claude.fixture.ts";
import { useTempHome } from "./test.home.ts";

const ctx = useTempHome();
const CHANGED = /file changed while reading; try again/;
const MAX = 1000;
const yes: Judge = () => true;
const refused = (p: Promise<unknown>) => expect(p).rejects.toThrow(CHANGED);
/** The path the kernel reports: the temp home may itself sit behind a link (/var -> /private/var). */
const readlinkReal = (path: string) => realpathSync.native(path);
const relink =(link: string, to: string) => { unlinkSync(link); symlinkSync(to, link); };

/** `<home>/pin/link -> real/`, with a same-named, same-sized file in `secret/`. */
function linked() {
  const dir = join(ctx.home, "pin");
  const real = put(join(dir, "real", "a.md"), "checked!");
  const secret = put(join(dir, "secret", "a.md"), "secret!!");
  symlinkSync(join(dir, "real"), join(dir, "link"));
  return { dir, real, secret, link: join(dir, "link"), path: join(dir, "link", "a.md") };
}

describe("readPinned", () => {
  test("reads through a link and judges the descriptor's real path; a missing file is undefined", async () => {
    const f = linked();
    const seen: string[] = [];
    expect(await readPinned(f.path, MAX, ({ real, nlink }) => seen.push(`${real} ${nlink}`) > 0)).toBe("checked!");
    expect(seen).toEqual([`${readlinkReal(f.real)} 1`]);
    expect(await readPinned(join(f.dir, "none.md"), MAX, yes)).toBeUndefined();
    await refused(readPinned(f.path, MAX, () => false));
  });

  test("out and back in around the open: the judge sees the outside file that was opened", async () => {
    const f = linked();
    const seen: string[] = [];
    await refused(readPinned(f.path, MAX, ({ real }) => seen.push(real) > 0, {
      beforeOpen: () => relink(f.link, dirname(f.secret)),
      afterOpen: () => relink(f.link, dirname(f.real)),
    }));
    expect(seen).toEqual([readlinkReal(f.secret)]);
  });

  test("a link that flips again while the judge runs changes nothing about what is judged", async () => {
    const f = linked();
    const seen: string[] = [];
    const judge: Judge = ({ real }) => {
      relink(f.link, dirname(f.secret));
      seen.push(real);
      return real === readlinkReal(f.real);
    };
    await refused(readPinned(f.path, MAX, judge, {
      beforeOpen: () => relink(f.link, dirname(f.secret)),
      afterOpen: () => relink(f.link, dirname(f.real)),
    }));
    expect(seen).toEqual([readlinkReal(f.secret)]);
  });

  test("a pipe, a deleted file and an editor's atomic save answer try again", async () => {
    const f = linked();
    await refused(readPinned(f.path, MAX, yes, { afterOpen: () => unlinkSync(f.real) }));
    put(f.real, "v1");
    await refused(readPinned(f.path, MAX, yes, { afterOpen: () => renameSync(put(`${f.real}.tmp`, "v2"), f.real) }));
    expect(await readPinned(f.path, MAX, yes)).toBe("v2");
    await refused(readPinned(f.path, MAX, yes, { afterOpen: () => { renameSync(f.real, `${f.real}~`); put(f.real, "v3"); } })); // vim's backup rename
    await refused(readPinned(f.path, MAX, yes, { beforeOpen: () => { unlinkSync(f.real); Bun.spawnSync(["mkfifo", f.real]); } }));
  });

  test("a write into the file while it is read answers try again", async () => {
    const f = linked();
    await refused(withPinned(f.path, yes, async () => writeFileSync(f.real, "longer than before")));
  });
});

describe("the Claude page's reads", () => {
  function setup() {
    const { db, cwd } = makeProject(ctx.home);
    const project: ClaudeProject = { cwd, root: cwd, name: "proj", path_display: "~/code/proj", manager: false };
    const out = put(join(ctx.home, "elsewhere", "notes.md"), "outside text\n");
    return { db, cwd, project, out };
  }
  const q = (cwd: string) => `project=${encodeURIComponent(cwd)}`;

  test("A-B-A on a rule, an import, CLAUDE.md and a skill is refused", async () => {
    const { cwd, project, out } = setup();
    const inside = put(join(cwd, "inside.md"), "inside text\n");
    const paths = [join(cwd, "CLAUDE.md"), join(cwd, "imp.md"), join(cwd, ".claude", "rules", "r.md"), join(cwd, ".claude", "skills", "s", "SKILL.md")];
    put(inside, "inside @imp.md\n");
    for (const p of paths) { mkdirSync(dirname(p), { recursive: true }); symlinkSync(inside, p); }
    const ids = [...(await listMemory(cwd)), ...(await listSkills(project))].filter((e) => ["CLAUDE.md", "imp.md", "r.md", "s"].includes(e.name) && e.scope === "project");
    expect(ids.map((e) => e.name).sort()).toEqual(["CLAUDE.md", "imp.md", "r.md", "s"]);
    for (const e of ids) {
      const file = (await resolveFile(project, e.id))!;
      expect((await fileView(file)).text).toBe("inside @imp.md\n");
      await refused(fileView(file, { beforeOpen: () => relink(file.path, out), afterOpen: () => relink(file.path, inside) }));
      await refused(fileView(file, { beforeOpen: () => relink(file.path, out) })); // stays outside: never read
      relink(file.path, inside);
      await refused(fileView(file, { beforeOpen: () => linkSync(inside, `${inside}.hard`) }));
      unlinkSync(`${inside}.hard`);
    }
  });

  test("the save's read-before-write refuses the same swap and an atomic save, and writes nothing", async () => {
    const { cwd, out } = setup();
    const inside = put(join(cwd, "inside.md"), "inside text\n");
    const path = join(cwd, "CLAUDE.md");
    symlinkSync(inside, path);
    const save = (hooks?: Parameters<typeof writeMemoryFile>[5]) => writeMemoryFile(path, etagOf("outside text\n"), "new\n", "project", undefined, hooks);
    await refused(save({ beforeOpen: () => relink(path, out), afterOpen: () => relink(path, inside) }));
    await refused(save({ afterOpen: () => renameSync(put(`${inside}.tmp`, "editor\n"), inside) }));
    expect([readFileSync(inside, "utf8"), readFileSync(out, "utf8")]).toEqual(["editor\n", "outside text\n"]);
  });

  test("a file without read permission: listed with its flag, GET and PUT answer a clear 403, the rest still lists", async () => {
    if (process.getuid?.() === 0 || process.platform === "win32") return; // root reads a 000 file anyway
    const { db, cwd, project } = setup();
    const files = [put(join(cwd, "CLAUDE.md"), "a\n"), put(join(cwd, ".claude", "rules", "r.md"), "b\n"), put(join(cwd, ".claude", "skills", "s", "SKILL.md"), "c\n")];
    put(join(cwd, "CLAUDE.local.md"), "fine\n");
    for (const f of files) chmodSync(f, 0o000);
    try {
      const rows = [...(await listMemory(cwd)), ...(await listSkills(project))];
      const locked = rows.filter((e) => e.flags.includes("unreadable"));
      expect(locked.map((e) => e.name).sort()).toEqual(["CLAUDE.md", "r.md", "s"]);
      expect(rows.find((e) => e.name === "CLAUDE.local.md")!.flags).toEqual([]);
      for (const e of locked) {
        const calls = [await get(claudeMemoryModule, db, `/api/claude/file?${q(cwd)}&id=${e.id}`)];
        const route = e.kind === "claude-md" ? "memory" : "file";
        calls.push(await write(claudeMemoryModule, db, "PUT", `/api/claude/${route}?${q(cwd)}`, { id: e.id, text: "x" }, { headers: { "if-match": "none" } }));
        for (const res of calls) {
          expect(res.status).toBe(403);
          expect(((await res.json()) as { error: string }).error).toMatch(/can't be read \(permission denied\)/);
        }
      }
    } finally {
      for (const f of files) chmodSync(f, 0o600);
    }
  });

  test("a file deleted between the listing and the read is try again, not an empty view", async () => {
    const { cwd, project } = setup();
    const path = put(join(cwd, "CLAUDE.md"), "a\n");
    const id = (await listMemory(cwd)).find((e) => e.name === "CLAUDE.md" && e.scope === "project")!.id;
    const file = (await resolveFile(project, id))!;
    await refused(fileView(file, { beforeOpen: () => rmSync(path) }));
  });
});
