import { describe, expect, test } from "bun:test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { liveAheadMessage, localBuildVerdict, type LiveState, readLive, sameFile } from "../src/update/update.local.ts";

const ok = (version: string): LiveState => ({ kind: "ok", version });
const BIN = "./dist/claude-manager"; // test-only

describe("localBuildVerdict", () => {
  test("running binary is the live one: defer to the release comparison", () => {
    expect(localBuildVerdict("2.2.0", BIN, true, ok("2.2.0"))).toBeUndefined();
  });
  test("newer than the live binary: says so and offers install", () => {
    const v = localBuildVerdict("2.2.0", BIN, false, ok("2.1.2"))!;
    expect(v.message).toBe("This build is 2.2.0; the installed one is 2.1.2. Run `./dist/claude-manager install` to use it.");
    expect(v.offerInstall).toBe(true);
  });
  test("no live binary: offers install", () => {
    const v = localBuildVerdict("2.2.0", BIN, false, { kind: "missing" })!;
    expect(v.message).toContain("no installed binary");
    expect(v.offerInstall).toBe(true);
  });
  test("broken live binary: names the reason and offers install", () => {
    const v = localBuildVerdict("2.2.0", BIN, false, { kind: "broken", reason: "timed out" })!;
    expect(v.message).toContain("broken (timed out)");
    expect(v.offerInstall).toBe(true);
  });
  test("not live but not newer: defer to the release comparison", () => {
    expect(localBuildVerdict("2.1.2", BIN, false, ok("2.1.2"))).toBeUndefined();
    expect(localBuildVerdict("2.1.0", BIN, false, ok("2.1.2"))).toBeUndefined();
  });
});

describe("liveAheadMessage", () => {
  test("live newer than the release", () => {
    expect(liveAheadMessage(ok("2.2.0"), "2.1.2")).toBe("installed 2.2.0 is newer than the latest release 2.1.2");
  });
  test("equal, older, or unreadable live: nothing", () => {
    expect(liveAheadMessage(ok("2.1.2"), "2.1.2")).toBeUndefined();
    expect(liveAheadMessage(ok("2.0.0"), "2.1.2")).toBeUndefined();
    expect(liveAheadMessage({ kind: "missing" }, "2.1.2")).toBeUndefined();
  });
});

describe("readLive", () => {
  const dir = mkdtempSync(join(tmpdir(), "update-local-"));
  const file = join(dir, "claude-manager");
  writeFileSync(file, "x");
  test("missing file never calls the reader", async () => {
    let called = false;
    expect(await readLive(join(dir, "nope"), async () => ((called = true), "1.0.0"))).toEqual({ kind: "missing" });
    expect(called).toBe(false);
  });
  test("reader result and failure are mapped", async () => {
    expect(await readLive(file, async () => "2.1.2")).toEqual(ok("2.1.2"));
    expect(await readLive(file, async () => { throw new Error("exited 1"); })).toEqual({ kind: "broken", reason: "exited 1" });
  });
  test("sameFile compares real paths", () => {
    expect(sameFile(file, file)).toBe(true);
    expect(sameFile(file, join(dir, "nope"))).toBe(false);
  });
});
