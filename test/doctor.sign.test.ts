import { expect, test } from "bun:test";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { checkSignature } from "../src/commands/doctor.sign.ts";
import { useTempHome } from "./test.home.ts";

const ctx = useTempHome();
const SHA1 = "52212BE9AB426D30718A81148A83CCAC97FDFC36"; // test-only

function machO(): string {
  const path = join(ctx.home, "cm");
  writeFileSync(path, Buffer.concat([Buffer.from([0xcf, 0xfa, 0xed, 0xfe]), Buffer.alloc(60)]));
  return path;
}
const requirement = (dr: string) => async () => ({ code: 0, out: `designated => ${dr}\n`, err: "Executable=/cm\n" });
const identity = async () => ({ sha1: SHA1 });

test("ok when the live binary carries this Mac's local identity", async () => {
  const run = requirement(`identifier "com.makuro.claude-manager" and certificate leaf = H"${SHA1.toLowerCase()}"`);
  const [line] = await checkSignature(machO(), "darwin", run, identity);
  expect(line).toEqual({ ok: true, label: "macOS signature: stable local identity; privacy grants survive updates" });
});

test("warns for an ad hoc signature, and when no identity was made yet", async () => {
  const adhoc = requirement('cdhash H"72c3788afd6878ba1ba7d5dcef00893f33017d28"');
  for (const id of [identity, async () => null]) {
    const [line] = await checkSignature(machO(), "darwin", adhoc, id);
    expect(line!.ok).toBe("warn");
    expect(line!.label).toContain("privacy grants reset on each update");
  }
});

test("says nothing off macOS or for a script stand-in", async () => {
  const run = async () => { throw new Error("must not run codesign"); };
  expect(await checkSignature(machO(), "linux", run, identity)).toEqual([]);
  const script = join(ctx.home, "s.sh");
  writeFileSync(script, "#!/bin/sh\n");
  expect(await checkSignature(script, "darwin", run, identity)).toEqual([]);
});
