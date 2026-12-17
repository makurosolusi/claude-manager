import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync, statSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { peersDbPath, openPeersDb, recordMessage } from "../src/peers/peers.db.ts";
import { deviceIdOf } from "../src/peers/peers.crypto.ts";
import { ensureIdentity, peersDir, renameDevice, setHiddenProjects } from "../src/peers/peers.identity.ts";

let dir = "";
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), "peers-id-")); });
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const mode = (p: string) => statSync(p).mode & 0o777;

test("identity is created once and reused with the same id and keys", async () => {
  const a = await ensureIdentity(dir);
  const raw = readFileSync(join(peersDir(dir), "identity.json"), "utf8");
  const b = await ensureIdentity(dir);
  expect(b.deviceId).toBe(a.deviceId);
  expect(b.signPub).toBe(a.signPub);
  expect(b.boxPub).toBe(a.boxPub);
  expect(readFileSync(join(peersDir(dir), "identity.json"), "utf8")).toBe(raw);
  expect(a.deviceId).toMatch(/^[0-9A-HJKMNP-TV-Z]{16}$/);
  expect(a.deviceId).toBe(await deviceIdOf(a.signPub));
});

test("identity file is 0600 and its folder 0700", async () => {
  await ensureIdentity(dir);
  expect(mode(join(peersDir(dir), "identity.json"))).toBe(0o600);
  expect(mode(peersDir(dir))).toBe(0o700);
});

test("two devices get different ids", async () => {
  const other = mkdtempSync(join(tmpdir(), "peers-id-"));
  try {
    expect((await ensureIdentity(other)).deviceId).not.toBe((await ensureIdentity(dir)).deviceId);
  } finally { rmSync(other, { recursive: true, force: true }); }
});

test("renaming keeps the id and keys; an empty name is refused", async () => {
  const a = await ensureIdentity(dir);
  const r = await renameDevice("  Air   Malik\n", dir);
  expect(r.name).toBe("Air Malik");
  expect(r.deviceId).toBe(a.deviceId);
  expect(r.signPub).toBe(a.signPub);
  expect((await ensureIdentity(dir)).name).toBe("Air Malik");
  await expect(renameDevice("  ", dir)).rejects.toThrow("empty");
  expect(mode(join(peersDir(dir), "identity.json"))).toBe(0o600);
});

test("a damaged identity (id not matching key) is refused", async () => {
  await ensureIdentity(dir);
  const p = join(peersDir(dir), "identity.json");
  const f = JSON.parse(readFileSync(p, "utf8"));
  f.deviceId = "0".repeat(16);
  await Bun.write(p, JSON.stringify(f));
  await expect(ensureIdentity(dir)).rejects.toThrow("does not match");
});

test("projects are visible by default and hiding is stored", async () => {
  expect((await ensureIdentity(dir)).hiddenProjects).toEqual([]);
  const h = await setHiddenProjects(["secret", "secret", " "], dir);
  expect(h.hiddenProjects).toEqual(["secret"]);
  expect((await ensureIdentity(dir)).hiddenProjects).toEqual(["secret"]);
});

test("peers db is 0600, idempotent to reopen, and drops a replayed message id", () => {
  const db = openPeersDb(dir);
  expect(mode(peersDbPath(dir))).toBe(0o600);
  const m = { id: "m1", thread: "t", from: "A", body: "hi", at: 1 };
  expect(recordMessage(db, m)).toBe(true);
  expect(recordMessage(db, m)).toBe(false);
  expect(recordMessage(db, { ...m, from: "B" })).toBe(true);
  db.close();
  const again = openPeersDb(dir);
  expect(again.query("SELECT count(*) AS n FROM messages").get()).toEqual({ n: 2 });
  again.close();
});
