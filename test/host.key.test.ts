import { afterAll, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { aclProblem, checkKeyAcl, hostKeyPath, proof, proofMatches, readHostKey, writeHostKey } from "../src/host/host.key.ts";
import { winOnly } from "./test.platform.ts";

const root = mkdtempSync(join(tmpdir(), "hk-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));
const USER = "S-1-5-21-1-2-3-1001"; // test-only SIDs
const ok = (json: object) => () => ({ exitCode: 0, stdout: JSON.stringify(json), stderr: "" });

test("a key per pipe name, written atomically as 64 hex characters and read back", () => {
  expect(hostKeyPath("\\\\.\\pipe\\claude-manager-0123456789ab", root)).toBe(join(root, "claude-manager-0123456789ab.key"));
  const path = join(root, "k1.key");
  const key = writeHostKey(path);
  expect(readFileSync(path, "utf8")).toMatch(/^[0-9a-f]{64}$/);
  expect(readHostKey(path)).toEqual(key);
  expect(writeHostKey(path)).not.toEqual(key); // a fresh one each start
  expect(readdirSync(root).filter((n) => n.endsWith(".tmp"))).toEqual([]);
  expect(readHostKey(join(root, "none.key"))).toBeNull();
  writeFileSync(join(root, "bad.key"), "short");
  expect(() => readHostKey(join(root, "bad.key"))).toThrow("not a 32-byte hex key");
});

test("proofs are bound to the key, the side and the nonce", () => {
  const key = Buffer.alloc(32, 1);
  const n = "ab".repeat(32);
  const answer = proof(key, "server", n).toString("hex");
  expect(proofMatches(key, "server", n, answer)).toBe(true);
  expect(proofMatches(key, "client", n, answer)).toBe(false); // a server proof never passes as the client's
  expect(proofMatches(Buffer.alloc(32, 2), "server", n, answer)).toBe(false);
  expect(proofMatches(key, "server", "cd".repeat(32), answer)).toBe(false);
  expect(proofMatches(key, "server", n, "zz")).toBe(false);
});

test("the key's ACL may name only the owner, SYSTEM and Administrators", () => {
  expect(aclProblem([USER, "S-1-5-18", "S-1-5-32-544"], USER)).toBeNull();
  expect(aclProblem([USER, "S-1-1-0", "S-1-5-32-545"], USER)).toBe("it is also readable by S-1-1-0, S-1-5-32-545");
  expect(() => checkKeyAcl("k", ok({ user: USER, sids: [USER, "S-1-5-18"] }))).not.toThrow();
  expect(() => checkKeyAcl("k", ok({ user: USER, sids: [USER, "S-1-5-11"] }))).toThrow("host key k: it is also readable by S-1-5-11");
  expect(() => checkKeyAcl("k", ok({ user: USER, sids: [] }))).toThrow("gave no owner or entries");
  expect(() => checkKeyAcl("k", () => ({ exitCode: 1, stdout: "", stderr: "denied" }))).toThrow("Get-Acl exited 1: denied");
});

winOnly("Get-Acl on a real file").test("a key written in a temp folder under the profile passes the real ACL check", () => {
  const path = join(root, "real.key");
  writeHostKey(path);
  expect(() => checkKeyAcl(path)).not.toThrow();
}, 30_000);
