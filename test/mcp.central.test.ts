import { describe, expect, test } from "bun:test";
import { addHandoff } from "../src/host/central.handoffs.ts";
import { centralVerbs, type CentralDeps } from "../src/host/central.ts";
import { HostCallError } from "../src/host/host.client.ts";
import { openTasksDb } from "../src/tasks/tasks.db.ts";
import type { HostCall } from "../src/host/host.types.ts";
import type { ManagerRecord } from "../src/host/manager.record.ts";
import { centralRole, centralTools, OVERVIEW_MAX, overviewText } from "../src/mcp/mcp.central.ts";
import { buildTools } from "../src/mcp/mcp.tools.ts";
import { loadConfig } from "../src/config/config.store.ts";
import { useTempHome } from "./test.home.ts";

useTempHome();

const rec = (id: string, projectKey: string, central?: true) => ({ id, projectKey, cwd: `/w/${projectKey}`, ...(central ? { central } : {}) }) as unknown as ManagerRecord;
const LIST = [rec("c1", "central", true), rec("m1", "acme"), rec("m2", "shop")];
const names = (role: Parameters<typeof centralTools>[1]) => centralTools({ managerId: "x", call: async () => ({}) }, role).map((t) => t.name);

function recorder(result: unknown = {}) {
  const calls: unknown[] = [];
  return { calls, call: async (req: HostCall) => { calls.push(req); return result; } };
}

describe("which Central tools a manager is offered", () => {
  test("role: central, member while one exists, none without one; an unreadable state counts as none", () => {
    expect(centralRole("c1", () => LIST)).toBe("central");
    expect(centralRole("m1", () => LIST)).toBe("member");
    expect(centralRole("m1", () => LIST.slice(1))).toBe("none");
    const err = process.stderr.write;
    process.stderr.write = () => true;
    try {
      expect(centralRole("m1", () => { throw new Error("broken"); })).toBe("none");
    } finally {
      process.stderr.write = err;
    }
  });

  test("Central gets delegate and overview; a member gets report; none gets nothing", () => {
    expect(names("central")).toEqual(["central_delegate", "central_overview"]);
    expect(names("member")).toEqual(["central_report"]);
    expect(names("none")).toEqual([]);
  });

  test("buildTools: a member loses show_owner and drive_dashboard; Central keeps them; no Central is today's list", () => {
    const deps = { managerId: "m", call: async () => ({}), loadConfig };
    const list = (role: "central" | "member" | "none") => buildTools(deps, false, role).map((t) => t.name);
    expect(list("member")).not.toContain("show_owner");
    expect(list("member")).not.toContain("drive_dashboard");
    expect(list("member")).toContain("central_report");
    expect(list("central")).toEqual(expect.arrayContaining(["show_owner", "drive_dashboard", "central_delegate", "central_overview"]));
    expect(list("central")).not.toContain("central_report");
    expect(list("none")).toEqual(expect.arrayContaining(["show_owner", "drive_dashboard"]));
    expect(list("none").filter((n) => n.startsWith("central_"))).toEqual([]);
  });
});

describe("handlers call the host verbs by name and shape", () => {
  const tool = (role: "central" | "member", name: string, call: (req: HostCall) => Promise<unknown>) => centralTools({ managerId: "me", call }, role).find((t) => t.name === name)!;

  test("central_delegate sends project, the owner's inbox ids and the brief", async () => {
    const r = recorder({ managerId: "m1", label: "acme", moved: 2, delivered: "turn" });
    const res = await tool("central", "central_delegate", r.call).handler({ project: " acme ", inbox: [3, 4, "x", -1], brief: "the invoice bug" });
    expect(r.calls).toEqual([{ verb: "central.delegate", args: { managerId: "me", project: "acme", inbox: [3, 4], brief: "the invoice bug" } }]);
    expect(res.isError).toBeFalsy();
    expect(res.content[0]!.text).toContain('"delivered":"turn"');
    expect((await tool("central", "central_delegate", r.call).handler({})).isError).toBe(true);
    expect(r.calls).toHaveLength(1);
  });

  test("central_report checks kind and title, then sends them", async () => {
    const r = recorder({ delivered: "note" });
    const report = tool("member", "central_report", r.call);
    expect((await report.handler({ kind: "nope", title: "x" })).isError).toBe(true);
    const ok = await report.handler({ kind: "done", title: "Invoice rounding fixed", body: "tests pass" });
    expect(ok.isError).toBeFalsy();
    expect(r.calls).toEqual([{ verb: "central.report", args: { managerId: "me", kind: "done", title: "Invoice rounding fixed", body: "tests pass" } }]);
  });

  test("a host refusal and an unreachable host are tool errors", async () => {
    const refused = await tool("member", "central_report", async () => { throw new HostCallError("only Central", 403); }).handler({ kind: "ask", title: "t" });
    expect(refused).toMatchObject({ isError: true });
    expect(refused.content[0]!.text).toContain("only Central");
    const down = await tool("central", "central_overview", async () => { throw new Error("ECONNREFUSED"); }).handler({});
    expect(down.isError).toBe(true);
    expect(down.content[0]!.text).toContain("not reachable");
  });

  test("central_overview renders whatever comes back as compact text", async () => {
    const r = recorder({ projects: [{ project: "acme", manager: { label: "acme", status: "idle" }, openTasks: 3, topTasks: ["fix invoices", "ship v2"] }] });
    const res = await tool("central", "central_overview", r.call).handler({});
    expect(r.calls).toEqual([{ verb: "central.overview", args: { managerId: "me" } }]);
    expect(res.content[0]!.text).toBe('## acme\nmanager: {"label":"acme","status":"idle"}\nopenTasks: 3\ntopTasks: fix invoices; ship v2');
  });
});

test("central_overview from the real verb carries no handed-out work: the answer Central reads is unchanged", async () => {
  const db = openTasksDb();
  addHandoff(db, { at: Date.now(), project: "acme", cwd: "/w/acme", managerId: "m1", text: "fix invoices", inboxIds: [], delivered: "turn" });
  const verbs = centralVerbs({ reg: { list: () => LIST } as unknown as CentralDeps["reg"], paused: () => false, db, folders: () => [], notes: () => [], log: () => undefined });
  const call = async (req: HostCall) => verbs["central.overview"](req.args as { managerId?: string });
  const res = await centralTools({ managerId: "c1", call }, "central").find((t) => t.name === "central_overview")!.handler({});
  expect(res.isError).toBeFalsy();
  expect(res.content[0]!.text).not.toContain("fix invoices");
  expect(verbs["central.overview"]({}).handoffs).toHaveLength(1);
  db.close();
});

test("overviewText: empty, odd and oversized answers", () => {
  expect(overviewText({ projects: [] })).toBe("No projects on this host yet.");
  expect(overviewText(null)).toStartWith("Unexpected answer");
  const big = overviewText({ projects: [{ project: "p", notes: "x".repeat(OVERVIEW_MAX * 2) }] });
  expect(big.length).toBeLessThan(OVERVIEW_MAX + 100);
  expect(big).toContain("(cut:");
});
