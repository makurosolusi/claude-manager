import { audit, defaultAgentDeps, HTTP, identify, policyRefusal, type AgentDeps, type Who } from "./workspace.shells.agent.policy.ts";
import { interruptBytes, NOTICE_TEXT_MAX, readOutput, runBytes, suggestBytes, type Bytes } from "./workspace.shells.agent.ts";
import { fail } from "./workspace.http.ts";
import type { ShellInfo, ShellRegistry } from "./workspace.shells.ts";

export type { AgentDeps } from "./workspace.shells.agent.policy.ts";

// The MCP terminal tools' side of /api/workspace/shells (`?as=<manager id>` marks such a call; the page never sends it). A manager runs
// commands only in terminals it opened (the owner sees them as tabs with its name); in the owner's own terminals it may read, prefill a
// suggestion the owner sends, and press ctrl-c. Nothing else is typed there. Every call is audited.

const notFound = (id: string) => fail(HTTP.notFound, `terminal ${id || "(none)"}: not found in this project`);
const label = (i: ShellInfo) => `${i.title} (${i.id})`;
const ownedBy = (i: ShellInfo, who: Who) => i.owner?.managerId === who.id;
const text = (v: unknown) => (typeof v === "string" ? v : undefined);

/** The agent half of the shells route, over `registry`. */
export function makeAgentRoutes(registry: ShellRegistry, deps: AgentDeps = defaultAgentDeps) {
  /** A read by a manager: one terminal's output (`id`), else (null) the list the page shows, whose items say who opened each terminal. */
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
    return out.ok ? Response.json(out.body, { headers: { "Cache-Control": "no-store" } }) : fail(HTTP.badRequest, out.error);
  }

  /** Writes `bytes` to `info` and tells its viewers; a refusal or a terminal that is not running is audited and answered. */
  function deliver(who: Who, root: string, call: string, info: ShellInfo, bytes: Bytes, verb: "ran" | "suggests" | "interrupted"): Response {
    const reject = (decision: "deny" | "error", status: number, error: string, shown?: string) => {
      audit(who, root, call, decision, label(info), shown);
      return fail(status, error);
    };
    if (!bytes.ok) return reject("deny", HTTP.badRequest, bytes.error);
    if (info.state !== "running" || !registry.write(info.id, bytes.data)) return reject("error", HTTP.conflict, `terminal ${info.title}: not running`, bytes.shown);
    audit(who, root, call, "allow", label(info), bytes.shown);
    registry.announce(info.id, { kind: "agent-input", by: who.name, text: bytes.shown.slice(0, NOTICE_TEXT_MAX), verb });
    return Response.json({ sent: true, id: info.id, name: info.title });
  }

  /** `terminal_run`: the complete command is judged as one Bash command, then run as a single `bash -c` in a terminal this manager opened (opened on demand when none is named). */
  function run(who: Who, root: string, body: Record<string, unknown>, snap: ReturnType<AgentDeps["snapshot"]>): Response {
    const command = text(body.run);
    const asked = text(body.id);
    let info = asked === undefined ? registry.list(root).find((i) => ownedBy(i, who) && i.state === "running") : registry.find(root, asked);
    if (asked !== undefined && !info) return notFound(asked);
    if (info && !ownedBy(info, who)) {
      audit(who, root, "terminal_run", "deny", label(info), command);
      return fail(HTTP.forbidden, `${info.title} is the owner's terminal: you can read it, suggest a command or press ctrl-c there; to run commands, use a terminal you opened (terminal_open, or leave terminal out)`);
    }
    const bytes = runBytes(command);
    const why = bytes.ok ? policyRefusal(command!, root, who.id, snap) : null;
    if (!bytes.ok || why) {
      audit(who, root, "terminal_run", "deny", info ? label(info) : "(new)", command?.replace(/[^\x20-\x7e\n]/g, "?"));
      return fail(why ? HTTP.forbidden : HTTP.badRequest, why ? `refused by your rules: ${why} Nothing was run.` : (bytes as { error: string }).error);
    }
    info ??= registry.start(root, { owner: { managerId: who.id, name: who.name } });
    return deliver(who, root, "terminal_run", info, bytes, "ran");
  }

  /** A write by a manager: run, suggest, ctrl-c, rename (PATCH) or open a terminal. */
  async function write(root: string, url: URL, method: string, body: Record<string, unknown>): Promise<Response> {
    const as = await identify(deps, root, url.searchParams.get("as") ?? "");
    if (!as.ok) return as.res;
    const who = as.who;
    if (method === "PATCH") {
      const asked = url.searchParams.get("id") ?? "";
      const info = registry.find(root, asked);
      if (!info) return notFound(asked);
      if (!ownedBy(info, who)) return fail(HTTP.forbidden, `${info.title} is the owner's terminal: only the owner renames it`);
      const renamed = registry.rename(info.id, text(body.title) ?? "");
      const res = !renamed ? notFound(info.id) : renamed.ok ? Response.json(renamed.info) : fail(HTTP.conflict, renamed.error);
      audit(who, root, "terminal_rename", res.ok ? "allow" : "error", label(info), text(body.title));
      return res;
    }
    if (body.run !== undefined) return run(who, root, body, deps.snapshot());
    if (body.suggest !== undefined || body.key !== undefined) {
      const asked = text(body.id) ?? "";
      const info = registry.find(root, asked);
      if (!info) return notFound(asked);
      if (body.key !== undefined) return body.key === "ctrl-c" ? deliver(who, root, "terminal_interrupt", info, { ok: true, data: interruptBytes(), shown: "ctrl-c" }, "interrupted") : fail(HTTP.badRequest, "key must be ctrl-c");
      return deliver(who, root, "terminal_suggest", info, suggestBytes(body.suggest), "suggests");
    }
    if (body.id !== undefined) return fail(HTTP.badRequest, "nothing to do: send run, suggest or key with an id; free text is not typed into a terminal");
    const info = registry.start(root, { title: text(body.title), owner: { managerId: who.id, name: who.name } });
    audit(who, root, "terminal_open", "allow", label(info));
    return Response.json(info, { status: 201 });
  }

  return { read, write };
}
