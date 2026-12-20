import { afterAll, afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startBoard, shellsFromHook, type BoardReg } from "../src/board/board.host.ts";
import { cachedGitDebt, clearGitDebtCache, GIT_FAIL_CACHE_MS, gitDebt } from "../src/board/board.git.ts";
import { BOARD_LINE_MAX } from "../src/board/board.types.ts";
import type { ManagerRecord } from "../src/host/host.types.ts";
import { privateBoard, privateRecord, setPrivacy } from "../src/server/privacy.state.ts";
import { useTempHome } from "./test.home.ts";

useTempHome();
const MID = "aaaaaaaa-0000-4000-8000-000000000001"; // test-only
const dirs: string[] = [];
const tmp = () => {
  const d = mkdtempSync(join(tmpdir(), "cm-fix-"));
  dirs.push(d);
  return d;
};
const git = (cwd: string, ...args: string[]) => {
  const p = Bun.spawnSync(["git", "-c", "user.name=t", "-c", "user.email=t@example.com", "-c", "commit.gpgsign=false", ...args], { cwd });
  if (p.exitCode !== 0) throw new Error(`git ${args.join(" ")}: ${p.stderr.toString()}`);
};
const repo = () => {
  const d = tmp();
  git(d, "init", "-q", "-b", "main");
  writeFileSync(join(d, "a.txt"), "one\n");
  git(d, "add", "-A");
  git(d, "commit", "-qm", "first");
  return d;
};
beforeEach(clearGitDebtCache);
afterEach(() => setPrivacy(false));
afterAll(() => dirs.forEach((d) => rmSync(d, { recursive: true, force: true })));

describe("privacy: board lines", () => {
  test("a path in a shell command is masked in board.line and board.step of a manager row and a node's board", () => {
    const home = process.env.HOME!;
    const board = { line: `shell: running "cat ${home}/secret/key.txt" 3m`, step: `T-1 read ${home}/secret/key.txt`, done: 0, total: 1, stalled: false, debt: 0, card: null };
    setPrivacy(true);
    const row = privateRecord({ cwd: home, transcriptPath: null, board });
    expect(JSON.stringify(row.board)).not.toContain(`${home}/secret`);
    expect(row.board?.line).toContain("~/secret/key.txt");
    expect(privateBoard({ line: "Done", step: null }).step).toBeNull();
    setPrivacy(false);
    expect(privateRecord({ cwd: home, transcriptPath: null, board }).board).toEqual(board);
  });
});

describe("list warms the git cache in the background", () => {
  test("a cold cwd: the first summary has no git debt and returns at once; once the read lands the next one shows it", async () => {
    const cwd = repo(); // no upstream: one unpushed-style debt
    const rec = { id: MID, cwd, brainKey: "bk", projectKey: "pk", status: "working" } as ManagerRecord;
    const reg: BoardReg = { list: () => [rec], workerList: () => [], approvalsOf: () => [], workNow: () => ({ working: false, last: "thinking", shells: [] }) };
    const board = startBoard({ reg, db: null, log: () => {} });
    expect(board.summary(MID)!.debt).toBe(0);
    expect(cachedGitDebt(cwd)).toBeNull(); // the read is still in flight
    await gitDebt(cwd, () => {}); // a second read of its own (gitDebt does not join one in flight); the cache is warm once either lands
    // The summary is memoised until the *background* read ends (it drops the memo), which may be after the read above under load:
    // wait for that, so the read is also finished (no git left running) when the test ends.
    for (const end = Date.now() + 10_000; board.summary(MID)!.debt === 0; await Bun.sleep(10)) if (Date.now() > end) break;
    expect(board.summary(MID)!.debt).toBeGreaterThan(0);
  });

  test("at most one background read per cwd at a time", async () => {
    const cwd = repo();
    const rec = { id: MID, cwd, brainKey: "bk", projectKey: "pk", status: "working" } as ManagerRecord;
    const reg: BoardReg = { list: () => [rec], workerList: () => [], approvalsOf: () => [], workNow: () => ({ working: false, last: "thinking", shells: [] }) };
    const board = startBoard({ reg, db: null, log: () => {}, now: (() => { let t = 0; return () => (t += 20_000); })() }); // every call is past the memo
    const spawn = spyOn(Bun, "spawn");
    board.summary(MID);
    board.summary(MID);
    board.summary(MID);
    const first = spawn.mock.calls.filter((c) => (c[0] as string[]).includes("--is-inside-work-tree")).length;
    spawn.mockRestore();
    expect(first).toBe(1);
    // The one background read is still running; let it land (it fills the cache last) so no git outlives the test (the leak guard fails the next test).
    for (const end = Date.now() + 10_000; cachedGitDebt(cwd) === null; await Bun.sleep(10)) if (Date.now() > end) break;
  });
});

describe("board.git", () => {
  test("a diff over the 1 MB cap still counts the TODOs read, with one log line", async () => {
    const d = repo();
    writeFileSync(join(d, "big.txt"), "x\n");
    git(d, "add", "-A");
    git(d, "commit", "-qm", "big");
    writeFileSync(join(d, "big.txt"), `${"// TODO tidy this up\n".repeat(80_000)}`); // ~1.7 MB of added lines
    const lines: string[] = [];
    const g = await gitDebt(d, (l) => lines.push(l), 10_000);
    expect(g!.todo).toBeGreaterThan(1000);
    expect(lines.filter((l) => l.includes("over"))).toHaveLength(1);
  });

  test("a failed read is remembered for GIT_FAIL_CACHE_MS only, a good one for the full minute", async () => {
    const plain = tmp(); // not a repo
    const lines: string[] = [];
    const t0 = Date.now();
    const now = spyOn(Date, "now").mockReturnValue(t0);
    try {
      expect(await gitDebt(plain, (l) => lines.push(l))).toBeNull();
      now.mockReturnValue(t0 + GIT_FAIL_CACHE_MS - 1);
      await gitDebt(plain, (l) => lines.push(l));
      expect(lines).toHaveLength(1); // still cached
      now.mockReturnValue(t0 + GIT_FAIL_CACHE_MS + 1);
      await gitDebt(plain, (l) => lines.push(l));
      expect(lines).toHaveLength(2); // read again
      const ok = repo();
      now.mockReturnValue(t0);
      const first = await gitDebt(ok, () => {});
      now.mockReturnValue(t0 + GIT_FAIL_CACHE_MS + 1);
      expect(cachedGitDebt(ok)).toEqual(first);
    } finally {
      now.mockRestore();
    }
  });
});

describe("shellsFromHook text", () => {
  test("a long or multi-line description is one line of at most BOARD_LINE_MAX", () => {
    const rows = shellsFromHook([{ task_type: "local_bash", description: `${"a".repeat(400)}\nsecond line` }], 0);
    expect(rows[0]!.last.length).toBeLessThanOrEqual(BOARD_LINE_MAX);
    expect(rows[0]!.last).not.toContain("\n");
  });
});
