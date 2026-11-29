import { afterEach, describe, expect, spyOn, test } from "bun:test";
import { appendFileSync, readFileSync } from "node:fs";
import { decisionsCommand } from "../src/commands/decisions.command.ts";
import { appendDecision, decisionsPath, readDecisions } from "../src/policy/decisions.log.ts";
import { isHostControl } from "../src/policy/policy.bash.host.ts";
import { decisionsModule, routeDecisions } from "../src/server/decisions.api.ts";
import { useTempHome } from "./test.home.ts";

useTempHome();
const RISK = { reversible: true, outsideProject: false, touchesSecrets: false, risk: "low" } as const;
const ok = (over: Record<string, unknown> = {}) => ({ project: "/work/a", managerId: "m1", worker: "coder", decision: "declined", reason: "not in the brief at all", riskCheck: RISK, ...over });
const lines = () => readFileSync(decisionsPath(), "utf8").trim().split("\n");

describe("decision log", () => {
  test("rejects a missing or short reason and a missing or partial riskCheck; nothing is written", () => {
    for (const bad of [ok({ reason: undefined }), ok({ reason: "too short" }), ok({ riskCheck: undefined }), ok({ riskCheck: { ...RISK, risk: "huge" } }),
      ok({ riskCheck: { risk: "low", reversible: true, outsideProject: false } }), ok({ decision: "maybe" }), ok({ worker: "" })]) {
      expect(() => appendDecision(bad)).toThrow();
    }
    expect(readDecisions()).toEqual({ items: [] });
  });

  test("appends one line per record, masks secrets and caps the summary", () => {
    appendDecision(ok({ summary: `curl -H "Authorization: Bearer sk-ant-api03-${"A1b2C3d4".repeat(6)}" ${"x".repeat(400)}` }));
    appendDecision(ok({ decision: "granted", grant: { caps: ["shell"], ttlMin: 30, overlayId: "o1" } }));
    expect(lines()).toHaveLength(2);
    const [newest, oldest] = readDecisions().items;
    expect(newest).toMatchObject({ decision: "granted", grant: { caps: ["shell"], ttlMin: 30, overlayId: "o1" } });
    expect(oldest!.summary!.length).toBeLessThanOrEqual(300);
    expect(oldest!.summary).not.toContain("sk-ant-api03");
  });

  test("pages newest first with a byte cursor, across chunk boundaries, and filters", () => {
    for (let i = 0; i < 230; i++) appendDecision(ok({ worker: `w${i}`, project: i % 2 ? "/work/b" : "/work/a", reason: `reason number ${i} ${"r".repeat(400)}` }), new Date(Date.UTC(2026, 0, 1, 0, i)));
    appendFileSync(decisionsPath(), "{torn line\n");
    const p1 = readDecisions({ limit: 100 });
    expect(p1.items[0]!.worker).toBe("w229");
    expect(p1.items).toHaveLength(100);
    const p2 = readDecisions({ limit: 100, before: p1.next });
    const p3 = readDecisions({ limit: 100, before: p2.next });
    expect(p2.items[0]!.worker).toBe("w129");
    expect(p3.items.map((r) => r.worker).at(-1)).toBe("w0");
    expect(p3.next).toBeUndefined();
    expect(p3.items).toHaveLength(30);
    expect(readDecisions({ project: "/work/b", limit: 200 }).items.every((r) => r.project === "/work/b")).toBe(true);
    expect(readDecisions({ project: "/work/b", limit: 200 }).items).toHaveLength(115);
    expect(readDecisions({ decision: "granted" }).items).toEqual([]);
  });
});

describe("decisions command", () => {
  const out: string[] = [];
  spyOn(console, "log").mockImplementation((...a: unknown[]) => void out.push(a.join(" ")));
  afterEach(() => { out.length = 0; delete process.env.CLAUDE_MANAGER_HOST_SESSION; });
  const add = ["add", "--worker", "coder", "--decision", "did-it-myself", "--reason", "ran the migration myself", "--risk", "medium",
    "--reversible", "no", "--outside-project", "no", "--secrets", "no", "--summary", "bun run migrate"];

  test("add records the interactive session's decision; list prints it", async () => {
    expect(await decisionsCommand.run(add)).toBe(0);
    const [rec] = readDecisions().items;
    expect(rec).toMatchObject({ worker: "coder", decision: "did-it-myself", sessionId: "interactive", project: process.cwd(),
      riskCheck: { reversible: false, outsideProject: false, touchesSecrets: false, risk: "medium" }, summary: "bun run migrate" });
    out.length = 0;
    expect(await decisionsCommand.run(["list", "--project", "--limit", "5"])).toBe(0);
    expect(out[0]).toContain("DECISION");
    expect(out[1]).toContain("did-it-myself");
    expect(out[1]).toContain("ran the migration myself");
  });

  test("add without a reason or with a bad yes/no fails; list on an empty log says so", async () => {
    await expect(Promise.resolve().then(() => decisionsCommand.run(add.slice(0, 5).concat(add.slice(7))))).rejects.toThrow("reason is required");
    await expect(Promise.resolve().then(() => decisionsCommand.run(add.map((w) => (w === "no" ? "maybe" : w))))).rejects.toThrow("--reversible must be yes or no");
    await decisionsCommand.run(["list"]);
    expect(out).toEqual(["no manager decisions yet"]);
  });

  test("a host manager's shell records its manager id", async () => {
    process.env.CLAUDE_MANAGER_HOST_SESSION = "11111111-2222-3333-4444-555555555555";
    await decisionsCommand.run(add);
    expect(readDecisions().items[0]!.managerId).toBe("11111111-2222-3333-4444-555555555555");
  });
});

describe("bash host classification", () => {
  test("decisions add/list are not host control; other claude-manager calls stay control", () => {
    expect(isHostControl(`claude-manager decisions add --worker coder --decision declined --reason "not in the brief" --risk low --reversible yes --outside-project no --secrets no`)).toBe(false);
    expect(isHostControl("claude-manager decisions list --project --limit 50")).toBe(false);
    expect(isHostControl("claude-manager decisions rm x")).toBe(true);
    expect(isHostControl("claude-manager policy apply")).toBe(true);
    expect(isHostControl("claude-manager decisions list && claude-manager policy apply")).toBe(true);
  });
});

describe("GET /api/decisions", () => {
  const get = async (qs: string) => {
    const res = routeDecisions(new URL(`http://x/api/decisions${qs}`));
    return { status: res.status, body: (await res.json()) as any };
  };
  test("default page of 50, newest first, with a cursor; filters by project, manager and decision", async () => {
    for (let i = 0; i < 60; i++) appendDecision(ok({ worker: `w${i}`, managerId: i < 5 ? "m2" : "m1", decision: i % 3 ? "declined" : "escalated-to-owner" }));
    const p1 = await get("");
    expect(p1.body.items).toHaveLength(50);
    expect(p1.body.items[0].worker).toBe("w59");
    const p2 = await get(`?before=${p1.body.next}`);
    expect(p2.body.items).toHaveLength(10);
    expect(p2.body.next).toBeUndefined();
    expect((await get("?manager=m2")).body.items).toHaveLength(5);
    expect((await get("?decision=escalated-to-owner&limit=100")).body.items).toHaveLength(20);
    expect((await get("?project=/elsewhere")).body.items).toEqual([]);
  });
  test("bad parameters are a 400; the module is read-only", async () => {
    for (const qs of ["?decision=maybe", "?limit=0", "?limit=999", "?before=abc"]) expect((await get(qs)).status).toBe(400);
    expect(decisionsModule.matches("/api/decisions/")).toBe(true);
    expect(decisionsModule.isWrite("POST", "/api/decisions")).toBe(false);
  });
  test("a missing log is an empty page", async () => {
    expect((await get("")).body).toEqual({ items: [] });
  });
});
