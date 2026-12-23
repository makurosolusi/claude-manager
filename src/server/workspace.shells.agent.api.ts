import { maskText } from "../claude/secret.mask.ts";
import { audit, defaultAgentDeps, HTTP, identify, type AgentDeps, type Who } from "./workspace.shells.agent.policy.ts";
import { makeRunner } from "./workspace.shells.agent.run.ts";
import { checkSuggestion, interruptBytes, NOTICE_TEXT_MAX, readOutput } from "./workspace.shells.agent.ts";
import { fail } from "./workspace.http.ts";
import type { ShellInfo, ShellRegistry } from "./workspace.shells.ts";

export type { AgentDeps } from "./workspace.shells.agent.policy.ts";

// The MCP terminal tools' side of /api/workspace/shells (`?as=<manager id>` marks such a call; the page never sends it). A manager runs
// commands only in its own terminals, which are output logs with no PTY (workspace.shells.agent.run.ts); in the owner's terminals it may
// read, offer a suggestion the owner can run from a chip, and press ctrl-c. It types nothing into a PTY but that ctrl-c. Calls are audited.

const notFound = (id: string) => fail(HTTP.notFound, `terminal ${id || "(none)"}: not found in this project`);
const label = (i: ShellInfo) => `${i.title} (${i.id})`;
const ownedBy = (i: ShellInfo, who: Who) => i.owner?.managerId === who.id && i.kind === "log";
const text = (v: unknown) => (typeof v === "string" ? v : undefined);
const NOT_YOURS = (i: ShellInfo) => `${i.title} is not a terminal you opened: there you can read, suggest a command or press ctrl-c; to run commands use terminal_run in your own terminal (leave terminal out)`;

/** The agent half of the shells route, over `registry`. */
export function makeAgentRoutes(registry: ShellRegistry, deps: AgentDeps = defaultAgentDeps) {
  const runner = makeRunner(registry, deps.waitMs);

  /** A read by a manager: one terminal's output (`id`, secrets masked, audited), else (null) the list the page shows, whose items say who opened each terminal. */
  async function read(root: string, url: URL): Promise<Response | null> {
    const as = url.searchParams.get("as");
    if (as === null) return url.searchParams.has("id") ? fail(HTTP.forbidden, "id: reading a terminal's output is for a manager (as=<manager id>)") : null;
    const who = await identify(deps, root, as);
    if (!who.ok) return who.res;
    const asked = url.searchParams.get("id");
    if (asked === null) return null;
    const info = registry.find(root, asked);
    if (!info) return notFound(asked);
    const out = readOutput(registry, info, url.searchParams.get("lines"));
    if (!out.ok) return fail(HTTP.badRequest, out.error);
    audit(who.who, root, "terminal_read", "allow", label(info), `lines=${out.body.lines}`);
    return Response.json({ ...out.body, text: maskText(String(out.body.text), { prose: true }).text }, { headers: { "Cache-Control": "no-store" } });
  }

  function interrupt(who: Who, root: string, info: ShellInfo): Response {
    if (info.kind === "log" && !ownedBy(info, who)) {
      audit(who, root, "terminal_interrupt", "deny", label(info), "ctrl-c");
      return fail(HTTP.forbidden, `${info.title} is another agent's terminal: you can only stop commands in terminals you opened`);
    }
    const stopped = info.kind === "log" ? runner.stop(info.id) : info.state === "running" && registry.write(info.id, interruptBytes());
    audit(who, root, "terminal_interrupt", stopped ? "allow" : "error", label(info), "ctrl-c");
    if (!stopped) return fail(HTTP.conflict, info.kind === "log" ? `nothing is running in ${info.title}` : `terminal ${info.title}: not running`);
    registry.announce(info.id, { kind: "agent-input", by: who.name, text: "ctrl-c", verb: "interrupted" });
    return Response.json({ sent: true, id: info.id, name: info.title });
  }

  function suggest(who: Who, root: string, info: ShellInfo, command: unknown): Response {
    const checked = checkSuggestion(command);
    if (!checked.ok || info.kind === "log") {
      audit(who, root, "terminal_suggest", "deny", label(info), text(command)?.replace(/[^\x20-\x7e]/g, "?"));
      return fail(HTTP.badRequest, checked.ok ? `${info.title} is an agent's output log: suggest in a terminal with a prompt` : checked.error);
    }
    registry.suggest(info.id, who.name, checked.command);
    audit(who, root, "terminal_suggest", "allow", label(info), checked.command);
    registry.announce(info.id, { kind: "agent-input", by: who.name, text: checked.command.slice(0, NOTICE_TEXT_MAX), verb: "suggests" });
    return Response.json({ suggested: true, id: info.id, name: info.title });
  }

  /** A write by a manager: run, suggest, ctrl-c, rename (PATCH) or open a terminal of its own. */
  async function write(root: string, url: URL, method: string, body: Record<string, unknown>): Promise<Response> {
    const as = await identify(deps, root, url.searchParams.get("as") ?? "");
    if (!as.ok) return as.res;
    const who = as.who;
    const open = (title?: string): ShellInfo | Response => {
      const made = registry.startLog(root, { managerId: who.id, name: who.name }, title);
      if (!made.ok) return fail(HTTP.conflict, made.error);
      audit(who, root, "terminal_open", "allow", label(made.info));
      return made.info;
    };
    if (method === "PATCH") {
      const asked = url.searchParams.get("id") ?? "";
      const info = registry.find(root, asked);
      if (!info) return notFound(asked);
      if (!ownedBy(info, who)) return fail(HTTP.forbidden, `${info.title} is not a terminal you opened: only the owner renames it`);
      const renamed = registry.rename(info.id, text(body.title) ?? "");
      const res = !renamed ? notFound(info.id) : renamed.ok ? Response.json(renamed.info) : fail(HTTP.conflict, renamed.error);
      audit(who, root, "terminal_rename", res.ok ? "allow" : "error", label(info), text(body.title));
      return res;
    }
    if (body.run !== undefined) {
      const asked = text(body.id);
      const target = asked === undefined ? (registry.list(root).find((i) => ownedBy(i, who) && !runner.busy(i.id)) ?? null) : (registry.find(root, asked) ?? null);
      if (asked !== undefined && !target) return notFound(asked);
      if (target && !ownedBy(target, who)) {
        audit(who, root, "terminal_run", "deny", label(target), text(body.run)?.replace(/[^\x20-\x7e\n]/g, "?"));
        return fail(HTTP.forbidden, NOT_YOURS(target));
      }
      return runner.run(who, root, target, () => open(), body, deps.snapshot());
    }
    if (body.suggest !== undefined || body.key !== undefined) {
      const asked = text(body.id) ?? "";
      const info = registry.find(root, asked);
      if (!info) return notFound(asked);
      if (body.key !== undefined) return body.key === "ctrl-c" ? interrupt(who, root, info) : fail(HTTP.badRequest, "key must be ctrl-c");
      return suggest(who, root, info, body.suggest);
    }
    if (body.id !== undefined) return fail(HTTP.badRequest, "nothing to do: send run, suggest or key with an id; nothing is typed into a terminal");
    const made = open(text(body.title));
    return made instanceof Response ? made : Response.json(made, { status: 201 });
  }

  return { read, write, busy: runner.busy };
}
