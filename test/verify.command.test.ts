import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import { verifyCommand } from "../src/commands/verify.command.ts";
import { openRecords } from "../src/verify/verify.gate.ts";
import { readRecord, writeRecord } from "../src/verify/verify.store.ts";
import type { ReportRecord } from "../src/verify/verify.types.ts";
import { useTempHome } from "./test.home.ts";

useTempHome();
const ENV = ["CLAUDE_MANAGER_HOST_SESSION", "CLAUDE_CODE_SESSION_ID", "CLAUDECODE"] as const;
const saved = Object.fromEntries(ENV.map((k) => [k, process.env[k]]));
let out: string[] = [];
let log: ReturnType<typeof spyOn>;
beforeEach(() => {
  for (const k of ENV) delete process.env[k];
  out = [];
  log = spyOn(console, "log").mockImplementation((s: string) => void out.push(s));
});
afterEach(() => {
  log.mockRestore();
  for (const k of ENV) if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k];
});

const rec = (key: string, rid: string, o: Partial<ReportRecord> = {}) => writeRecord({
  v: 1, rid, key, agentId: `${rid.slice(2)}x`, role: "coder", model: "claude-sonnet-5-5", cwd: "/w", at: "2026-12-12T06:00:00.000Z", status: "DONE", briefHash: "0",
  files: ["/w/src/a.ts"], commits: [], risk: { level: "high", reasons: ["data"] }, checks: [{ claim: { kind: "tests", text: "tests pass" }, verdict: "untraced", why: "no tests run" }],
  shape: { chars: 120, reshaped: false, overflow: "/x/r.report.md" }, need: "verify", spot: false, blocks: 0, mgrOffset: 0, label: `[verify ${rid}]`, ...o,
});

test("list: a manager sees its own reports, the owner's terminal sees every manager's; --open hides cleared ones", async () => {
  rec("m1", "r-aaaa1111", { at: "2026-12-12T06:03:00.000Z" }); // newest first
  rec("m1", "r-bbbb2222", { at: "2026-12-12T06:02:00.000Z", resolved: { how: "diff", at: "2026-12-12T06:01:00.000Z", ref: "t" } });
  rec("m2", "r-cccc3333", { need: "none" });
  await verifyCommand.run(["list"]);
  expect(out.join("\n").match(/r-\w+/g)).toEqual(["r-aaaa1111", "r-bbbb2222", "r-cccc3333"]);
  out = [];
  process.env.CLAUDE_MANAGER_HOST_SESSION = "m1";
  await verifyCommand.run(["list", "--open"]);
  expect(out.join("\n").match(/r-\w+/g)).toEqual(["r-aaaa1111"]);
  out = [];
  await verifyCommand.run(["list", "--json"]);
  expect((JSON.parse(out[0]!) as ReportRecord[]).map((r) => r.rid)).toEqual(["r-aaaa1111", "r-bbbb2222"]);
});

test("ok: clears an open report with the evidence; needs --by me and --evidence; a manager may clear only its own; twice is a conflict", async () => {
  rec("m1", "r-aaaa1111");
  rec("m2", "r-bbbb2222");
  expect(() => verifyCommand.run(["ok", "r-aaaa1111", "--evidence", "bun test: 3 pass"])).toThrow("--by me is required");
  expect(() => verifyCommand.run(["ok", "r-aaaa1111", "--by", "me"])).toThrow("--evidence");
  process.env.CLAUDE_MANAGER_HOST_SESSION = "m1";
  expect(() => verifyCommand.run(["ok", "r-bbbb2222", "--by", "me", "--evidence", "x"])).toThrow(expect.objectContaining({ reason: "not_found" }));
  await verifyCommand.run(["ok", "r-aaaa1111", "--by", "me", "--evidence", "bun test test/a.test.ts: 3 pass"]);
  expect(readRecord("m1", "r-aaaa1111")?.resolved).toMatchObject({ how: "manager-ok", ref: "bun test test/a.test.ts: 3 pass" });
  expect(openRecords("m1", { transcript: null, reply: "" })).toEqual([]);
  expect(() => verifyCommand.run(["ok", "r-aaaa1111", "--by", "me", "--evidence", "x"])).toThrow("already cleared");
});

test("show prints the label, each claim with why, the risk and the saved report; an unknown id is not_found", async () => {
  rec("m1", "r-aaaa1111");
  await verifyCommand.run(["show", "r-aaaa1111"]);
  const text = out.join("\n");
  expect(text).toContain("[verify r-aaaa1111]");
  expect(text).toContain('untraced     tests "tests pass" (no tests run)');
  expect(text).toContain("risk high: data");
  expect(text).toContain("report: /x/r.report.md (120 chars)");
  expect(() => verifyCommand.run(["show", "r-99999999"])).toThrow(expect.objectContaining({ reason: "not_found" }));
  expect(() => verifyCommand.run(["nope"])).toThrow('unknown subcommand "nope"');
});
