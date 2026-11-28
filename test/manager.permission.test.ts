import { describe, expect, test } from "bun:test";
import type { ApprovalAuditLine } from "../src/host/approvals.audit.ts";
import { Approvals, type CliResult } from "../src/host/approvals.ts";
import type { PermissionRequest } from "../src/host/chat.permission.ts";
import type { ChatProcess } from "../src/host/chat.process.ts";
import type { HostEvent, ManagerRecord } from "../src/host/host.types.ts";
import { bridgePermission, BY_HOST, WORKER_ASK_DENY, WORKER_QUESTION_DENY, workerDecision } from "../src/host/manager.permission.ts";
import type { Capability, PolicySnapshot } from "../src/policy/policy.types.ts";
import { snapshotFor } from "./policy.eval.fixture.ts";

const rec = { id: "m1", cwd: "/tmp/project" } as ManagerRecord; // test-only
const CURL = { command: "curl example.test" }; // test-only: a shell command no floor catches

/** Escalation on, the manager may grant `caps` (test-only). */
const grantable = (caps: Capability[] = ["shell"], extra: Partial<PolicySnapshot> = {}): PolicySnapshot =>
  ({ ...snapshotFor("balanced"), escalate: true, delegate: { enabled: true, caps }, ...extra });

function setup(o: { snapshot?: PolicySnapshot | null; agentType?: (id: string) => string | undefined } = {}) {
  const audits: ApprovalAuditLine[] = [];
  const events: HostEvent[] = [];
  const answers: CliResult[] = [];
  const pendingSeen: string[] = [];
  const logs: string[] = [];
  const approvals = new Approvals({ timeoutMin: 0, audit: (l) => (audits.push(l), null) });
  approvals.onPending = (a) => void pendingSeen.push(a.id);
  const child = { answerPermission: (_id: string, r: CliResult) => void answers.push(r) } as unknown as ChatProcess;
  const snapshot = o.snapshot === undefined ? grantable() : o.snapshot;
  const bridge = (req: Partial<PermissionRequest>) =>
    bridgePermission({
      rec, child, now: new Date(), changed: () => undefined, log: (l) => void logs.push(l),
      req: { requestId: "r1", toolName: "Bash", input: CURL, toolUseId: null, agentId: null, ...req },
      d: { approvals, loadSnapshot: () => snapshot, onEvent: (e) => void events.push(e) },
      ...(o.agentType ? { agentType: o.agentType } : {}),
    });
  return { approvals, audits, events, answers, pendingSeen, logs, bridge };
}

const settle = () => new Promise((r) => setTimeout(r, 0));

describe("worker prompts", () => {
  test("a prompt the manager can grant is denied at once by the host, pointing it at its manager, and audited", async () => {
    const s = setup();
    s.bridge({ agentId: "agent-7" });
    await settle();
    expect(s.answers).toEqual([{ behavior: "deny", message: WORKER_ASK_DENY }]);
    expect(s.approvals.pending()).toEqual([]);
    expect(s.pendingSeen).toEqual([]); // never reaches triage
    expect(s.events.map((e) => e.type)).toEqual(["resolved"]); // never broadcast as an approval to the owner
    expect(s.audits).toEqual([expect.objectContaining({ manager_id: "m1", tool: "Bash", kind: "tool", decision: "deny", by: BY_HOST })]);
  });

  test("a worker's AskUserQuestion and ExitPlanMode are denied: put it in the report (even with the policy off)", async () => {
    const s = setup({ snapshot: null });
    s.bridge({ agentId: "agent-7", toolName: "AskUserQuestion", input: { questions: [] } });
    s.bridge({ agentId: "agent-7", toolName: "ExitPlanMode", requestId: "r2", input: {} });
    await settle();
    expect(s.answers).toEqual([{ behavior: "deny", message: WORKER_QUESTION_DENY }, { behavior: "deny", message: WORKER_QUESTION_DENY }]);
    expect(s.audits.map((l) => [l.kind, l.by])).toEqual([["question", BY_HOST], ["plan", BY_HOST]]);
  });

  test("what no grant can fix goes to the owner: policy off, outside the scope, delegation off, unmodelled tool, a floor", async () => {
    const cases: [PolicySnapshot | null, Partial<PermissionRequest>][] = [
      [null, {}],
      [grantable(["read"]), {}],
      [{ ...grantable(), delegate: { enabled: false, caps: ["shell"] } }, {}],
      [grantable(), { toolName: "SomeNewTool", input: {} }],
      [grantable(["edit"]), { toolName: "Edit", input: { file_path: "/tmp/project/.git/config" } }], // protected path
    ];
    for (const [snapshot, req] of cases) {
      const s = setup({ snapshot });
      s.bridge({ agentId: "agent-7", ...req });
      await settle();
      expect(s.answers).toEqual([]);
      const [pending] = s.approvals.pending();
      expect(pending).toMatchObject({ agentId: "agent-7", status: "pending" });
      expect(s.pendingSeen).toEqual([pending!.id]);
      expect(s.events.map((e) => e.type)).toEqual(["approval"]);
    }
  });

  test("the worker's agent type picks its policy row: an ask cell there is grantable, the unknown row's default is not", () => {
    const base = snapshotFor("balanced");
    const snapshot: PolicySnapshot = {
      ...base, escalate: false, delegate: { enabled: true, caps: ["shell"] }, matrix: { ...base.matrix, coder: { ...base.matrix.unknown!, shell: "ask" } },
    };
    const p = { managerId: "m1", cwd: "/tmp/project", tool: "Bash", input: CURL, agentId: "agent-7", snapshot, now: new Date(), log: () => undefined };
    expect(workerDecision({ ...p, agentType: "coder" })).toEqual({ decision: "deny", by: BY_HOST, message: WORKER_ASK_DENY });
    expect(workerDecision(p)).toBeNull(); // unknown row, default cell, no escalation: Claude Code's own prompt, for the owner
    const s = setup({ snapshot, agentType: (id) => (id === "agent-7" ? "coder" : undefined) });
    s.bridge({ agentId: "agent-7" });
    expect(s.approvals.pending()).toEqual([]);
  });

  test("a compound shell command with escalation off goes to the owner: no grant lifts compound shell", () => {
    const p = { managerId: "m1", cwd: "/tmp/project", tool: "Bash", agentId: "agent-7", agentType: "coder", now: new Date(), log: () => undefined };
    const snapshot = grantable(["shell"], { escalate: false });
    expect(workerDecision({ ...p, snapshot, input: { command: "curl example.test | head" } })).toBeNull();
    expect(workerDecision({ ...p, snapshot, input: CURL })).toEqual({ decision: "deny", by: BY_HOST, message: WORKER_ASK_DENY }); // simple: still grantable
  });

  test("a failing policy check is logged and the prompt goes to the owner", async () => {
    const broken = { ...grantable(), matrix: null } as unknown as PolicySnapshot;
    const s = setup({ snapshot: broken });
    s.bridge({ agentId: "agent-7" });
    await settle();
    expect(s.approvals.pending()).toHaveLength(1);
    expect(s.logs).toEqual([expect.stringContaining("policy check of worker agent-7's Bash prompt failed, asking the owner")]);
  });

  test("the manager's own request (no agent_id) still goes to the owner", async () => {
    const s = setup();
    s.bridge({});
    await settle();
    const [pending] = s.approvals.pending();
    expect(pending).toMatchObject({ managerId: "m1", tool: "Bash", status: "pending" });
    expect(s.pendingSeen).toEqual([pending!.id]);
    expect(s.events.map((e) => e.type)).toEqual(["approval"]);
    expect(s.answers).toEqual([]);
    s.approvals.answer(pending!.id, "dev-1", "allow");
    await settle();
    expect(s.answers).toEqual([{ behavior: "allow", updatedInput: CURL }]);
  });
});
