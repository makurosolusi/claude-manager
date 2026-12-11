import type { Caller } from "../control/control.caller.ts";
import type { Op } from "../control/control.types.ts";
import { toolError, toolOk, type McpTool, type ToolResult } from "./mcp.server.ts";

// app_read, app_change, usage and open_link: the whole app for a host manager, on the same operations as the CLI. The app's
// code is loaded on the first call, so the server of a manager that never uses these stays light.

export interface AppToolDeps { managerId: string; project?: string }

const isRecord = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const msg = (err: unknown) => (err instanceof Error ? err.message : String(err));
const OUTPUT_MAX = 60_000;
const capped = (v: unknown): ToolResult => {
  const t = JSON.stringify(v);
  return t.length <= OUTPUT_MAX ? toolOk(t) : toolError(`the answer is ${t.length} characters (limit ${OUTPUT_MAX}); ask for less (page, pageSize, limit, project or one record).`);
};
async function guarded(what: string, fn: () => Promise<ToolResult>): Promise<ToolResult> {
  try {
    return await fn();
  } catch (err) {
    return toolError(`${what}: ${msg(err)}`);
  }
}

export function appTools(d: AppToolDeps): McpTool[] {
  const caller: Caller = { agent: true, id: d.managerId, by: `manager:${d.managerId}`.slice(0, 64) };
  const withDb = async <T>(fn: (db: import("bun:sqlite").Database) => Promise<T>): Promise<T> => {
    const db = (await import("../db/db.schema.ts")).openDb();
    try {
      return await fn(db);
    } finally {
      db.close();
    }
  };
  const run = (name: string, args: Record<string, unknown>, write: boolean) => guarded(name, async () => {
    const [{ findOp, OPS }, { isRead }, { runOp }, { synopsis }] = await Promise.all([
      import("../control/ops.catalog.ts"), import("../control/control.types.ts"), import("../control/control.run.ts"), import("../control/control.usage.ts"),
    ]);
    const row = (o: Op) => ({ op: o.id, summary: o.summary, inputs: synopsis(o).replace(/ --yes| \[--dry-run\]| \[--json\]/g, ""), ...(o.destructive ? { destructive: true } : {}) });
    if (args.op === undefined || args.op === "list") return capped(OPS.filter((o) => isRead(o) !== write).map(row));
    const op = findOp(String(args.op));
    if (!op || isRead(op) === write) return toolError(op ? `${op.id} ${write ? "only reads; use app_read" : "changes something; use app_change"}.` : `no operation "${String(args.op)}"; call ${name} with op "list".`);
    const input = isRecord(args.input) ? args.input : {};
    return withDb(async (db) => {
      if (!write) return capped(await runOp(op, input, { db, caller }));
      const dryRun = args.dryRun === true || (op.destructive === true && args.confirm !== true);
      const r = await runOp(op, input, { db, caller, dryRun });
      return capped(dryRun && args.dryRun !== true ? { ...r, note: "Hard to undo, so nothing changed yet. Call again with confirm: true to do it." } : r);
    });
  });
  const OP = { type: "string", description: 'operation id, e.g. "agents.list"; "list" lists them with their inputs' };
  const INPUT = { type: "object", description: "the operation's inputs by name (positional ones too), e.g. {\"name\":\"coder\"}; a file input takes the text itself" };
  return [
    {
      name: "app_read",
      description: "Read anything the dashboard shows: agents, tiers, managers, workers, sessions, usage, budget, devices, service, brain, Claude settings, machine, decisions, audit. Answer from this, not from memory.",
      inputSchema: { type: "object", properties: { op: OP, input: INPUT }, required: ["op"] },
      handler: (args) => run("app_read", args, false),
    },
    {
      name: "app_change",
      description: "Change anything the dashboard can, as the owner's deputy; recorded as yours in the audit. Destructive operations show what they would change until you pass confirm: true. " +
        'Settings: op "config.set" with input {key, value}, or "config.reset" with {key}. Pairing a phone and secret values stay with the owner, and so do approvals except a pending prompt of your own worker, unless the owner turned managerApprovals off (op managers.approve or managers.deny, with a reason).',
      inputSchema: { type: "object", properties: { op: OP, input: INPUT, dryRun: { type: "boolean" }, confirm: { type: "boolean" } }, required: ["op"] },
      handler: (args) => args.op !== "config.set" && args.op !== "config.reset" ? run("app_change", args, true) : guarded("app_change", async () => {
        const { changeSetting } = await import("../control/config.change.ts");
        const input = isRecord(args.input) ? args.input : {};
        if (args.op === "config.set" && input.value === undefined) return toolError("config.set needs input {key, value}.");
        return withDb(async (db) => capped(await changeSetting(String(input.key), args.op === "config.set" ? { value: input.value } : null, { db, caller, dryRun: args.dryRun === true })));
      }),
    },
    {
      name: "usage",
      description: "Tokens, requests, estimated cost and top consumers from the real data, freshly imported; same numbers as the dashboard. Default: this project, last 30 days. Say it is an estimate.",
      inputSchema: {
        type: "object",
        properties: {
          project: { type: "string" }, allProjects: { type: "boolean" }, session: { type: "string" }, agent: { type: "string" }, model: { type: "string" },
          since: { type: "string", description: "7d, 24h, today or a date" }, by: { enum: ["project", "agent", "model", "day", "session"] }, limit: { type: "integer" },
        },
      },
      handler: (args) => guarded("usage", async () => {
        const { usageReport } = await import("../control/usage.report.ts");
        const text = (k: string) => (typeof args[k] === "string" ? { [k]: args[k] as string } : {});
        const q = { ...text("project"), ...text("session"), ...text("agent"), ...text("model"), ...text("since"), ...text("by"), ...(args.allProjects === true ? { allProjects: true } : {}), ...(typeof args.limit === "number" ? { limit: args.limit } : {}) };
        return withDb(async (db) => capped(await usageReport(db, q, { cwd: d.project ?? process.cwd() })));
      }),
    },
    {
      name: "open_link",
      description: "The exact dashboard address of a page, tab or record, to give the owner. Opens and starts nothing. Without a page: the map of every page, where it is and which command does the same.",
      inputSchema: { type: "object", properties: { page: { type: "string" }, id: { type: "string" }, tab: { type: "string" }, show: { type: "string" }, project: { type: "string" } } },
      handler: (args) => guarded("open_link", async () => {
        const [{ linkFor, linkMap }, { runningDashboard }, { loadConfig }, { DEFAULT_DASHBOARD_PORT }] = await Promise.all([
          import("../control/open.links.ts"), import("../control/control.call.ts"), import("../config/config.store.ts"), import("../server/dashboard.api.ts"),
        ]);
        if (typeof args.page !== "string") return capped(await linkMap());
        const text = (k: string) => (typeof args[k] === "string" ? (args[k] as string) : undefined);
        const hash = await withDb((db) => linkFor(db, { page: text("page"), id: text("id"), tab: text("tab"), project: text("project"), param: text("show") }));
        const entry = runningDashboard();
        return capped({ url: `http://127.0.0.1:${entry?.port ?? (await loadConfig()).dashboardPort ?? DEFAULT_DASHBOARD_PORT}/${hash}`, running: entry !== null, ...(entry ? {} : { start: "claude-manager dashboard" }) });
      }),
    },
  ];
}
