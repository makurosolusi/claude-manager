import { describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, realpathSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { CliError } from "../src/cli.error.ts";
import { applyOp, FileError, listDir, MAX_TEXT_BYTES, rawFile, readText, writeText } from "../src/server/workspace.files.ts";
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

describe("path confinement", () => {
  test("refuses .., absolute paths, a symlink out and .git on every operation", () => {
    const root = project();
    const out = join(ctx.home, "outside");
    mkdirSync(out);
    writeFileSync(join(out, "secret.txt"), "s");
    symlinkSync(out, join(root, "link"));
    writeFileSync(join(root, "a.txt"), "a");
    const attempts: (() => unknown)[] = [
      () => readText(root, "../x"), () => readText(root, "/etc/passwd"), () => readText(root, "link/secret.txt"),
      () => listDir(root, "..", null, null), () => writeText(root, "../x", "t", "*"), () => writeText(root, ".git/config", "t", "*"),
      () => rawFile(root, "link/secret.txt"), () => applyOp(root, { op: "create", path: ".git/hooks/pre-commit" }),
      () => applyOp(root, { op: "rename", from: "a.txt", to: ".git/a" }), () => applyOp(root, { op: "delete", path: ".git", confirm: true }),
      () => applyOp(root, { op: "mkdir", path: "link/new" }),
    ];
    for (const run of attempts) expect(status(errOf(run))).toBe(400);
    expect(existsSync(join(out, "new"))).toBe(false);
  });

  test("the project folder itself cannot be deleted or renamed", () => {
    const root = project();
    expect(status(errOf(() => applyOp(root, { op: "delete", path: ".", confirm: true })))).toBe(400);
    expect(status(errOf(() => applyOp(root, { op: "delete", path: "", confirm: true })))).toBe(400);
  });
});

describe("listDir", () => {
  test("folders first, numeric order, .git hidden, outside links blocked, paged", () => {
    const root = project();
    const out = join(ctx.home, "outside");
    mkdirSync(out);
    mkdirSync(join(root, "zdir"));
    for (const n of ["file10.txt", "file2.txt", "b.txt"]) writeFileSync(join(root, n), "x");
    symlinkSync(out, join(root, "escape"));
    symlinkSync(join(root, "b.txt"), join(root, "inside-link"));
    const all = listDir(root, "", null, null);
    expect(all.items.map((i) => `${i.kind}:${i.name}`)).toEqual(["dir:zdir", "file:b.txt", "blocked:escape", "file:file2.txt", "file:file10.txt", "file:inside-link"]);
    expect(all.items.find((i) => i.name === ".git")).toBeUndefined();
    const escape = all.items.find((i) => i.name === "escape")!;
    expect([escape.kind, escape.size, escape.mtime]).toEqual(["blocked", null, null]);
    const first = listDir(root, "", null, 2);
    expect(first.items).toHaveLength(2);
    expect(first.next).toBe("2");
    expect(listDir(root, "", first.next, 100).items.map((i) => i.name)).toEqual(all.items.slice(2).map((i) => i.name));
  });

  test("404 for a missing folder, 400 for a file or a bad limit", () => {
    const root = project();
    writeFileSync(join(root, "f"), "x");
    expect(status(errOf(() => listDir(root, "nope", null, null)))).toBe(404);
    expect(status(errOf(() => listDir(root, "f", null, null)))).toBe(400);
    expect(status(errOf(() => listDir(root, "", null, 1001)))).toBe(400);
  });
});

describe("readText and writeText", () => {
  test("round-trips with an etag and rejects binary and oversize files", () => {
    const root = project();
    writeFileSync(join(root, "a.txt"), "héllo");
    const got = readText(root, "a.txt");
    expect(got.text).toBe("héllo");
    expect(got.etag).toBe(new Bun.CryptoHasher("sha1").update(readFileSync(join(root, "a.txt"))).digest("hex"));
    writeFileSync(join(root, "bin"), new Uint8Array([65, 0, 66]));
    writeFileSync(join(root, "latin"), new Uint8Array([0xff, 0xfe, 0x41, 0x80]));
    writeFileSync(join(root, "big.txt"), "x".repeat(MAX_TEXT_BYTES + 1));
    expect(errOf(() => readText(root, "bin"))).toMatchObject({ status: 415, code: "binary" });
    expect(errOf(() => readText(root, "latin"))).toMatchObject({ status: 415, code: "binary" });
    expect(errOf(() => readText(root, "big.txt"))).toMatchObject({ status: 413, code: "too-large" });
    expect(readText(root, "a.txt").size).toBe(6);
    expect(status(errOf(() => readText(root, "missing")))).toBe(404);
  });

  test("a stale etag is a 409 carrying the current one; * overwrites; a gone file needs *", () => {
    const root = project();
    writeFileSync(join(root, "a.txt"), "one");
    const { etag } = readText(root, "a.txt");
    writeFileSync(join(root, "a.txt"), "two"); // someone else saved
    const e = errOf(() => writeText(root, "a.txt", "mine", etag)) as FileError;
    expect([e.status, e.code, e.extra?.etag]).toEqual([409, "changed-since", readText(root, "a.txt").etag]);
    expect(readFileSync(join(root, "a.txt"), "utf8")).toBe("two");
    writeText(root, "a.txt", "mine", "*");
    expect(readFileSync(join(root, "a.txt"), "utf8")).toBe("mine");
    const ok = writeText(root, "a.txt", "next", readText(root, "a.txt").etag);
    expect(ok.etag).toBe(readText(root, "a.txt").etag);
    expect(status(errOf(() => writeText(root, "gone.txt", "x", ok.etag)))).toBe(404);
    writeText(root, "gone.txt", "x", "*");
    expect(readFileSync(join(root, "gone.txt"), "utf8")).toBe("x");
  });

  test("text over 2 MiB and a non-string are refused before anything is written", () => {
    const root = project();
    expect(errOf(() => writeText(root, "big.txt", "x".repeat(MAX_TEXT_BYTES + 1), "*"))).toMatchObject({ status: 413, code: "too-large" });
    expect(status(errOf(() => writeText(root, "n.txt", 5, "*")))).toBe(400);
    expect(existsSync(join(root, "big.txt"))).toBe(false);
  });
});

describe("rawFile", () => {
  test("sniffs png by bytes, not by name; others have no image type", () => {
    const root = project();
    writeFileSync(join(root, "pic.svg"), new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0]));
    writeFileSync(join(root, "real.png"), "<svg onload=x>");
    expect(rawFile(root, "pic.svg").image?.mediaType).toBe("image/png");
    expect(rawFile(root, "real.png").image).toBeNull();
  });
});

describe("applyOp", () => {
  test("never overwrites: create, mkdir and rename onto an existing name are 409 exists", () => {
    const root = project();
    writeFileSync(join(root, "a.txt"), "a");
    writeFileSync(join(root, "b.txt"), "b");
    mkdirSync(join(root, "d"));
    for (const op of [{ op: "create", path: "a.txt" }, { op: "mkdir", path: "d" }, { op: "rename", from: "a.txt", to: "b.txt" }] as const) {
      expect(errOf(() => applyOp(root, op))).toMatchObject({ status: 409, code: "exists" });
    }
    expect(readFileSync(join(root, "a.txt"), "utf8")).toBe("a");
    expect(readFileSync(join(root, "b.txt"), "utf8")).toBe("b");
  });

  test("create, mkdir and rename work; a missing parent is 404", () => {
    const root = project();
    expect(applyOp(root, { op: "mkdir", path: "d" })).toEqual({ path: "d", created: true });
    applyOp(root, { op: "create", path: "d/n.txt", text: "hi" });
    expect(applyOp(root, { op: "rename", from: "d/n.txt", to: "d/m.txt" })).toEqual({ path: "d/m.txt", created: false });
    expect(readFileSync(join(root, "d/m.txt"), "utf8")).toBe("hi");
    expect(status(errOf(() => applyOp(root, { op: "create", path: "no/such/f" })))).toBe(404);
    expect(status(errOf(() => applyOp(root, { op: "rename", from: "ghost", to: "x" })))).toBe(404);
  });

  test("delete asks for confirmation with the count, then deletes", () => {
    const root = project();
    mkdirSync(join(root, "d/e"), { recursive: true });
    writeFileSync(join(root, "d/e/f.txt"), "x");
    writeFileSync(join(root, "one.txt"), "x");
    expect(errOf(() => applyOp(root, { op: "delete", path: "d" }))).toMatchObject({ status: 409, code: "confirm", extra: { count: 3 } });
    expect(existsSync(join(root, "d"))).toBe(true);
    applyOp(root, { op: "delete", path: "d", confirm: true });
    expect(existsSync(join(root, "d"))).toBe(false);
    expect(errOf(() => applyOp(root, { op: "delete", path: "one.txt" }))).toMatchObject({ code: "confirm", extra: { count: 1 } });
    applyOp(root, { op: "delete", path: "one.txt", confirm: true });
    expect(existsSync(join(root, "one.txt"))).toBe(false);
  });

  test("deleting a symlink inside the project removes the link only", () => {
    const root = project();
    writeFileSync(join(root, "t.txt"), "keep");
    symlinkSync(join(root, "t.txt"), join(root, "l"));
    applyOp(root, { op: "delete", path: "l", confirm: true });
    expect(readFileSync(join(root, "t.txt"), "utf8")).toBe("keep");
  });
});
