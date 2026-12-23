import { describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CliError } from "../src/cli.error.ts";
import { Approvals, awayDecision, timeoutMessage, toCliResult } from "../src/host/approvals.ts";
import { appendApprovalAudit, AUDIT_LINE_MAX_BYTES, AUDIT_ROTATE_BYTES, type ApprovalAuditLine, renderAuditLine } from "../src/host/approvals.audit.ts";
import type { PolicySnapshot } from "../src/policy/policy.types.ts";
import { expectMode } from "./test.platform.ts";

// test-only fixtures
const NOW = new Date(2026, 10, 28, 23, 0);
const UNTIL = new Date(2026, 10, 29, 7, 30).toISOString();
const SECRET = "SUPERSECRET-token-value-12345";

/** A manual timer: `fire()` runs what setTimeout would have. */
function fakeTimers() {
  const pending = new Map<number, () => void>();
  let n = 0;
  return {
    pending,
    setTimer: (fn: () => void) => { pending.set(++n, fn); return n; },
    clearTimer: (h: unknown) => { pending.delete(h as number); },
    fire: () => { for (const [k, fn] of [...pending]) { pending.delete(k); fn(); } },
  };
}
function setup(timeoutMin = 60) {
  const t = fakeTimers();
  const lines: ApprovalAuditLine[] = [];
  const book = new Approvals({ timeoutMin, setTimer: t.setTimer, clearTimer: t.clearTimer, now: () => NOW, audit: (l) => { lines.push(l); return null; } });
  const make = (kind: "tool" | "question" | "plan" = "tool", input: Record<string, unknown> = { command: SECRET }) =>
    book.createApproval({ managerId: "m1", requestId: "r1", tool: "Bash", input, kind }, NOW);
  return { t, lines, book, make };
}

const snap = (until: string | undefined, protect: PolicySnapshot["protect"] = "ask", projectDir = "/proj"): PolicySnapshot => ({
  version: 3, compiledBy: "test", configSha: "test", protect, matrix: {}, testCommands: [], delegate: { caps: [], maxTtlMin: 0 },
  ...(until ? { sleep: { since: NOW.toISOString(), until, projectDir, maxContinues: 5 } } : {}),
});

describe("create and answer", () => {
  test("a new approval is pending with an expiry from approvalTimeoutMin; 0 means never", () => {
    const a = setup(60).make();
    expect(a.status).toBe("pending");
    expect(a.expiresAt).toBe(new Date(NOW.getTime() + 3_600_000).toISOString());
    const s = setup(0);
    expect(s.make().expiresAt).toBeNull();
    expect(s.t.pending.size).toBe(0);
  });

  test("a restored approval keeps the id it is given and is answered by it; a taken id throws", () => {
    const { book } = setup();
    const a = book.createApproval({ managerId: "m1", requestId: "r1", tool: "Bash", input: {}, kind: "tool", id: "appr-kept" }, NOW);
    expect(a.id).toBe("appr-kept");
    expect(book.answer("appr-kept", "phone-1", "allow").status).not.toBe("pending");
    expect(() => book.createApproval({ managerId: "m1", requestId: "r2", tool: "Bash", input: {}, kind: "tool", id: "appr-kept" }, NOW)).toThrow("approval appr-kept already exists");
  });

  test("two concurrent answers: the first wins, the second throws 409 naming the first", async () => {
    const { book, make } = setup();
    const a = make();
    const results = await Promise.allSettled([
      Promise.resolve().then(() => book.answer(a.id, "phone-1", "allow")),
      Promise.resolve().then(() => book.answer(a.id, "laptop", "deny", { message: "no" })),
    ]);
    expect(results[0]!.status).toBe("fulfilled");
    const err = (results[1] as PromiseRejectedResult).reason as CliError;
    expect(err).toBeInstanceOf(CliError);
    expect(err.message).toBe("already answered by phone-1");
    expect(err.reason).toBe("conflict");
    expect(book.get(a.id)!.status).toBe("allowed");
  });

  test("unknown id is a 404 and wait() resolves on the answer", async () => {
    const { book, make } = setup();
    expect(() => book.answer("nope", "x", "allow")).toThrow(/not found/);
    const a = make();
    const waited = book.wait(a.id);
    book.answer(a.id, "loopback", "deny");
    expect((await waited).status).toBe("denied");
  });

  test("history: answered approvals only, newest answer first, capped at 100", () => {
    const { book, make } = setup(0);
    const [a, b, c] = [make(), make(), make()];
    book.answer(b.id, "loopback", "allow", {}, new Date(NOW.getTime() + 1000));
    book.answer(a.id, "loopback", "deny", {}, new Date(NOW.getTime() + 2000));
    expect(book.history().map((x) => x.id)).toEqual([a.id, b.id]);
    expect(book.pending().map((x) => x.id)).toEqual([c.id]);
    for (let i = 0; i < 110; i++) book.answer(make().id, "loopback", "allow", {}, new Date(NOW.getTime() + 3000 + i));
    const h = book.history();
    expect(h).toHaveLength(100);
    expect(Date.parse(h[0]!.answeredAt!)).toBe(NOW.getTime() + 3000 + 109);
  });
});

describe("timeout", () => {
  test("expiry denies with the spec text, audits timeout and a late answer gets 409", () => {
    const { t, book, make, lines } = setup(60);
    const a = make();
    t.fire();
    const done = book.get(a.id)!;
    expect(done.status).toBe("denied");
    expect(done.message).toBe(timeoutMessage(60));
    expect(done.message).toBe("The owner did not answer within 60 minutes. Don't retry; continue with what you can and list this in your report.");
    expect(lines.map((l) => [l.decision, l.by])).toEqual([["timeout", "timeout"]]);
    expect(() => book.answer(a.id, "phone", "allow")).toThrow("already answered by timeout");
  });

  test("an answer clears the timer", () => {
    const { t, book, make } = setup();
    const a = make();
    book.answer(a.id, "loopback", "allow");
    expect(t.pending.size).toBe(0);
  });
});

describe("awayDecision", () => {
  const a = () => setup().make();
  test("asleep for the manager's cwd: immediate deny with the sleep wording", () => {
    const d = awayDecision(a(), snap(UNTIL), "/proj/sub", NOW)!;
    expect(d.decision).toBe("deny");
    expect(d.by).toBe("away");
    expect(d.message).toContain("The owner is asleep until 07:30");
    const s = setup();
    const ap = s.make();
    s.book.resolve(ap.id, d);
    expect(s.lines[0]!.decision).toBe("away");
    expect(toCliResult(s.book.get(ap.id)!)).toEqual({ behavior: "deny", message: d.message! });
  });
  test("protection off: still an immediate deny (a prompt would only wait out its timeout into the same deny)", () => {
    const d = awayDecision(a(), snap(UNTIL, "off"), "/proj", NOW)!;
    expect(d.by).toBe("away");
    expect(d.decision).toBe("deny");
  });
  test("a symlinked cwd matches the realpath'd sleep project; an unresolvable one is matched as given and logged", () => {
    const dir = mkdtempSync(join(tmpdir(), "away-"));
    try {
      const real = realpathSync(dir);
      const link = join(dir, "link");
      symlinkSync(real, link);
      expect(awayDecision(a(), snap(UNTIL, "off", real), link, NOW)?.by).toBe("away");
      const lines: string[] = [];
      expect(awayDecision(a(), snap(UNTIL, "off", real), join(real, "gone"), NOW, (l) => lines.push(l))?.by).toBe("away"); // below the project, as given
      expect(lines).toHaveLength(1);
      expect(lines[0]).toContain("cannot resolve");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
  test("none when awake, window over, other project or no snapshot", () => {
    expect(awayDecision(a(), snap(undefined), "/proj", NOW)).toBeNull();
    expect(awayDecision(a(), snap(UNTIL), "/proj", new Date(UNTIL))).toBeNull();
    expect(awayDecision(a(), snap(UNTIL), "/other", NOW)).toBeNull();
    expect(awayDecision(a(), snap(undefined, "off"), "/proj", NOW)).toBeNull(); // sleep off: the owner is asked, whatever the protection
    expect(awayDecision(a(), null, "/proj", NOW)).toBeNull();
  });
});

describe("toCliResult", () => {
  test("allow echoes the input, deny carries the message or a default", () => {
    const { book, make } = setup();
    const a = make("tool", { command: "ls" });
    expect(() => toCliResult(a)).toThrow(/pending/);
    book.answer(a.id, "x", "allow");
    expect(toCliResult(a)).toEqual({ behavior: "allow", updatedInput: { command: "ls" } });
    const b = make();
    book.answer(b.id, "x", "deny");
    expect(toCliResult(b)).toEqual({ behavior: "deny", message: "The owner denied this request." });
  });
  test("a question allow carries { questions, answers }", () => {
    const { book, make } = setup();
    const questions = [{ question: "Which?", header: "Pick", options: [], multiSelect: false }];
    const a = make("question", { questions });
    book.answer(a.id, "phone", "allow", { answers: { "Which?": "A" } });
    expect(toCliResult(a)).toEqual({ behavior: "allow", updatedInput: { questions, answers: { "Which?": "A" } } });
  });
});

describe("audit", () => {
  test("an approval answered at the TUI is audited as \"terminal\"; a terminal-kind prompt is not", () => {
    const { book, make, lines } = setup();
    const a = make();
    book.resolve(a.id, { decision: "deny", by: "terminal" });
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatchObject({ approval_id: a.id, decision: "terminal", by: "terminal", kind: "tool" });
    const t = book.createApproval({ managerId: "m1", requestId: "r2", tool: "Bash", input: {}, kind: "terminal" }, NOW);
    book.resolve(t.id, { decision: "deny", by: "terminal" });
    expect(lines).toHaveLength(1);
  });
  test("lines are under 512 bytes and never hold tool input or answer text", () => {
    const { book, make, lines } = setup();
    const a = make("question", { questions: SECRET, command: SECRET });
    book.answer(a.id, "phone-1", "allow", { message: SECRET, answers: { q: SECRET } });
    const text = renderAuditLine(lines[0]!);
    expect(Buffer.byteLength(text)).toBeLessThan(AUDIT_LINE_MAX_BYTES);
    expect(text).not.toContain(SECRET);
    expect(JSON.parse(text)).toMatchObject({ approval_id: a.id, manager_id: "m1", tool: "Bash", kind: "question", decision: "allow", by: "phone-1" });
  });
  test("hostile field values are cleaned, MCP tool names cut to the server", () => {
    const line: ApprovalAuditLine = { ts: "t", approval_id: "a", manager_id: `x${SECRET} y`, tool: "mcp__cm__approve", kind: "tool", decision: "deny", by: "q".repeat(500), latency_ms: 1 };
    const out = JSON.parse(renderAuditLine(line));
    expect(out).toMatchObject({ manager_id: "-", tool: "mcp__cm", by: "-" });
  });
  test("append writes 0600 JSONL, rotates at 5 MiB and reports failure as a value", () => {
    const dir = mkdtempSync(join(tmpdir(), "cm-appr-"));
    try {
      const path = join(dir, "host", "approvals.jsonl");
      const line: ApprovalAuditLine = { ts: "t", approval_id: "a", manager_id: "m", tool: "Bash", kind: "tool", decision: "allow", by: "loopback", latency_ms: 5 };
      expect(appendApprovalAudit(line, path)).toBeNull();
      expectMode(path, 0o600);
      writeFileSync(path, "x".repeat(AUDIT_ROTATE_BYTES));
      expect(appendApprovalAudit(line, path)).toBeNull();
      expect(readFileSync(`${path}.1`, "utf8").length).toBe(AUDIT_ROTATE_BYTES);
      expect(readFileSync(path, "utf8").trim().split("\n")).toHaveLength(1);
      expect(appendApprovalAudit(line, join(dir, "host", "approvals.jsonl", "nested"))).toMatch(/audit append failed/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("always allow (permission suggestions)", () => {
  const SUGG = [{ type: "addRules", rules: [{ toolName: "Bash", ruleContent: "echo hello *" }], behavior: "allow", destination: "localSettings" }]; // test-only
  const makeWith = (book: Approvals, suggestions: (Record<string, unknown> & { type: string })[] = SUGG) =>
    book.createApproval({ managerId: "m1", requestId: "r1", tool: "Bash", input: { command: "echo hello" }, kind: "tool", suggestions }, NOW);

  test("always allow answers with the suggestions as updatedPermissions", () => {
    const { book } = setup();
    const a = makeWith(book);
    expect(a.suggestions).toEqual(SUGG);
    const done = book.answer(a.id, "loopback", "allow", { always: true });
    expect(done.always).toBe(true);
    expect(toCliResult(done)).toEqual({ behavior: "allow", updatedInput: { command: "echo hello" }, updatedPermissions: SUGG });
  });

  test("a plain allow does not remember anything", () => {
    const { book } = setup();
    const done = book.answer(makeWith(book).id, "loopback", "allow");
    expect(toCliResult(done)).toEqual({ behavior: "allow", updatedInput: { command: "echo hello" } });
  });

  test("always is a 400 on a deny or without suggestions, and leaves the approval pending", () => {
    const { book, make } = setup();
    const a = makeWith(book);
    expect(() => book.answer(a.id, "loopback", "deny", { always: true })).toThrow('"always" needs an allow');
    expect(book.get(a.id)?.status).toBe("pending");
    const bare = make();
    expect(() => book.answer(bare.id, "loopback", "allow", { always: true })).toThrow("permission suggestions");
    expect(() => book.answer("nope", "loopback", "allow", { always: true })).toThrow("not found"); // unknown id with always: a 404, never remembered
    expect(() => book.answer("nope", "loopback", "allow", { always: true })).toThrow(expect.objectContaining({ reason: "not_found" }));
  });

  test("the audit records always and what was remembered, never the rule text", () => {
    const { book, lines } = setup();
    book.answer(makeWith(book).id, "d1", "allow", { always: true });
    book.answer(makeWith(book, [{ type: "setMode", mode: "acceptEdits", destination: "session" }]).id, "d1", "allow");
    expect(lines[0]).toMatchObject({ decision: "allow", always: true, caps: ["addRules:Bash"] });
    expect(JSON.stringify(lines[0])).not.toContain("echo hello");
    expect(lines[1]!.always).toBeUndefined();
  });
});
