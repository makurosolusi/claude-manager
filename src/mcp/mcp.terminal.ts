import type { Api } from "../control/control.types.ts";
import { toolError, toolOk, type McpTool, type ToolResult } from "./mcp.server.ts";

// terminal_* tools: a manager works in the terminals of its project (the Terminal tab). It runs commands in terminals it opened itself
// (read-only output logs the owner watches, as tabs with its name; each command is its own process); in the owner's own terminals it may
// only read, offer a suggestion the owner runs from a chip, or press ctrl-c. They call the running dashboard's loopback shells route (the registry lives in that process), naming
// the manager with `as=<id>`; the route verifies it, keeps it to its project, judges every command as the Bash command it is, and audits.

export interface TerminalToolDeps { managerId: string; project?: string }
/** Test seam: the dashboard API. */
export interface TerminalSeams { api?: () => Promise<Api> | Api }

const SHELLS = "/api/workspace/shells";
const msg = (err: unknown) => (err instanceof Error ? err.message : String(err));
const str = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim() : undefined);
const TERMINAL = { type: "string", description: "terminal id (sh-xxxxxxxx) or name (e.g. jeruk), from terminal_list" };
const iso = (ms: unknown) => (typeof ms === "number" ? new Date(ms).toISOString() : null);

export function terminalTools(d: TerminalToolDeps, seams: TerminalSeams = {}): McpTool[] {
  const q = (extra = "") => `${SHELLS}?root=${encodeURIComponent(d.project ?? process.cwd())}&as=${encodeURIComponent(d.managerId)}${extra}`;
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
  /** A tool that posts `{ id, ...fields }` to a named terminal and answers with the dashboard's body. */
  const onTerminal = (name: string, description: string, props: Record<string, unknown>, fields: (a: Record<string, unknown>) => Record<string, unknown> | ToolResult, required: string[]): McpTool => ({
    name,
    description,
    inputSchema: { type: "object", properties: { terminal: TERMINAL, ...props }, required: ["terminal", ...required] },
    async handler(a) {
      const t = need(a, "terminal");
      if (typeof t !== "string") return t;
      const f = fields(a);
      if ("content" in f) return f as ToolResult;
      const r = await call(name, "POST", q(), { id: t, ...f });
      return r.ok ? toolOk(JSON.stringify(r.body)) : r.res;
    },
  });
  const COMMAND = { type: "string", description: "one complete shell command; may span lines" };

  return [
    {
      name: "terminal_list",
      description: "List the terminals the owner has open in your project's Terminal tab: id, name, folder, whether it is alive, when it last printed, who opened it (owner null = the owner's own) and whether it is yours to run commands in.",
      inputSchema: { type: "object", properties: {} },
      async handler() {
        const r = await call("terminal_list", "GET", q());
        if (!r.ok) return r.res;
        const items = (r.body.items ?? []) as Array<{ id: string; title: string; root: string; state: string; lastOutputAt: number | null; owner?: { managerId: string; name: string } }>;
        return toolOk(JSON.stringify(items.map((i) => ({ id: i.id, name: i.title, cwd: i.root, alive: i.state === "running", lastOutputAt: iso(i.lastOutputAt), owner: i.owner?.name ?? null, yours: i.owner?.managerId === d.managerId }))));
      },
    },
    {
      name: "terminal_read",
      description: "Read the last lines of any terminal of your project as plain text (colours and control codes removed, secrets masked). lastOutputAt tells whether it is still printing. The read is in the audit log.",
      inputSchema: { type: "object", properties: { terminal: TERMINAL, lines: { type: "integer", minimum: 1, maximum: 400, description: "default 80" } }, required: ["terminal"] },
      async handler(a) {
        const t = need(a, "terminal");
        if (typeof t !== "string") return t;
        const n = a.lines === undefined ? "" : `&lines=${encodeURIComponent(String(a.lines))}`;
        const r = await call("terminal_read", "GET", q(`&id=${encodeURIComponent(t)}${n}`));
        return r.ok ? toolOk(JSON.stringify(r.body)) : r.res;
      },
    },
    {
      name: "terminal_open",
      description: "Open a new terminal of your own in the project's Terminal tab: the owner sees it as a tab with your name and can watch and type in it. Its name is a fruit name unless you give one. Run commands in it with terminal_run.",
      inputSchema: { type: "object", properties: { name: { type: "string", maxLength: 40 } } },
      async handler(a) {
        const r = await call("terminal_open", "POST", q(), str(a.name) ? { title: str(a.name) } : {});
        return r.ok ? toolOk(JSON.stringify({ id: r.body.id, name: r.body.title, cwd: r.body.root })) : r.res;
      },
    },
    {
      name: "terminal_run",
      description:
        "Run one command in a terminal you opened (default: your own, opened if you have none). The whole command is judged as the one Bash command it is, with your own rules " +
        "(no push, deploy, secrets or deleting without the owner's order); a refusal names the rule and runs nothing. It runs as its own `bash --norc --noprofile -c` process in the project folder: " +
        "no stdin, nothing carried over from earlier runs, background children end with it, timeoutSec 120 by default (max 600). The owner watches the output live in your terminal's tab. " +
        "Returns {exitCode, output tail}; a command that takes over 8 s answers running:true and goes on: read it with terminal_read, stop it with terminal_interrupt.",
      inputSchema: { type: "object", properties: { terminal: TERMINAL, command: COMMAND, timeoutSec: { type: "integer", minimum: 1, maximum: 600 } }, required: ["command"] },
      async handler(a) {
        const command = need(a, "command");
        if (typeof command !== "string") return command;
        const r = await call("terminal_run", "POST", q(), { run: a.command, ...(str(a.terminal) ? { id: str(a.terminal) } : {}), ...(a.timeoutSec !== undefined ? { timeoutSec: a.timeoutSec } : {}) });
        return r.ok ? toolOk(JSON.stringify(r.body)) : r.res;
      },
    },
    onTerminal(
      "terminal_suggest",
      "Offer a command to the owner for one of their terminals: it shows as a chip above that terminal (\"you suggest: ...\" with Run, Copy and dismiss) for 30 minutes; nothing is typed, the owner chooses. One line of printable ASCII only (no tabs, control or non-ASCII characters).",
      { command: COMMAND }, (a) => (str(a.command) ? { suggest: a.command } : toolError("command is required.")), ["command"],
    ),
    onTerminal("terminal_interrupt", "Stop what runs in a terminal of your project: ends the command in your own terminal, or presses ctrl-c in one of the owner's. It is the only key you may press.", {}, () => ({ key: "ctrl-c" }), []),
    {
      name: "terminal_rename",
      description: "Rename a terminal you opened (1 to 40 characters, not used by another terminal of the project). The owner's own terminals are renamed only by the owner.",
      inputSchema: { type: "object", properties: { terminal: TERMINAL, name: { type: "string", minLength: 1, maxLength: 40 } }, required: ["terminal", "name"] },
      async handler(a) {
        const [t, name] = [need(a, "terminal"), need(a, "name")];
        if (typeof t !== "string") return t;
        if (typeof name !== "string") return name;
        const r = await call("terminal_rename", "PATCH", q(`&id=${encodeURIComponent(t)}`), { title: name });
        return r.ok ? toolOk(JSON.stringify({ id: r.body.id, name: r.body.title })) : r.res;
      },
    },
  ];
}
