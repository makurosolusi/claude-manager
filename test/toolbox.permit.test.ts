import { expect, test } from "bun:test";
import { mkdirSync, readdirSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { argvHash, claimPermit, PERMIT_TTL_MS, type Permit, writePermit } from "../src/toolbox/toolbox.permit.ts";
import { useTempHome } from "./test.home.ts";

const ctx = useTempHome();
const dir = () => join(process.env.CLAUDE_MANAGER_HOME!, "toolbox", ".permits");
const HASH = argvHash(["run", "t1", "--"]);
const permit = (over: Partial<Permit> = {}): Permit =>
  ({ v: 1, session: "s", managerId: "m", cwd: ctx.home, verb: "run", argvHash: HASH, at: new Date().toISOString(), ...over });

test("a permit is used once, is private and fits only its words", () => {
  writePermit(permit({ agentType: "coder" }));
  expect(statSync(dir()).mode & 0o777).toBe(0o700);
  expect(statSync(join(dir(), readdirSync(dir())[0]!)).mode & 0o777).toBe(0o600);
  expect(claimPermit(argvHash(["run", "t1", "--", "x"]))).toBeNull();
  expect(claimPermit(HASH)?.agentType).toBe("coder");
  expect(claimPermit(HASH)).toBeNull();
  expect(readdirSync(dir())).toEqual([]);
});

test("the newest of two permits for one command goes first", () => {
  writePermit(permit({ session: "old", at: new Date(Date.now() - 5000).toISOString() }));
  writePermit(permit({ session: "new" }));
  expect([claimPermit(HASH)?.session, claimPermit(HASH)?.session, claimPermit(HASH)]).toEqual(["new", "old", null]);
});

test("20 processes claiming at once have one winner", async () => {
  writePermit(permit());
  const module = resolve(import.meta.dir, "../src/toolbox/toolbox.permit.ts");
  const start = Date.now() + 1500;
  const script = `const m = await import(${JSON.stringify(module)}); await Bun.sleep(${start} - Date.now()); process.stdout.write(m.claimPermit(${JSON.stringify(HASH)}) ? "won" : "lost");`;
  const out = await Promise.all(Array.from({ length: 20 }, () => new Response(Bun.spawn([process.execPath, "-e", script], { env: { ...process.env }, stdout: "pipe" }).stdout).text()));
  expect(out.filter((o) => o === "won").length).toBe(1);
  expect(out.filter((o) => o === "lost").length).toBe(19);
}, 30_000);

test("an expired permit is no permit and is swept", () => {
  writePermit(permit());
  writePermit(permit({ argvHash: "other", at: new Date(Date.now() - PERMIT_TTL_MS - 1000).toISOString() }));
  expect(claimPermit(HASH, Date.now() + PERMIT_TTL_MS + 1000)).toBeNull();
  expect(readdirSync(dir())).toEqual([]);
});

test("broken files and links are no permit", () => {
  mkdirSync(dir(), { recursive: true });
  writeFileSync(join(dir(), "a.json"), "{not json");
  writeFileSync(join(dir(), "b.json"), JSON.stringify({ ...permit(), session: undefined }));
  writeFileSync(join(ctx.home, "outside.json"), JSON.stringify(permit()));
  symlinkSync(join(ctx.home, "outside.json"), join(dir(), "c.json"));
  expect(claimPermit(HASH)).toBeNull();
  expect(readdirSync(dir())).toEqual([]);
});

test("a linked permit folder is refused", () => {
  const real = join(ctx.home, "elsewhere");
  mkdirSync(real);
  mkdirSync(join(dir(), ".."), { recursive: true });
  symlinkSync(real, dir());
  expect(() => writePermit(permit())).toThrow("symbolic link");
  expect(() => claimPermit(HASH)).toThrow("symbolic link");
});

test("no folder yet means no permit", () => {
  expect(claimPermit(HASH)).toBeNull();
});
