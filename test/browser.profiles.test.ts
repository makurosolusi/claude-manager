import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { clonesDir, profileDir,profilesFile } from "../src/browser/browser.paths.ts";
import { acquireProfile, CLONE_WARNING, listProfiles, noteProfile, setCopyFn, setHolderCheck, sweepClones } from "../src/browser/browser.profiles.ts";
import { PROFILE_IN_USE, trashProfiles } from "../src/browser/browser.profiles.trash.ts";

let home: string;
let saved: string | undefined;

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "bprof-"));
  saved = process.env.CLAUDE_MANAGER_HOME;
  process.env.CLAUDE_MANAGER_HOME = home;
  setHolderCheck(null);
});
afterEach(() => {
  setHolderCheck(null);
  setCopyFn(null);
  if (saved === undefined) delete process.env.CLAUDE_MANAGER_HOME; else process.env.CLAUDE_MANAGER_HOME = saved;
  rmSync(home, { recursive: true, force: true });
});

/** Put a fake Chrome profile (cookie file + Singleton files) in the named profile dir. */
function seed(name: string) {
  const d = profileDir(name);
  mkdirSync(join(d, "Default"), { recursive: true });
  writeFileSync(join(d, "Default", "Cookies"), "cookie-data");
  for (const f of ["SingletonLock", "SingletonCookie", "SingletonSocket"]) writeFileSync(join(d, f), "x");
}

describe("profile names", () => {
  test("invalid names are rejected before touching disk", async () => {
    for (const bad of ["", "Admin", "-x", "a/b", "..", "a".repeat(33)]) await expect(acquireProfile(bad, "o1")).rejects.toThrow(/invalid profile name/);
    await expect(noteProfile("../x", { note: "n" })).rejects.toThrow(/invalid profile name/);
    expect(existsSync(profilesFile())).toBe(false);
  });
  test("valid names are accepted", async () => {
    for (const ok of ["a", "admin", "w0rk-1_x", "a".repeat(32)]) expect((await acquireProfile(ok, `o-${ok}`)).clone).toBeNull();
  });
});

describe("acquire", () => {
  test("free profile is exclusive, busy profile is cloned with Singleton files stripped", async () => {
    seed("admin");
    const a = await acquireProfile("admin", "s1");
    expect(a).toMatchObject({ dir: profileDir("admin"), clone: null, warning: null });
    expect(listProfiles().find((p) => p.name === "admin")?.heldBy).toBe("s1");

    const b = await acquireProfile("admin", "s2");
    expect(b.clone).toBe("admin-1");
    expect(b.dir).toBe(join(clonesDir(), "admin-1"));
    expect(b.warning).toBe(CLONE_WARNING);
    expect(readFileSync(join(b.dir, "Default", "Cookies"), "utf8")).toBe("cookie-data");
    expect(readdirSync(b.dir).filter((f) => f.startsWith("Singleton"))).toEqual([]);
    expect(existsSync(join(profileDir("admin"), "SingletonLock"))).toBe(true);

    const c = await acquireProfile("admin", "s3");
    expect(c.clone).toBe("admin-2");
  });

  test("release deletes a clone and frees the exclusive hold", async () => {
    seed("admin");
    const a = await acquireProfile("admin", "s1");
    const b = await acquireProfile("admin", "s2");
    await b.release();
    expect(existsSync(b.dir)).toBe(false);
    expect(existsSync(a.dir)).toBe(true);
    await a.release();
    expect(listProfiles().find((p) => p.name === "admin")?.heldBy).toBeNull();
    expect((await acquireProfile("admin", "s4")).clone).toBeNull();
  });

  test("a holder the check calls dead no longer blocks the profile", async () => {
    await acquireProfile("admin", "dead");
    setHolderCheck((id) => id !== "dead");
    const b = await acquireProfile("admin", "s2");
    expect(b.clone).toBeNull();
  });

  test("two concurrent acquires never share one dir", async () => {
    seed("admin");
    const rs = await Promise.all(Array.from({ length: 5 }, (_, i) => acquireProfile("admin", `s${i}`)));
    expect(new Set(rs.map((r) => r.dir)).size).toBe(5);
    expect(rs.filter((r) => r.clone === null)).toHaveLength(1);
  });
});

describe("metadata", () => {
  test("noteProfile and listProfiles keep note and login time, no secrets", async () => {
    await noteProfile("work", { note: "shop account", lastLoginAt: "2026-01-01T00:00:00.000Z" });
    const p = listProfiles().find((x) => x.name === "work")!;
    expect(p).toMatchObject({ note: "shop account", lastLoginAt: "2026-01-01T00:00:00.000Z", lastUsedAt: null, heldBy: null });
    expect(Object.keys(JSON.parse(readFileSync(profilesFile(), "utf8")).profiles.work).sort()).toEqual(["createdAt", "heldBy", "lastLoginAt", "lastUsedAt", "note", "ownerTracked", "ownerUsedAt"]);
    expect(readdirSync(join(home, "browser")).filter((f) => f.endsWith(".tmp"))).toEqual([]);
  });
});

describe("remove", () => {
  test("refused while in use, allowed after release", async () => {
    seed("admin");
    const a = await acquireProfile("admin", "s1");
    expect((await trashProfiles(["admin"])).skipped).toEqual([{ name: "admin", reason: PROFILE_IN_USE }]);
    expect(existsSync(profileDir("admin"))).toBe(true);
    await a.release();
    expect((await trashProfiles(["admin"])).moved).toEqual(["admin"]);
    expect(existsSync(profileDir("admin"))).toBe(false);
    expect(listProfiles().find((p) => p.name === "admin")).toBeUndefined();
  });
  test("refused while only a clone is live", async () => {
    seed("admin");
    const a = await acquireProfile("admin", "s1");
    await acquireProfile("admin", "s2");
    await a.release();
    expect((await trashProfiles(["admin"])).skipped).toEqual([{ name: "admin", reason: PROFILE_IN_USE }]);
    expect(existsSync(profileDir("admin"))).toBe(true);
  });
});

describe("sweep", () => {
  test("removes orphan clones only, keeps live ones and young ones", async () => {
    seed("admin");
    await acquireProfile("admin", "s1");
    const live = await acquireProfile("admin", "s2");
    const orphan = await acquireProfile("admin", "gone");
    const young = await acquireProfile("admin", "gone2");
    mkdirSync(join(clonesDir(), "stray-1"), { recursive: true });

    expect(await sweepClones(["s1", "s2", "gone2"], 0)).toEqual(expect.arrayContaining(["admin-2", "stray-1"]));
    expect(existsSync(orphan.dir)).toBe(false);
    expect(existsSync(join(clonesDir(), "stray-1"))).toBe(false);
    expect(existsSync(live.dir)).toBe(true);
    expect(existsSync(young.dir)).toBe(true);
    expect(await sweepClones(["s1", "s2", "gone2"])).toEqual([]);
  });
  test("frees the exclusive hold of a dead owner", async () => {
    await acquireProfile("admin", "gone");
    await sweepClones([], 0);
    expect(listProfiles().find((p) => p.name === "admin")?.heldBy).toBeNull();
  });
});

describe("lock and copy", () => {
  const lockDir = () => `${profilesFile()}.lock`;

  test("the copy runs outside the lock; a sweep during the copy keeps the reserved clone", async () => {
    seed("admin");
    await acquireProfile("admin", "s1");
    let lockedDuringCopy = true;
    let sweptDuring: string[] = ["unset"];
    setCopyFn((src, dst) => {
      lockedDuringCopy = existsSync(lockDir());
      mkdirSync(dst, { recursive: true });
      // the sweep needs the lock, so it can only run because the copy does not hold it
      void sweepClones([], 0).then((r) => { sweptDuring = r; });
    });
    const b = await acquireProfile("admin", "s2");
    expect(lockedDuringCopy).toBe(false);
    await Bun.sleep(50);
    expect(sweptDuring).toEqual([]);
    expect(existsSync(b.dir)).toBe(true);
  });

  test("a failed copy releases the reservation and the name", async () => {
    seed("admin");
    await acquireProfile("admin", "s1");
    setCopyFn(() => { throw new Error("disk full"); });
    await expect(acquireProfile("admin", "s2")).rejects.toThrow(/disk full/);
    setCopyFn(null);
    expect((await acquireProfile("admin", "s3")).clone).toBe("admin-1");
  });

  test("a lock held by a dead pid is taken over at once; a live young one is waited for", async () => {
    mkdirSync(lockDir(), { recursive: true });
    writeFileSync(join(lockDir(), "pid"), "2147483646"); // no such pid
    expect((await acquireProfile("a", "s1")).clone).toBeNull();

    mkdirSync(lockDir(), { recursive: true });
    writeFileSync(join(lockDir(), "pid"), String(process.pid));
    let done = false;
    const p = acquireProfile("b", "s2").then(() => { done = true; });
    await Bun.sleep(150);
    expect(done).toBe(false);
    rmSync(lockDir(), { recursive: true, force: true });
    await p;
    expect(done).toBe(true);
  });

  test("sweep keeps a record-less clone dir younger than the grace", async () => {
    mkdirSync(join(clonesDir(), "x-1"), { recursive: true });
    expect(await sweepClones([])).toEqual([]);
    expect(existsSync(join(clonesDir(), "x-1"))).toBe(true);
  });
});

describe("reused owner id", () => {
  test("a holder equal to the acquirer's own id counts as gone, so the real profile is returned", async () => {
    seed("admin");
    await acquireProfile("admin", "b-abc-1");
    const again = await acquireProfile("admin", "b-abc-1");
    expect(again).toMatchObject({ dir: profileDir("admin"), clone: null });
  });
});
