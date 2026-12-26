import { afterEach, describe, expect, test } from "bun:test";
import { managersListText, managersShowText } from "../src/control/ops.text.ts";
import { homedir } from "node:os";
import { privateRecord, setPrivacy } from "../src/server/privacy.state.ts";
import { waitingOnOf, waitingText, type WaitingOn } from "../src/host/waiting.on.ts";
import { managerStatus } from "../src/web/lib/managers.status.ts";
import { one, projectIn, regs, setup } from "./manager.registry.fixture.ts";
import { useTempHome } from "./test.home.ts";

// test-only fixtures: a fixed clock and minimal worker views.
const NOW = Date.parse("2026-12-10T12:00:00.000Z");
const ago = (min: number) => new Date(NOW - min * 60_000).toISOString();
const worker = (name: string, type: string, min: number, status = "running" as const) => ({ name, type, description: `${type} task`, status, startedAt: ago(min) });

afterEach(async () => {
  await Promise.all(regs.splice(0).map((r) => r.stopAll()));
});
const home = useTempHome();

describe("waitingOnOf", () => {
  const base = { status: "waiting", approvals: [], workers: [] };
  test("running workers, with role, task and start time; ended ones are left out", () => {
    const w = waitingOnOf({ ...base, workers: [worker("wkr-a", "coder", 12), worker("wkr-b", "reviewer", 3), worker("old", "tester", 30, "completed" as never)] });
    expect(w).toEqual({ kind: "workers", workers: [
      { name: "wkr-a", role: "coder", task: "coder task", startedAt: ago(12) },
      { name: "wkr-b", role: "reviewer", task: "reviewer task", startedAt: ago(3) },
    ] });
  });
  test("a pending approval wins over workers", () => {
    const a = { kind: "question" as const, tool: "AskUserQuestion", createdAt: ago(4) };
    expect(waitingOnOf({ ...base, approvals: [a], workers: [worker("w", "coder", 1)] })).toEqual({ kind: "owner", what: "question", tool: "AskUserQuestion", since: ago(4) });
  });
  test("a crash-resume timer shows its due time; nothing known is null", () => {
    expect(waitingOnOf({ ...base, resumeAt: ago(-1) })).toEqual({ kind: "timer", due: ago(-1), label: "automatic resume" });
    expect(waitingOnOf(base)).toBeNull();
  });
  test("workers only count while the manager is waiting (a working one is not waiting)", () => {
    expect(waitingOnOf({ ...base, status: "working", workers: [worker("w", "coder", 1)] })).toBeNull();
  });
});

describe("waitingText", () => {
  test("lists workers with elapsed time, capped at three", () => {
    const w: WaitingOn = { kind: "workers", workers: [{ name: "coder", role: "coder", task: "", startedAt: ago(12) }, { name: "reviewer", role: "reviewer", task: "", startedAt: ago(3) }] };
    expect(waitingText(w, NOW)).toBe("Waiting on 2 helpers: coder (12m), reviewer (3m)");
    const many: WaitingOn = { kind: "workers", workers: ["a", "b", "c", "d"].map((n) => ({ name: n, role: n, task: "", startedAt: ago(1) })) };
    expect(waitingText(many, NOW)).toBe("Waiting on 4 helpers: a (1m), b (1m), c (1m) +1");
  });
  test("owner, timer and unknown", () => {
    expect(waitingText({ kind: "owner", what: "tool", tool: "Bash", since: ago(4) }, NOW)).toBe("Waiting for your approval (Bash, 4m)");
    expect(waitingText({ kind: "timer", due: ago(-2), label: "automatic resume" }, NOW)).toBe("Waiting for automatic resume in 2m");
    expect(waitingText(null, NOW)).toBeNull();
  });
});

describe("where it shows", () => {
  const rec = { status: "waiting" as const, exit: null, lastEventAt: ago(5), createdAt: ago(60) };
  const waitingOn: WaitingOn = { kind: "workers", workers: [{ name: "coder", role: "coder", task: "", startedAt: ago(12) }] };
  test("the dashboard status says what it waits on", () => {
    expect(managerStatus({ ...rec, waitingOn }, NOW, 1)).toMatchObject({ label: "Waiting for 1 helper", reason: "Waiting on 1 helper: coder (12m)" });
    expect(managerStatus(rec, NOW)).toMatchObject({ label: "Idle" });
  });
  test("managers list and show print it", () => {
    const m = { id: "4b0cf840-1111", agent: "manager", status: "waiting", mode: "chat", cwd: "/work/app", waitingOn };
    expect(managersListText({ managers: [m] }, NOW)).toBe("4b0cf840  manager  waiting  chat  /work/app  Waiting on 1 helper: coder (12m)");
    expect(managersShowText({ manager: m }, NOW).split("\n")[0]).toBe("Waiting on 1 helper: coder (12m)");
    expect(managersShowText({ manager: { ...m, waitingOn: null } }, NOW)).not.toContain("Waiting on");
  });
});

test("a list with and without the waiting column prints in either order", () => {
  const w: WaitingOn = { kind: "workers", workers: [{ name: "coder", role: "coder", task: "", startedAt: ago(2) }] };
  const a = { id: "aaaaaaaa-1", agent: "manager", status: "waiting", mode: "chat", cwd: "/w/a", waitingOn: w };
  const b = { id: "bbbbbbbb-2", agent: "manager", status: "working", mode: "chat", cwd: "/w/b" };
  const withIt = "aaaaaaaa  manager  waiting  chat  /w/a  Waiting on 1 helper: coder (2m)";
  expect(managersListText({ managers: [a, b] }, NOW)).toBe(`${withIt}\nbbbbbbbb  manager  working  chat  /w/b`);
  expect(managersListText({ managers: [b, a] }, NOW)).toBe(`bbbbbbbb  manager  working  chat  /w/b\n${withIt}`);
});

test("privacy mode masks paths in a worker's task line", () => {
  const w: WaitingOn = { kind: "workers", workers: [{ name: "c", role: "c", task: `edit ${homedir()}/secret/app.ts`, startedAt: ago(1) }] };
  const rec = { cwd: "/x", transcriptPath: null, waitingOn: w };
  expect((privateRecord(rec).waitingOn as typeof w).workers[0]!.task).toContain(`${homedir()}/secret`);
  setPrivacy(true);
  try {
    expect(JSON.stringify(privateRecord(rec).waitingOn)).not.toContain("secret/app.ts");
  } finally {
    setPrivacy(false);
  }
});

describe("the registry", () => {
  test("a pending approval is what a needs_you manager waits on; null once answered", async () => {
    const s = setup({ fixture: "permission-allow" });
    const m = await s.reg.start({ cwd: projectIn(home.home, "proj"), prompt: "run git status" });
    const a = await s.approval();
    expect(s.reg.status(m.id).manager.waitingOn).toMatchObject({ kind: "owner", what: "tool" });
    s.approvals.answer(a.id, "loopback", "allow");
    await s.turnEnd();
    expect(one(s.reg, m.id).status).toBe("waiting");
    expect(s.reg.waitingOn(m.id)).toBeNull();
  });
});
