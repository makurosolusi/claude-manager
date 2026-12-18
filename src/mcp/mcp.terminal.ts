import { auditChange, type Caller } from "../control/control.caller.ts";
import type { Api } from "../control/control.types.ts";
import type { HookInput, PolicySnapshot } from "../policy/policy.types.ts";
import { toolError, toolOk, type McpTool, type ToolResult } from "./mcp.server.ts";

// terminal_* tools: a manager works in the owner's dashboard terminals (the Terminal tab of its project): list, read, type, open, rename.
// They call the running dashboard's loopback shells route (the registry lives in that process), like `claude-manager app` does for live
// state. No approval step: a typed text is first judged as the Bash command it would be, by the PreToolUse evaluator, and refused
// with its reason when that says deny or ask (an ask needs the owner, who is not asked here). Every send, open and rename is audited.

export interface TerminalToolDeps { managerId: string; project?: string }
/** Test seams: the dashboard API, and the policy snapshot (null = protection off). */
export interface TerminalSeams { api?: () => Promise<Api> | Api; snapshot?: () => Promise<PolicySnapshot | null> | PolicySnapshot | null }

const SHELLS = "/api/workspace/shells";
const ID8 = 8;
const msg = (err: unknown) => (err instanceof Error ? err.message : String(err));
const str = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim() : undefined);
const CONTROL_KEYS = ["ctrl-c", "enter", "esc", "tab", "up", "down"];
const TERMINAL = { type: "string", description: "terminal id (sh-xxxxxxxx) or name (e.g. jeruk), from terminal_list" };
const PROJECT = { type: "string", description: "project folder; default: your own project" };

/** Why the policy refuses `text` typed as a shell command by this manager, or null. Each line counts as one command. */
async function refusal(d: TerminalToolDeps, project: string, text: string, snapshot: TerminalSeams["snapshot"]): Promise<string | null> {
  const snap = await (snapshot ?? (async () => (await import("../commands/hook.snapshot.blocks.ts")).loadSnapshot()))();
  const [{ outOfBandResult }, { decideInProcess }] = await Promise.all([import("../policy/browser.outofband.ts"), import("../policy/policy.eval.process.ts")]);
  for (const command of text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean)) {
    const input: HookInput = { tool_name: "Bash", tool_input: { command }, cwd: project, session_id: d.managerId };
    const flagged = outOfBandResult(input);
    const r = flagged && !flagged.notice ? flagged : snap ? decideInProcess(input, snap) : null;
    if (r && (r.decision === "deny" || r.decision === "ask")) {
      return r.decision === "deny" ? r.reason : `${r.reason}. This needs the owner's yes, which a terminal tool does not ask for: leave it to the owner, or ask in your report.`;
    }
  }
  return null;
}

export function terminalTools(d: TerminalToolDeps, seams: TerminalSeams = {}): McpTool[] {
  const caller: Caller = { agent: true, id: d.managerId, by: `manager:${d.managerId}`.slice(0, 64) };
  const by = `manager ${d.managerId.slice(0, ID8)}`;
  const projectOf = (a: Record<string, unknown>) => str(a.project) ?? d.project ?? process.cwd();
  const q = (project: string, extra = "") => `${SHELLS}?root=${encodeURIComponent(project)}${extra}`;
  const apiOf = async (): Promise<Api> => (seams.api ? seams.api() : (await import("../control/control.call.ts")).liveApi());

  /** One dashboard call; the body of a 2xx, else an error that names the tool and the dashboard's own reason. */
  async function call(tool: string, method: string, path: string, body?: unknown): Promise<{ ok: true; body: Record<string, any> } | { ok: false; res: ToolResult }> {
    let r;
    try {
      r = await (await apiOf())(method, path, body);
    } catch (err) {
      return { ok: false, res: toolError(`${tool} failed: ${msg(err)}`) };
    }
    if (r.status >= 200 && r.status < 300) return { ok: true, body: (r.body ?? {}) as Record<string, any> };
    const why = (r.body as { error?: unknown } | null)?.error;
    return { ok: false, res: toolError(`${tool} failed: ${typeof why === "string" ? why : `the dashboard answered ${r.status}`}`) };
  }
  /** A changing call, with its audit line (who: this manager; what: the tool name) whether it went through or not. */
  async function audited(tool: string, run: () => Promise<ToolResult>): Promise<ToolResult> {
    let res: ToolResult | undefined;
    try {
      res = await run();
      return res;
    } finally {
      const failure = auditChange(caller, tool, !!res && !res.isError);
      if (failure) process.stderr.write(`claude-manager: ${failure}\n`);
    }
  }
  const need = (a: Record<string, unknown>, key: string): string | ToolResult => str(a[key]) ?? toolError(`${key} is required.`);
  const json = (r: Record<string, any>) => JSON.stringify(r);

  return [
    {
      name: "terminal_list",
      description: "List the terminals the owner has open in a project's Terminal tab: id, name, folder, whether it is alive and when it last printed. You can read and type in them; the owner sees what you type.",
      inputSchema: { type: "object", properties: { project: PROJECT } },
      async handler(a) {
        const r = await call("terminal_list", "GET", q(projectOf(a)));
        if (!r.ok) return r.res;
        const items = (r.body.items ?? []) as Array<{ id: string; title: string; root: string; state: string; lastOutputAt: string | null }>;
        return toolOk(JSON.stringify(items.map((i) => ({ id: i.id, name: i.title, cwd: i.root, alive: i.state === "running", lastOutputAt: i.lastOutputAt }))));
      },
    },
    {
      name: "terminal_read",
      description: "Read the last lines of a terminal as plain text (colours and control codes removed). lastOutputAt tells whether it is still printing; a command that is still running prints no new prompt line.",
      inputSchema: { type: "object", properties: { terminal: TERMINAL, lines: { type: "integer", minimum: 1, maximum: 400, description: "default 80" } }, required: ["terminal"] },
      async handler(a) {
        const t = need(a, "terminal");
        if (typeof t !== "string") return t;
        const n = a.lines === undefined ? "" : `&lines=${encodeURIComponent(String(a.lines))}`;
        const r = await call("terminal_read", "GET", q(projectOf(a), `&id=${encodeURIComponent(t)}${n}`));
        return r.ok ? toolOk(json(r.body)) : r.res;
      },
    },
    {
      name: "terminal_send",
      description:
        "Type into a terminal the owner can see: text (Enter is pressed unless enter=false) or one key (ctrl-c, enter, esc, tab, up, down). " +
        "The text is first judged as the Bash command it would be, with your own rules (no push, deploy, secrets or deleting without the owner's order); a refusal names the rule. The owner sees a short note of what you typed.",
      inputSchema: { type: "object", properties: { terminal: TERMINAL, text: { type: "string" }, key: { enum: CONTROL_KEYS }, enter: { type: "boolean", description: "default true" }, project: PROJECT }, required: ["terminal"] },
      handler: (a) => audited("terminal_send", async () => {
        const t = need(a, "terminal");
        if (typeof t !== "string") return t;
        if ((a.text === undefined) === (a.key === undefined)) return toolError("send either text or key.");
        const project = projectOf(a);
        if (typeof a.text === "string") {
          let why: string | null;
          try {
            why = await refusal(d, project, a.text, seams.snapshot);
          } catch (err) {
            return toolError(`terminal_send: could not check the policy (${msg(err)}). Nothing was typed.`);
          }
          if (why) return toolError(`terminal_send refused: ${why} Nothing was typed.`);
        }
        const r = await call("terminal_send", "POST", q(project), { id: t, ...(a.text !== undefined ? { text: a.text } : { key: a.key }), ...(a.enter !== undefined ? { enter: a.enter } : {}), by });
        return r.ok ? toolOk(json(r.body)) : r.res;
      }),
    },
    {
      name: "terminal_open",
      description: "Open a new terminal in a project's Terminal tab (a login shell, or running command); its name is a fruit name unless you give one. Returns its id and name.",
      inputSchema: { type: "object", properties: { project: PROJECT, name: { type: "string", maxLength: 40 }, command: { type: "string", description: "run this instead of a plain shell; the terminal ends with it" } } },
      handler: (a) => audited("terminal_open", async () => {
        const command = str(a.command);
        if (command) {
          const why = await refusal(d, projectOf(a), command, seams.snapshot).catch((err: unknown) => `could not check the policy (${msg(err)}).`);
          if (why) return toolError(`terminal_open refused: ${why} No terminal was opened.`);
        }
        const r = await call("terminal_open", "POST", q(projectOf(a)), { ...(str(a.name) ? { title: str(a.name) } : {}), ...(command ? { command } : {}) });
        return r.ok ? toolOk(JSON.stringify({ id: r.body.id, name: r.body.title, cwd: r.body.root })) : r.res;
      }),
    },
    {
      name: "terminal_rename",
      description: "Rename a terminal (1 to 40 characters, not used by another terminal of the project).",
      inputSchema: { type: "object", properties: { terminal: TERMINAL, name: { type: "string", minLength: 1, maxLength: 40 }, project: PROJECT }, required: ["terminal", "name"] },
      handler: (a) => audited("terminal_rename", async () => {
        const [t, name] = [need(a, "terminal"), need(a, "name")];
        if (typeof t !== "string") return t;
        if (typeof name !== "string") return name;
        const r = await call("terminal_rename", "PATCH", q(projectOf(a), `&id=${encodeURIComponent(t)}`), { title: name });
        return r.ok ? toolOk(JSON.stringify({ id: r.body.id, name: r.body.title })) : r.res;
      }),
    },
  ];
}
