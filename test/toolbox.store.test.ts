import { describe, expect, test } from "bun:test";
import { appendFileSync, lstatSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { appendEvent, readHistory } from "../src/toolbox/store.history.ts";
import { listTools, listVersions, toolDir } from "../src/toolbox/store.paths.ts";
import { loadVersion } from "../src/toolbox/store.read.ts";
import { writeVersion, type NewVersion } from "../src/toolbox/store.write.ts";
import { useTempHome } from "./test.home.ts";

const ctx = useTempHome();

const input = (over: Partial<NewVersion> = {}): NewVersion => ({
  manifest: {
    id: "count-lines", purpose: { en: "Counts lines", id: "Menghitung baris" }, group: "files", usedBy: ["coder"],
    args: [{ name: "text", does: "the text" }], timeoutS: 10, reach: { project: "none", network: false, hosts: [], secrets: [] },
  },
  files: { "main.sh": "wc -l\n" },
  cases: [{ args: [], stdin: "a\n", exit: 0, stdout: ["1"] }],
  by: { agentType: "toolsmith", managerId: "m1", device: "d1", agentId: "a1" },
  project: "demo",
  why: "needed twice",
  ...over,
});

const mode = (p: string) => lstatSync(p).mode & 0o777;

describe("toolbox store", () => {
  test("writes versions that load back, with a stable uid and tight modes", () => {
    const one = writeVersion(input());
    const two = writeVersion(input({ files: { "main.sh": "wc -l # v2\n", "lib/words.txt": "x" } }));
    expect([one.version, two.version]).toEqual([1, 2]);
    expect(two.uid).toBe(one.uid);
    const loaded = loadVersion("count-lines", 2);
    expect(loaded.sha256).toBe(two.sha256);
    expect(loaded.entry).toBe("main.sh");
    expect(loaded.files["lib/words.txt"]).toBe("x");
    expect(loaded.manifest.version).toBe(2);
    expect(mode(loaded.dir)).toBe(0o700);
    expect(mode(join(loaded.dir, "main.sh"))).toBe(0o600);
    expect(mode(join(toolDir("count-lines"), "history.jsonl"))).toBe(0o600);
    expect(readFileSync(join(toolDir("count-lines"), "history.jsonl"), "utf8")).not.toContain(ctx.home);
    expect(listTools()).toEqual(["count-lines"]);
  });

  test("refuses a version whose files changed", () => {
    writeVersion(input());
    const { dir } = loadVersion("count-lines", 1);
    writeFileSync(join(dir, "main.sh"), "wc -c\n");
    expect(() => loadVersion("count-lines", 1)).toThrow("count-lines v1: files changed");
    writeFileSync(join(dir, "main.sh"), "wc -l\n");
    writeFileSync(join(dir, "extra.sh"), "");
    expect(() => loadVersion("count-lines", 1)).toThrow("sha256 mismatch");
  });

  test("refuses path traversal and bad names", () => {
    for (const path of ["../x.sh", "/etc/x", "a/../../x", ".hidden", "a\\b", "server.pem", ".env", "credentials.json", "Tool.json"])
      expect(() => writeVersion(input({ files: { "main.sh": "", [path]: "" } }))).toThrow(path.slice(0, 1));
    expect(() => loadVersion("../x", 1)).toThrow("bad tool id");
    expect(() => loadVersion("count-lines", 1.5)).toThrow("bad version number");
    expect(listTools()).toEqual([]);
  });

  test("refuses a symlink inside a version and in place of one", () => {
    writeVersion(input());
    const { dir } = loadVersion("count-lines", 1);
    symlinkSync("/etc/hosts", join(dir, "hosts"));
    expect(() => loadVersion("count-lines", 1)).toThrow("hosts is a symbolic link");
    rmSync(dir, { recursive: true });
    symlinkSync(ctx.home, dir);
    expect(() => loadVersion("count-lines", 1)).toThrow("symbolic link");
  });

  test("validates the manifest, the entry, the cases and the limits", () => {
    const m = input().manifest;
    expect(() => writeVersion(input({ manifest: { ...m, purpose: { en: "x", id: "" } } }))).toThrow("purpose.id");
    expect(() => writeVersion(input({ cases: [] }))).toThrow("at least one");
    expect(() => writeVersion(input({ files: { "other.sh": "" } }))).toThrow("exactly one");
    expect(() => writeVersion(input({ files: { "main.sh": "x".repeat(200_001) } }))).toThrow("at most");
    expect(() => writeVersion(input({ project: "/srv/app" }))).toThrow("absolute path");
    expect(listVersions("count-lines")).toEqual([]);
  });

  test("a tool with network names its hosts: plain names, optional port", () => {
    const m = input().manifest;
    const write = (hosts: string[], network = true) => writeVersion(input({ manifest: { ...m, reach: { ...m.reach, network, hosts } } }));
    for (const hosts of [[], ["*"], ["*.example.com"], ["127.0.0.1"], ["[::1]"], ["a.example.com", "10.0.0.1:80"], ["example.com:0"], ["https://example.com"]])
      expect(() => write(hosts)).toThrow("reach.hosts");
    expect(listVersions("count-lines")).toEqual([]);
    expect(write(["example.com", "api.example.com:8443"]).version).toBe(1);
  });

  test("the scrub refuses a secret and names the file, not the value", () => {
    const fake = `ghp_${"a1B2".repeat(9)}`;
    let message = "";
    try {
      writeVersion(input({ files: { "main.sh": `echo ok\nT=${fake}\n` } }));
    } catch (err) {
      message = (err as Error).message;
    }
    expect(message).toContain("main.sh:2 secret");
    expect(message.includes(fake)).toBe(false);
  });

  test("names a broken history line and keeps appending after a cut one", () => {
    const { sha256 } = writeVersion(input());
    const file = join(toolDir("count-lines"), "history.jsonl");
    appendFileSync(file, '{"cut');
    const by = input().by;
    appendEvent({ id: "count-lines", version: 1, event: "tested", by, project: "demo", why: "ran cases", sha256, reach: input().manifest.reach, ok: true });
    const history = readHistory("count-lines");
    expect(history.broken).toEqual([{ line: 2, why: "not valid JSON" }]);
    expect(history.events.map((e) => e.event)).toEqual(["created", "tested"]);
    expect(loadVersion("count-lines", 1).broken).toHaveLength(1);
  });

  test("records events only for a written version with its own hash", () => {
    writeVersion(input());
    const e = { id: "count-lines", version: 1, event: "approved" as const, by: input().by, project: "demo", why: "yes", sha256: "0".repeat(64), reach: input().manifest.reach };
    expect(() => appendEvent(e)).toThrow("differs");
    expect(() => appendEvent({ ...e, version: 9 })).toThrow("no such recorded version");
    expect(() => appendEvent({ ...e, event: "created" })).toThrow("writing a version");
  });

  test("ignores Finder's .DS_Store file, not a folder or link of that name", () => {
    const { sha256 } = writeVersion(input());
    const { dir } = loadVersion("count-lines", 1);
    const junk = join(dir, ".DS_Store");
    writeFileSync(junk, "finder");
    const loaded = loadVersion("count-lines", 1);
    expect([loaded.sha256, ".DS_Store" in loaded.files]).toEqual([sha256, false]);
    rmSync(junk);
    mkdirSync(junk);
    expect(() => loadVersion("count-lines", 1)).toThrow(".DS_Store");
    rmSync(junk, { recursive: true });
    symlinkSync("/etc/hosts", junk);
    expect(() => loadVersion("count-lines", 1)).toThrow("symbolic link");
  });

  test("a write that fails for another reason shows that error", () => {
    // "a" is a file and a folder at once: EEXIST, though no version holds the number.
    expect(() => writeVersion(input({ files: { "main.sh": "", a: "", "a/b": "" } }))).toThrow("could not write");
    expect(listVersions("count-lines")).toEqual([]);
  });

  test("an unconfined yes is recorded only on an approval", () => {
    const { sha256 } = writeVersion(input());
    const e = { id: "count-lines", version: 1, event: "approved" as const, by: input().by, project: "demo", why: "yes", sha256, reach: input().manifest.reach, unconfined: true as const };
    appendEvent(e);
    expect(readHistory("count-lines").events.at(-1)?.unconfined).toBe(true);
    expect(() => appendEvent({ ...e, event: "tested" })).toThrow("unconfined");
  });

  test("parallel writers each get their own version", async () => {
    const script = join(ctx.home, "writer.ts");
    const store = join(import.meta.dir, "../src/toolbox/store.write.ts");
    writeFileSync(script, `import { writeVersion } from ${JSON.stringify(store)};
await Bun.sleep(Math.max(0, Number(process.argv[2]) - Date.now()));
for (let i = 0; i < 5; i++) console.log(writeVersion(${JSON.stringify(input())}).version);
`);
    const start = String(Date.now() + 500);
    const runs = [0, 1].map(() => Bun.spawn([process.execPath, script, start], { env: { ...process.env }, stdout: "pipe", stderr: "inherit" }));
    const got = await Promise.all(runs.map(async (p) => {
      const out = await new Response(p.stdout).text();
      expect(await p.exited).toBe(0);
      return out.trim().split("\n").map(Number);
    }));
    expect(got.flat().sort((a, b) => a - b)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
    for (const v of listVersions("count-lines")) expect(loadVersion("count-lines", v).manifest.version).toBe(v);
    expect(new Set(listVersions("count-lines").map((v) => loadVersion("count-lines", v).manifest.uid)).size).toBe(1);
  });
});
