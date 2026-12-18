import { describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { CliError } from "../src/cli.error.ts";
import { makeFilesModule } from "../src/server/workspace.files.api.ts";
import { copyItem, freeName, MAX_COPY_ENTRIES } from "../src/server/workspace.files.copy.ts";
import { FileError } from "../src/server/workspace.files.ts";
import { BASE, makeProject, PORT, RW, TOKEN } from "./claude.fixture.ts";
import { useTempHome } from "./test.home.ts";

const ctx = useTempHome();
const project = () => {
  const root = join(ctx.home, "code", "p");
  mkdirSync(join(root, ".git"), { recursive: true });
  return realpathSync(root);
};
const errOf = (fn: () => unknown) => {
  try {
    fn();
  } catch (e) {
    return e as FileError | CliError;
  }
  throw new Error("expected an error");
};
const status = (e: FileError | CliError) => (e instanceof FileError ? e.status : 400);

describe("copy / duplicate", () => {
  test("a free name is kept; a clash gets ' copy', then ' copy 2', before the extension", () => {
    const root = project();
    mkdirSync(join(root, "sub"));
    writeFileSync(join(root, "a.txt"), "A");
    expect(copyItem(root, { op: "copy", from: "a.txt", dir: "sub" }).path).toBe("sub/a.txt"); // paste into another folder: same name
    expect(copyItem(root, { op: "copy", from: "a.txt", dir: "" }).path).toBe("a copy.txt"); // duplicate: same folder
    expect(copyItem(root, { op: "copy", from: "a.txt", dir: "" }).path).toBe("a copy 2.txt");
    expect(readFileSync(join(root, "a copy.txt"), "utf8")).toBe("A");
    expect(freeName("Makefile", false, (n) => n === "Makefile")).toBe("Makefile copy");
    expect(freeName(".env", false, (n) => n === ".env")).toBe(".env copy"); // a dotfile has no extension
    expect(freeName("v1.2", true, (n) => n === "v1.2")).toBe("v1.2 copy"); // a folder's dot is not an extension
  });

  test("a folder is copied whole, without links or .git, and keeps working after a clash", () => {
    const root = project();
    const outside = join(ctx.home, "outside");
    mkdirSync(outside);
    writeFileSync(join(outside, "secret"), "s");
    mkdirSync(join(root, "d", "inner"), { recursive: true });
    mkdirSync(join(root, "d", ".git"));
    writeFileSync(join(root, "d", "inner", "f.txt"), "F");
    writeFileSync(join(root, "d", ".git", "config"), "token");
    symlinkSync(outside, join(root, "d", "link"));
    expect(copyItem(root, { op: "copy", from: "d", dir: "" }).path).toBe("d copy");
    expect(readFileSync(join(root, "d copy", "inner", "f.txt"), "utf8")).toBe("F");
    expect(readdirSync(join(root, "d copy")).sort()).toEqual(["inner"]);
    expect(copyItem(root, { op: "copy", from: "d", dir: "" }).path).toBe("d copy 2");
  });

  test("guards: .., .git, a symlink out, the project folder, a folder into itself, a missing source or target", () => {
    const root = project();
    const outside = join(ctx.home, "outside");
    mkdirSync(outside);
    writeFileSync(join(outside, "secret"), "s");
    symlinkSync(outside, join(root, "link"));
    symlinkSync(join(outside, "secret"), join(root, "filelink"));
    mkdirSync(join(root, "d", "in"), { recursive: true });
    writeFileSync(join(root, "a.txt"), "a");
    const attempts: [() => unknown, number][] = [
      [() => copyItem(root, { op: "copy", from: "../x", dir: "" }), 400],
      [() => copyItem(root, { op: "copy", from: "a.txt", dir: ".." }), 400],
      [() => copyItem(root, { op: "copy", from: ".git/config", dir: "" }), 400],
      [() => copyItem(root, { op: "copy", from: "a.txt", dir: ".git" }), 400],
      [() => copyItem(root, { op: "copy", from: "link/secret", dir: "" }), 400],
      [() => copyItem(root, { op: "copy", from: "a.txt", dir: "link" }), 400],
      [() => copyItem(root, { op: "copy", from: "filelink", dir: "" }), 400],
      [() => copyItem(root, { op: "copy", from: "", dir: "d" }), 400],
      [() => copyItem(root, { op: "copy", from: "d", dir: "d/in" }), 400],
      [() => copyItem(root, { op: "copy", from: "nope", dir: "" }), 404],
      [() => copyItem(root, { op: "copy", from: "a.txt", dir: "missing" }), 404],
      [() => copyItem(root, { op: "copy", from: "a.txt", dir: "a.txt" }), 400],
    ];
    for (const [run, want] of attempts) expect(status(errOf(run))).toBe(want);
    expect(existsSync(join(outside, "a.txt"))).toBe(false);
    expect(readdirSync(root).sort()).toEqual([".git", "a.txt", "d", "filelink", "link"]); // nothing was left behind
  });

  test("a folder over the entry limit is refused before anything is written", () => {
    const root = project();
    mkdirSync(join(root, "big"));
    for (let i = 0; i <= MAX_COPY_ENTRIES; i++) writeFileSync(join(root, "big", `f${i}`), "");
    const e = errOf(() => copyItem(root, { op: "copy", from: "big", dir: "" }));
    expect([status(e), existsSync(join(root, "big copy"))]).toEqual([413, false]);
  });
});

describe("POST /files/ops copy", () => {
  const send = (mod: ReturnType<typeof makeFilesModule>, db: never, cwd: string, body: unknown) => {
    const url = new URL(`${BASE}/api/workspace/files/ops?${new URLSearchParams({ root: cwd })}`);
    return mod.write(new Request(url, { method: "POST", headers: { origin: BASE, "x-cm-token": TOKEN, "content-type": "application/json" }, body: JSON.stringify(body) }), db, url.pathname, RW, PORT);
  };

  test("copies under a free name with a Undo-tracked 201, and refuses a bad body or an escape", async () => {
    const { db, cwd } = makeProject(ctx.home);
    const mod = makeFilesModule(async () => ({ tracked: true }) as never);
    writeFileSync(join(cwd, "a.txt"), "A");
    const ok = await send(mod, db as never, cwd, { op: "copy", from: "a.txt", dir: "" });
    expect([ok.status, (await ok.json() as { path: string }).path]).toEqual([201, "a copy.txt"]);
    expect(existsSync(join(cwd, "a copy.txt"))).toBe(true);
    expect((await send(mod, db as never, cwd, { op: "copy", from: "a.txt" })).status).toBe(400);
    expect((await send(mod, db as never, cwd, { op: "copy", from: "../a.txt", dir: "" })).status).toBe(400);
    expect((await send(mod, db as never, cwd, { op: "copy", from: "a.txt", dir: ".git" })).status).toBe(400);
  });
});
