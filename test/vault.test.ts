import { afterEach, beforeEach, expect, test } from "bun:test";
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readPage } from "../src/managers/transcript.read.ts";
import { copyIncremental, forgetVault, hasVaultCopy, restore, rotateIfRewritten, vaultDir, vaultSize } from "../src/host/vault.ts";

const ID = "11111111-2222-3333-4444-555555555555";
let tmp: string;
let envBefore: { cfg?: string; home?: string };
let src: string;

const line = (n: number) => JSON.stringify({ type: "user", uuid: `u${n}`, message: { content: `hello ${n} ${"x".repeat(200)}` } }) + "\n";
const mode = (p: string) => statSync(p).mode & 0o777;

beforeEach(() => {
  tmp = mkdtempSync(join(tmpdir(), "vault-test-"));
  envBefore = { cfg: process.env.CLAUDE_CONFIG_DIR, home: process.env.CLAUDE_MANAGER_HOME };
  process.env.CLAUDE_CONFIG_DIR = join(tmp, "claude");
  process.env.CLAUDE_MANAGER_HOME = join(tmp, "mgr");
  mkdirSync(join(tmp, "claude", "projects", "-proj"), { recursive: true });
  src = join(tmp, "claude", "projects", "-proj", `${ID}.jsonl`);
});

afterEach(() => {
  for (const [k, v] of [["CLAUDE_CONFIG_DIR", envBefore.cfg], ["CLAUDE_MANAGER_HOME", envBefore.home]] as const) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  rmSync(tmp, { recursive: true, force: true });
});

test("incremental append stays byte-identical across several appends", () => {
  writeFileSync(src, line(1));
  expect(copyIncremental(ID)).toBe(line(1).length);
  for (let i = 2; i <= 5; i++) {
    appendFileSync(src, line(i));
    expect(copyIncremental(ID)).toBe(line(i).length);
    expect(readFileSync(join(vaultDir(), `${ID}.jsonl`)).equals(readFileSync(src))).toBe(true);
  }
  expect(copyIncremental(ID)).toBe(0);
});

test("a half-written last line waits for the next copy", () => {
  writeFileSync(src, line(1) + '{"partial":');
  copyIncremental(ID);
  expect(readFileSync(join(vaultDir(), `${ID}.jsonl`), "utf8")).toBe(line(1));
  appendFileSync(src, "1}\n");
  copyIncremental(ID);
  expect(readFileSync(join(vaultDir(), `${ID}.jsonl`)).equals(readFileSync(src))).toBe(true);
});

test("rotation keeps one old generation when the source is rewritten", () => {
  writeFileSync(src, line(1) + line(2));
  copyIncremental(ID);
  writeFileSync(src, line(9)); // shorter and different head
  expect(rotateIfRewritten(ID)).toBe(true);
  expect(readFileSync(join(vaultDir(), `${ID}.1.jsonl`), "utf8")).toBe(line(1) + line(2));
  copyIncremental(ID);
  expect(readFileSync(join(vaultDir(), `${ID}.jsonl`), "utf8")).toBe(line(9));
  // second rewrite replaces the old generation
  writeFileSync(src, line(7) + line(8) + line(6));
  copyIncremental(ID);
  expect(readFileSync(join(vaultDir(), `${ID}.1.jsonl`), "utf8")).toBe(line(9));
  expect(readFileSync(join(vaultDir(), `${ID}.jsonl`)).equals(readFileSync(src))).toBe(true);
});

test("head change with a larger file also rotates", () => {
  writeFileSync(src, line(1));
  copyIncremental(ID);
  writeFileSync(src, line(2) + line(3));
  expect(rotateIfRewritten(ID)).toBe(true);
});

test("restore puts the file back and readPage works on it", () => {
  writeFileSync(src, line(1) + line(2));
  copyIncremental(ID);
  rmSync(join(tmp, "claude", "projects"), { recursive: true });
  expect(restore(ID)).toBe("restored");
  expect(readFileSync(src, "utf8")).toBe(line(1) + line(2));
  expect(readPage(src, { showUserText: true }).items.map((m) => m.id)).toEqual(["u1", "u2"]);
  expect(mode(src)).toBe(0o600);
});

test("restore is a noop when the source exists", () => {
  writeFileSync(src, line(1));
  copyIncremental(ID);
  expect(restore(ID)).toBe("noop");
});

test("restore reports missing when there is no copy", () => {
  expect(restore(ID)).toBe("missing");
  expect(hasVaultCopy(ID)).toBe(false);
  expect(hasVaultCopy("../nope")).toBe(false);
});

test("a source shorter than the copy is restored; the short one is kept in the vault, never dropped", () => {
  writeFileSync(src, line(1) + line(2));
  copyIncremental(ID);
  expect(hasVaultCopy(ID)).toBe(true);
  writeFileSync(src, line(1));
  expect(restore(ID)).toBe("restored-truncated");
  expect(readFileSync(src, "utf8")).toBe(line(1) + line(2));
  expect(readFileSync(join(vaultDir(), `${ID}.truncated.jsonl`), "utf8")).toBe(line(1));
  expect(mode(join(vaultDir(), `${ID}.truncated.jsonl`))).toBe(0o600);
  writeFileSync(src, line(3));
  expect(restore(ID)).toBe("restored-truncated");
  // the first kept copy is not overwritten; the second gets its own name
  expect(readFileSync(join(vaultDir(), `${ID}.truncated.jsonl`), "utf8")).toBe(line(1));
  expect(readdirSync(vaultDir()).filter((n) => n.startsWith(`${ID}.truncated.`))).toHaveLength(2);
  forgetVault(ID);
  expect(readdirSync(vaultDir()).filter((n) => n.startsWith(ID))).toEqual([]);
});

test("a bad id is rejected everywhere", () => {
  for (const bad of ["../etc/passwd", "nope", ""]) {
    expect(() => copyIncremental(bad)).toThrow("invalid session id");
    expect(() => rotateIfRewritten(bad)).toThrow("invalid session id");
    expect(() => restore(bad)).toThrow("invalid session id");
    expect(() => forgetVault(bad)).toThrow("invalid session id");
  }
});

test("vault dir is 0700 and files are 0600", () => {
  writeFileSync(src, line(1));
  copyIncremental(ID);
  expect(mode(vaultDir())).toBe(0o700);
  expect(mode(join(vaultDir(), `${ID}.jsonl`))).toBe(0o600);
  expect(mode(join(vaultDir(), `${ID}.meta.json`))).toBe(0o600);
});

test("subagent transcripts are copied and restored with the session", () => {
  writeFileSync(src, line(1));
  const subs = join(tmp, "claude", "projects", "-proj", ID, "subagents");
  mkdirSync(subs, { recursive: true });
  writeFileSync(join(subs, "agent-a.jsonl"), line(5));
  copyIncremental(ID);
  expect(readFileSync(join(vaultDir(), ID, "subagents", "agent-a.jsonl"), "utf8")).toBe(line(5));
  rmSync(join(tmp, "claude", "projects"), { recursive: true });
  expect(restore(ID)).toBe("restored");
  expect(readFileSync(join(subs, "agent-a.jsonl"), "utf8")).toBe(line(5));
});

test("vaultSize counts bytes and sessions; forgetVault removes them", () => {
  expect(vaultSize()).toEqual({ bytes: 0, sessions: 0 });
  writeFileSync(src, line(1));
  copyIncremental(ID);
  const { bytes, sessions } = vaultSize();
  expect(sessions).toBe(1);
  expect(bytes).toBeGreaterThanOrEqual(line(1).length);
  forgetVault(ID);
  expect(vaultSize()).toEqual({ bytes: 0, sessions: 0 });
  expect(existsSync(join(vaultDir(), `${ID}.meta.json`))).toBe(false);
});

test("a crash between the append and the meta write does not duplicate bytes", () => {
  writeFileSync(src, line(1));
  copyIncremental(ID);
  appendFileSync(src, line(2));
  // the crashed copy: bytes appended and fsynced, meta still at line 1
  appendFileSync(join(vaultDir(), `${ID}.jsonl`), line(2));
  appendFileSync(src, line(3));
  expect(copyIncremental(ID)).toBe(line(2).length + line(3).length);
  expect(readFileSync(join(vaultDir(), `${ID}.jsonl`)).equals(readFileSync(src))).toBe(true);
  expect(restore(ID)).toBe("noop"); // not restored-truncated: the copy is no longer longer than the source
});

test("a copy shorter than the meta offset is appended from its own size", () => {
  writeFileSync(src, line(1) + line(2));
  copyIncremental(ID);
  writeFileSync(join(vaultDir(), `${ID}.jsonl`), line(1)); // lost its tail
  copyIncremental(ID);
  expect(readFileSync(join(vaultDir(), `${ID}.jsonl`)).equals(readFileSync(src))).toBe(true);
});

test("a smaller subagent source never overwrites a larger vault copy; a larger one does", () => {
  writeFileSync(src, line(1));
  const subs = join(tmp, "claude", "projects", "-proj", ID, "subagents");
  mkdirSync(subs, { recursive: true });
  const sub = join(subs, "agent-a.jsonl");
  const kept = join(vaultDir(), ID, "subagents", "agent-a.jsonl");
  writeFileSync(sub, line(5) + line(6));
  copyIncremental(ID);
  writeFileSync(sub, line(5)); // source shrank
  copyIncremental(ID);
  expect(readFileSync(kept, "utf8")).toBe(line(5) + line(6));
  writeFileSync(sub, line(5) + line(6) + line(7));
  copyIncremental(ID);
  expect(readFileSync(kept, "utf8")).toBe(line(5) + line(6) + line(7));
});

test("restore writes a subagent file only when the live one is missing or smaller", () => {
  writeFileSync(src, line(1));
  const subs = join(tmp, "claude", "projects", "-proj", ID, "subagents");
  mkdirSync(subs, { recursive: true });
  writeFileSync(join(subs, "agent-a.jsonl"), line(5));
  writeFileSync(join(subs, "agent-b.jsonl"), line(6));
  copyIncremental(ID);
  writeFileSync(src, ""); // transcript lost, so restore runs
  writeFileSync(join(subs, "agent-a.jsonl"), line(5) + line(8)); // live one grew past the copy
  rmSync(join(subs, "agent-b.jsonl"));
  expect(restore(ID)).toBe("restored-truncated");
  expect(readFileSync(join(subs, "agent-a.jsonl"), "utf8")).toBe(line(5) + line(8));
  expect(readFileSync(join(subs, "agent-b.jsonl"), "utf8")).toBe(line(6));
});

test("a corrupt meta is set aside and a fresh generation starts, instead of failing every copy", () => {
  writeFileSync(src, line(1));
  copyIncremental(ID);
  for (const broken of ["{not json", JSON.stringify({ offset: "x" })]) {
    writeFileSync(join(vaultDir(), `${ID}.meta.json`), broken);
    appendFileSync(src, line(2));
    expect(() => copyIncremental(ID)).not.toThrow();
    expect(readFileSync(join(vaultDir(), `${ID}.jsonl`)).equals(readFileSync(src))).toBe(true); // re-copied from byte 0
    expect(existsSync(join(vaultDir(), `${ID}.1.jsonl`))).toBe(true); // the copy the broken meta described
  }
  const names = readdirSync(vaultDir());
  expect(names.filter((n) => n.includes(".meta.json.corrupt-")).length).toBeGreaterThanOrEqual(1); // same-ms names collide
  expect(names.some((n) => n.endsWith(".tmp"))).toBe(false); // the atomic meta write leaves no tmp file
  forgetVault(ID);
  expect(readdirSync(vaultDir())).toEqual([]); // corrupt metas go too
});
