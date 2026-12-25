import { expect, test } from "bun:test";
import { mkdirSync, readdirSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { argvHash, ASKED_BATCH_MS, claimPermit, dropAsked, PERMIT_TTL_MS, type Permit, writePermit } from "../src/toolbox/toolbox.permit.ts";
import { useTempHome } from "./test.home.ts";

const ctx = useTempHome();
const dir = () => join(process.env.CLAUDE_MANAGER_HOME!, "toolbox", ".permits");
const HASH = argvHash(["run", "t1", "--"]);
const permit = (over: Partial<Permit> = {}): Permit =>
  ({ v: 1, session: "s", managerId: "m", cwd: ctx.home, verb: "run", id: "t1", version: 1, sha256: "a".repeat(64), reach: { project: "none", network: false, hosts: [], secrets: [] }, argvHash: HASH, at: new Date().toISOString(), ...over });
const claim = (hash = HASH, now?: number) => claimPermit(hash, ctx.home, now);

test("a permit is used once, is private and fits only its words", () => {
  writePermit(permit({ agentType: "coder" }));
  expect(statSync(dir()).mode & 0o777).toBe(0o700);
  expect(statSync(join(dir(), readdirSync(dir())[0]!)).mode & 0o777).toBe(0o600);
  expect(claim(argvHash(["run", "t1", "--", "x"]))).toBeNull();
  expect(claim()?.agentType).toBe("coder");
  expect(claim()).toBeNull();
  expect(readdirSync(dir())).toEqual([]);
});

test("finding 7: a permit fits only the folder it was given in, however that folder is named", () => {
  const other = join(ctx.home, "other");
  const link = join(ctx.home, "link");
  mkdirSync(other);
  symlinkSync(other, link);
  writePermit(permit({ cwd: link }));
  expect(claimPermit(HASH, ctx.home)).toBeNull();
  expect(claimPermit(HASH, other)?.cwd).toBe(link);
});

test.each(["id", "version", "sha256", "reach"] as const)("finding 8: a run or test without %s is no permit, a proposal needs none", (field) => {
  for (const verb of ["run", "test", "review"] as const) {
    writePermit(permit({ verb, [field]: undefined }));
    expect(claim()).toBeNull();
    writePermit(permit({ verb }));
    expect(claim()?.verb).toBe(verb);
  }
  for (const verb of ["propose", "need"] as const) {
    writePermit(permit({ verb, id: undefined, version: undefined, sha256: undefined, reach: undefined }));
    expect(claim()?.verb).toBe(verb);
  }
});

test("dropping takes only that caller's asked permits; an unclaimed one can be claimed until then", () => {
  dropAsked("s", "a1");
  writePermit(permit({ agentId: "a1", asked: true, argvHash: "one" }));
  writePermit(permit({ agentId: "a1", argvHash: "two" }));
  writePermit(permit({ asked: true, argvHash: "three" }));
  writePermit(permit({ agentId: "a1", asked: true, argvHash: "four" }));
  expect(claim("four")?.asked).toBe(true);
  dropAsked("s", "a1"); // the same batch of parallel calls: nothing goes
  expect(readdirSync(dir()).length).toBe(3);
  dropAsked("s", "a1", Date.now() + ASKED_BATCH_MS + 1000);
  expect([claim("one"), claim("two")?.argvHash, claim("three")?.argvHash]).toEqual([null, "two", "three"]);
});

test("the newest of two permits for one command goes first", () => {
  writePermit(permit({ session: "old", at: new Date(Date.now() - 5000).toISOString() }));
  writePermit(permit({ session: "new" }));
  expect([claim()?.session, claim()?.session, claim()]).toEqual(["new", "old", null]);
});

test("20 processes claiming at once have one winner", async () => {
  writePermit(permit());
  const module = resolve(import.meta.dir, "../src/toolbox/toolbox.permit.ts");
  const start = Date.now() + 1500;
  const script = `const m = await import(${JSON.stringify(module)}); await Bun.sleep(${start} - Date.now()); process.stdout.write(m.claimPermit(${JSON.stringify(HASH)}, ${JSON.stringify(ctx.home)}) ? "won" : "lost");`;
  const out = await Promise.all(Array.from({ length: 20 }, () => new Response(Bun.spawn([process.execPath, "-e", script], { env: { ...process.env }, stdout: "pipe" }).stdout).text()));
  expect(out.filter((o) => o === "won").length).toBe(1);
  expect(out.filter((o) => o === "lost").length).toBe(19);
}, 30_000);

test("an expired permit is no permit and is swept", () => {
  writePermit(permit());
  writePermit(permit({ argvHash: "other", at: new Date(Date.now() - PERMIT_TTL_MS - 1000).toISOString() }));
  expect(claim(HASH, Date.now() + PERMIT_TTL_MS + 1000)).toBeNull();
  expect(readdirSync(dir())).toEqual([]);
});

test("broken files and links are no permit", () => {
  mkdirSync(dir(), { recursive: true });
  writeFileSync(join(dir(), "a.json"), "{not json");
  writeFileSync(join(dir(), "b.json"), JSON.stringify({ ...permit(), session: undefined }));
  writeFileSync(join(ctx.home, "outside.json"), JSON.stringify(permit()));
  symlinkSync(join(ctx.home, "outside.json"), join(dir(), "c.json"));
  expect(claim()).toBeNull();
  expect(readdirSync(dir())).toEqual([]);
});

test("a linked permit folder is refused", () => {
  const real = join(ctx.home, "elsewhere");
  mkdirSync(real);
  mkdirSync(join(dir(), ".."), { recursive: true });
  symlinkSync(real, dir());
  expect(() => writePermit(permit())).toThrow("symbolic link");
  expect(() => claim()).toThrow("symbolic link");
});

test("no folder yet means no permit", () => {
  expect(claim()).toBeNull();
});
