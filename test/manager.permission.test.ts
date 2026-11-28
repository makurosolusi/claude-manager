import { describe, expect, test } from "bun:test";
import type { ApprovalAuditLine } from "../src/host/approvals.audit.ts";
import { Approvals, type CliResult } from "../src/host/approvals.ts";
import type { PermissionRequest } from "../src/host/chat.permission.ts";
import type { ChatProcess } from "../src/host/chat.process.ts";
import type { HostEvent, ManagerRecord } from "../src/host/host.types.ts";
import { bridgePermission, BY_HOST, WORKER_ASK_DENY, WORKER_QUESTION_DENY } from "../src/host/manager.permission.ts";

const rec = { id: "m1", cwd: "/tmp/project" } as ManagerRecord; // test-only

function setup() {
  const audits: ApprovalAuditLine[] = [];
  const events: HostEvent[] = [];
  const answers: CliResult[] = [];
  const pendingSeen: string[] = [];
  const approvals = new Approvals({ timeoutMin: 0, audit: (l) => (audits.push(l), null) });
  approvals.onPending = (a) => void pendingSeen.push(a.id);
  const child = { answerPermission: (_id: string, r: CliResult) => void answers.push(r) } as unknown as ChatProcess;
  const bridge = (req: Partial<PermissionRequest>) =>
    bridgePermission({
      rec, child, now: new Date(), changed: () => undefined, log: () => undefined,
      req: { requestId: "r1", toolName: "Bash", input: { command: "ls" }, toolUseId: null, agentId: null, ...req },
      d: { approvals, loadSnapshot: () => null, onEvent: (e) => void events.push(e) },
    });
  return { approvals, audits, events, answers, pendingSeen, bridge };
}

const settle = () => new Promise((r) => setTimeout(r, 0));

describe("worker prompts", () => {
  test("a worker's can_use_tool is denied at once by the host, pointing it at its manager, and audited", async () => {
    const s = setup();
    s.bridge({ agentId: "agent-7" });
    await settle();
    expect(s.answers).toEqual([{ behavior: "deny", message: WORKER_ASK_DENY }]);
    expect(s.approvals.pending()).toEqual([]);
    expect(s.pendingSeen).toEqual([]); // never reaches triage
    expect(s.events.map((e) => e.type)).toEqual(["resolved"]); // never broadcast as an approval to the owner
    expect(s.audits).toEqual([expect.objectContaining({ manager_id: "m1", tool: "Bash", kind: "tool", decision: "deny", by: BY_HOST })]);
  });

  test("a worker's AskUserQuestion and ExitPlanMode are denied: put it in the report", async () => {
    const s = setup();
    s.bridge({ agentId: "agent-7", toolName: "AskUserQuestion", input: { questions: [] } });
    s.bridge({ agentId: "agent-7", toolName: "ExitPlanMode", requestId: "r2", input: {} });
    await settle();
    expect(s.answers).toEqual([{ behavior: "deny", message: WORKER_QUESTION_DENY }, { behavior: "deny", message: WORKER_QUESTION_DENY }]);
    expect(s.audits.map((l) => [l.kind, l.by])).toEqual([["question", BY_HOST], ["plan", BY_HOST]]);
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
    expect(s.answers).toEqual([{ behavior: "allow", updatedInput: { command: "ls" } }]);
  });
});
