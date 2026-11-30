import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ApprovalAuditLine } from "../src/host/approvals.audit.ts";
import { Approvals, type CliResult } from "../src/host/approvals.ts";
import type { PermissionRequest } from "../src/host/chat.permission.ts";
import type { ChatProcess } from "../src/host/chat.process.ts";
import type { HostEvent, ManagerRecord } from "../src/host/host.types.ts";
import { bridgePermission, BY_HOST, WORKER_QUESTION_DENY, workerDecision } from "../src/host/manager.permission.ts";
import { snapshotFor } from "./policy.eval.fixture.ts";

const rec = { id: "m1", cwd: "/tmp/project" } as ManagerRecord; // test-only
const CURL = { command: "curl example.test" }; // test-only

function setup(askManager = true) {
  const audits: ApprovalAuditLine[] = [];
  const events: HostEvent[] = [];
  const answers: CliResult[] = [];
  const approvals = new Approvals({ timeoutMin: 0, audit: (l) => (audits.push(l), null) });
  const child = { answerPermission: (_id: string, r: CliResult) => void answers.push(r) } as unknown as ChatProcess;
  const bridge = (req: Partial<PermissionRequest>) =>
    bridgePermission({
      rec, child, now: new Date(), changed: () => undefined, log: () => undefined,
      req: { requestId: "r1", toolName: "Bash", input: CURL, toolUseId: null, agentId: null, ...req },
      d: { approvals, loadSnapshot: () => snapshotFor("balanced", {}, { workersAskManager: askManager }), onEvent: (e) => void events.push(e) },
    });
  return { approvals, audits, events, answers, bridge };
}

const settle = () => new Promise((r) => setTimeout(r, 0));

describe("worker prompts", () => {
  test("a worker's tool prompt is denied at once: no approval event, nothing pending", async () => {
    const s = setup();
    s.bridge({ agentId: "agent-7" });
    await settle();
    expect(s.approvals.pending()).toEqual([]);
    expect(s.events.map((e) => e.type)).toEqual(["resolved"]);
    expect(s.answers).toEqual([{ behavior: "deny", message: WORKER_QUESTION_DENY }]);
    expect(s.audits.map((l) => [l.kind, l.by])).toEqual([["tool", BY_HOST]]);
  });

  test("a worker's AskUserQuestion and ExitPlanMode are routed to the manager (denied with a report-it message)", async () => {
    const s = setup();
    s.bridge({ agentId: "agent-7", toolName: "AskUserQuestion", input: { questions: [] } });
    s.bridge({ agentId: "agent-7", toolName: "ExitPlanMode", requestId: "r2", input: {} });
    await settle();
    expect(s.answers).toEqual([{ behavior: "deny", message: WORKER_QUESTION_DENY }, { behavior: "deny", message: WORKER_QUESTION_DENY }]);
    expect(s.approvals.pending()).toEqual([]);
    expect(s.audits.map((l) => [l.kind, l.by])).toEqual([["question", BY_HOST], ["plan", BY_HOST]]);
  });

  test("workerDecision: a host deny for what the matrix doesn't allow and for every question or plan, with the report-to-manager text", () => {
    const snap = snapshotFor("balanced", {}, { workersAskManager: true, projectDir: "/tmp/project" });
    const deny = { decision: "deny" as const, by: BY_HOST, message: WORKER_QUESTION_DENY };
    expect(workerDecision({ toolName: "Bash", input: CURL, cwd: "/tmp/project" }, snap)).toEqual(deny);
    expect(WORKER_QUESTION_DENY).toStartWith("claude-manager: workers don't ask the owner. Stop this step and report to your manager");
    expect(workerDecision({ toolName: "AskUserQuestion", input: { questions: [] } }, snap)).toEqual(deny);
    expect(workerDecision({ toolName: "ExitPlanMode", input: {} }, snap)).toEqual(deny);
  });

  test("workerDecision: a tool call the matrix allows is allowed", () => {
    const dir = realpathSync(mkdtempSync(join(tmpdir(), "mp-")));
    try {
      const snap = snapshotFor("balanced", {}, { workersAskManager: true, projectDir: dir });
      const read = { toolName: "Read", input: { file_path: join(dir, "a.ts") }, cwd: dir };
      expect(workerDecision({ ...read, agentType: "coder" }, snap)).toEqual({ decision: "allow", by: BY_HOST });
      expect(workerDecision(read, snap)).toMatchObject({ decision: "deny" }); // no agent_type: the `unknown` row, which has no allow
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("workerDecision judges the project as the worker's cwd, not the host's own CLAUDE_PROJECT_DIR", () => {
    const dir = realpathSync(mkdtempSync(join(tmpdir(), "mp-")));
    const prev = process.env.CLAUDE_PROJECT_DIR;
    try {
      for (const d of ["host", "worker"]) mkdirSync(join(dir, d));
      process.env.CLAUDE_PROJECT_DIR = join(dir, "host"); // the host's env names another project
      const snap = snapshotFor("balanced", {}, { workersAskManager: true });
      const read = (p: string) => workerDecision({ toolName: "Read", input: { file_path: join(dir, p) }, cwd: join(dir, "worker"), agentType: "coder" }, snap);
      expect(read("worker/a.ts")).toEqual({ decision: "allow", by: BY_HOST });
      expect(read("host/a.ts")).toMatchObject({ decision: "deny" });
    } finally {
      if (prev === undefined) delete process.env.CLAUDE_PROJECT_DIR;
      else process.env.CLAUDE_PROJECT_DIR = prev;
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("workersAskManager off: workerDecision is null and a worker's prompt is filed for the owner, as in v1", async () => {
    const req = { toolName: "Bash", input: CURL };
    expect(workerDecision(req, snapshotFor("balanced", {}, { workersAskManager: false }))).toBeNull();
    expect(workerDecision(req, null)).toMatchObject({ decision: "deny", by: BY_HOST });
    const s = setup(false);
    s.bridge({ agentId: "agent-7" });
    await settle();
    expect(s.approvals.pending()).toHaveLength(1);
    expect(s.events.map((e) => e.type)).toEqual(["approval"]);
  });

  test("the manager's own question (no agent_id) still goes to the owner", async () => {
    const s = setup();
    s.bridge({ toolName: "AskUserQuestion", input: { questions: [] } });
    await settle();
    expect(s.approvals.pending()).toHaveLength(1);
    expect(s.answers).toEqual([]);
  });

  test("the manager's own request (no agent_id) goes to the owner and the answer reaches the child", async () => {
    const s = setup();
    s.bridge({});
    await settle();
    const [pending] = s.approvals.pending();
    expect(pending).toMatchObject({ managerId: "m1", tool: "Bash", status: "pending" });
    s.approvals.answer(pending!.id, "dev-1", "allow");
    await settle();
    expect(s.answers).toEqual([{ behavior: "allow", updatedInput: CURL }]);
  });
});
