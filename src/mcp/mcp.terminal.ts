import type { Api } from "../control/control.types.ts";
import { toolError, toolOk, type McpTool, type ToolResult } from "./mcp.server.ts";

// terminal_* tools: a manager works in the owner's dashboard terminals (the Terminal tab of its project): list, read, type, open, rename.
// They call the running dashboard's loopback shells route (the registry lives in that process), like `claude-manager app` does for live
// state, naming the manager with `as=<id>`. The route does the rest for every caller: it checks the manager with the host, keeps it to its
// own project, judges what it types as the Bash command it would be (a refusal names the rule; no approval step) and audits the call.

export interface TerminalToolDeps { managerId: string; project?: string }
/** Test seam: the dashboard API. */
export interface TerminalSeams { api?: () => Promise<Api> | Api }

const SHELLS = "/api/workspace/shells";
const CONTROL_KEYS = ["ctrl-c", "enter", "esc", "tab"];
const msg = (err: unknown) => (err instanceof Error ? err.message : String(err));
const str = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim() : undefined);
const TERMINAL = { type: "string", description: "terminal id (sh-xxxxxxxx) or name (e.g. jeruk), from terminal_list" };
const PROJECT = { type: "string", description: "your own project's folder (the default); other projects' terminals are refused" };
const iso = (ms: unknown) => (typeof ms === "number" ? new Date(ms).toISOString() : null);

export function terminalTools(d: TerminalToolDeps, seams: TerminalSeams = {}): McpTool[] {
  const projectOf = (a: Record<string, unknown>) => str(a.project) ?? d.project ?? process.cwd();
  const q = (a: Record<string, unknown>, extra = "") => `${SHELLS}?root=${encodeURIComponent(projectOf(a))}&as=${encodeURIComponent(d.managerId)}${extra}`;
  const apiOf = async (): Promise<Api> => (seams.api ? seams.api() : (await import("../control/control.call.ts")).liveApi());

  /** One dashboard call; the body of a 2xx, else an error naming the tool and the dashboard's own reason (a policy refusal included). */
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
  const need = (a: Record<string, unknown>, key: string): string | ToolResult => str(a[key]) ?? toolError(`${key} is required.`);

  return [
    {
      name: "terminal_list",
      description: "List the terminals the owner has open in your project's Terminal tab: id, name, folder, whether it is alive and when it last printed. You can read and type in them; the owner sees what you type.",
      inputSchema: { type: "object", properties: { project: PROJECT } },
      async handler(a) {
        const r = await call("terminal_list", "GET", q(a));
        if (!r.ok) return r.res;
        const items = (r.body.items ?? []) as Array<{ id: string; title: string; root: string; state: string; lastOutputAt: number | null }>;
        return toolOk(JSON.stringify(items.map((i) => ({ id: i.id, name: i.title, cwd: i.root, alive: i.state === "running", lastOutputAt: iso(i.lastOutputAt) }))));
      },
    },
    {
      name: "terminal_read",
      description: "Read the last lines of a terminal as plain text (colours and control codes removed). lastOutputAt tells whether it is still printing; a command that is still running prints no new prompt line.",
      inputSchema: { type: "object", properties: { terminal: TERMINAL, lines: { type: "integer", minimum: 1, maximum: 400, description: "default 80" }, project: PROJECT }, required: ["terminal"] },
      async handler(a) {
        const t = need(a, "terminal");
        if (typeof t !== "string") return t;
        const n = a.lines === undefined ? "" : `&lines=${encodeURIComponent(String(a.lines))}`;
        const r = await call("terminal_read", "GET", q(a, `&id=${encodeURIComponent(t)}${n}`));
        return r.ok ? toolOk(JSON.stringify(r.body)) : r.res;
      },
    },
    {
      name: "terminal_send",
      description:
        "Type into a terminal the owner can see: text (Enter is pressed unless enter=false) or one key (ctrl-c, enter, esc, tab). Text may hold line breaks but no other control character. " +
        "Each whole line, earlier enter=false pieces included, is judged as the Bash command it would be, with your own rules (no push, deploy, secrets or deleting without the owner's order); a refusal names the rule and types nothing. " +
        "The owner sees a short note of what you typed, and the call is in the audit log.",
      inputSchema: { type: "object", properties: { terminal: TERMINAL, text: { type: "string" }, key: { enum: CONTROL_KEYS }, enter: { type: "boolean", description: "default true" }, project: PROJECT }, required: ["terminal"] },
      async handler(a) {
        const t = need(a, "terminal");
        if (typeof t !== "string") return t;
        if ((a.text === undefined) === (a.key === undefined)) return toolError("send either text or key.");
        const r = await call("terminal_send", "POST", q(a), { id: t, ...(a.text !== undefined ? { text: a.text } : { key: a.key }), ...(a.enter !== undefined ? { enter: a.enter } : {}) });
        return r.ok ? toolOk(JSON.stringify(r.body)) : r.res;
      },
    },
    {
      name: "terminal_open",
      description: "Open a new terminal in your project's Terminal tab (a login shell, or running command, judged like terminal_send); its name is a fruit name unless you give one. Returns its id and name.",
      inputSchema: { type: "object", properties: { project: PROJECT, name: { type: "string", maxLength: 40 }, command: { type: "string", description: "run this instead of a plain shell; the terminal ends with it" } } },
      async handler(a) {
        const r = await call("terminal_open", "POST", q(a), { ...(str(a.name) ? { title: str(a.name) } : {}), ...(str(a.command) ? { command: str(a.command) } : {}) });
        return r.ok ? toolOk(JSON.stringify({ id: r.body.id, name: r.body.title, cwd: r.body.root })) : r.res;
      },
    },
    {
      name: "terminal_rename",
      description: "Rename a terminal (1 to 40 characters, not used by another terminal of the project).",
      inputSchema: { type: "object", properties: { terminal: TERMINAL, name: { type: "string", minLength: 1, maxLength: 40 }, project: PROJECT }, required: ["terminal", "name"] },
      async handler(a) {
        const [t, name] = [need(a, "terminal"), need(a, "name")];
        if (typeof t !== "string") return t;
        if (typeof name !== "string") return name;
        const r = await call("terminal_rename", "PATCH", q(a, `&id=${encodeURIComponent(t)}`), { title: name });
        return r.ok ? toolOk(JSON.stringify({ id: r.body.id, name: r.body.title })) : r.res;
      },
    },
  ];
}
