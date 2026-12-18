import { maskText } from "../claude/secret.mask.ts";
import { appendAudit } from "../commands/hook.audit.ts";
import { loadSnapshot } from "../commands/hook.snapshot.blocks.ts";
import { safeRealpath } from "../host/fs.safe.ts";
import { HostCallError, hostCall } from "../host/host.client.ts";
import type { HostCall } from "../host/host.types.ts";
import { projectRootOf } from "../host/pins.ts";
import { auditDetail, readLogDetail } from "../policy/audit.detail.ts";
import { outOfBandResult } from "../policy/browser.outofband.ts";
import { decideInProcess } from "../policy/policy.eval.process.ts";
import type { HookInput, PolicySnapshot } from "../policy/policy.types.ts";
import { fail } from "./workspace.http.ts";
import { NOTICE_TEXT_MAX, planInput, readOutput } from "./workspace.shells.agent.ts";
import type { ShellInfo, ShellRegistry } from "./workspace.shells.ts";

// The MCP terminal tools' side of /api/workspace/shells (`?as=<manager id>` marks such a call; the page never sends it). Here, for every
// caller that reaches the route, the manager is verified with the host, kept to its own project, and what it types is judged as the Bash
// command it would be (the PreToolUse evaluator), then audited. No approval step: a deny or ask is refused with the rule's reason.

/** Who a manager is, as the host knows it. */
export interface AgentIdentity { cwd: string; callName?: string }
export interface AgentDeps {
  /** The manager's record, or null when the host does not know it; throws when the host can't be asked. */
  lookup: (managerId: string) => Promise<AgentIdentity | null>;
  /** The policy snapshot (null = protection off). */
  snapshot: () => PolicySnapshot | null;
}

const HTTP = { badRequest: 400, forbidden: 403, notFound: 404, conflict: 409, unavailable: 503 } as const;
const ID_RE = /^[A-Za-z0-9_-]{1,64}$/;
const AUDIT_TEXT_MAX = 80;
const ID_SHOWN = 8;

export const defaultAgentDeps: AgentDeps = {
  async lookup(managerId) {
    try {
      return (await hostCall<{ manager: AgentIdentity }>({ verb: "status", args: { managerId } } as HostCall)).manager;
    } catch (err) {
      if (err instanceof HostCallError && err.status === 404) return null;
      throw err;
    }
  },
  snapshot: loadSnapshot,
};

/** The folder with symlinks resolved (a project may be reached by either name); a folder that is gone stays as given, and can't match a live project anyway. */
const real = async (p: string): Promise<string> => {
  const r = await safeRealpath(p);
  return r.ok ? r.value : p;
};
const msg = (err: unknown) => (err instanceof Error ? err.message : String(err));
const notFound = (id: string) => fail(HTTP.notFound, `terminal ${id || "(none)"}: not found in this project`);

/** Why the policy refuses `commands` typed as Bash by this manager's main session, or null. Deny and ask both refuse: an ask needs the owner. */
export function policyRefusal(commands: readonly string[], root: string, managerId: string, snap: PolicySnapshot | null): string | null {
  for (const command of commands) {
    const input: HookInput = { tool_name: "Bash", tool_input: { command }, cwd: root, session_id: managerId };
    const flagged = outOfBandResult(input);
    const r = flagged && !flagged.notice ? flagged : snap ? decideInProcess({ ...input }, snap) : null;
    if (r?.decision === "deny") return r.reason;
    if (r?.decision === "ask") return `${r.reason}. This needs the owner's yes, which a terminal tool does not ask for: leave it to the owner, or say so in your report.`;
  }
  return null;
}

/** The agent half of the shells route, over `registry`. */
export function makeAgentRoutes(registry: ShellRegistry, deps: AgentDeps = defaultAgentDeps) {
  /** The line typed into each shell without Enter yet, so the policy judges whole lines and not the pieces. */
  const pending = new Map<string, string>();

  async function identify(root: string, as: string): Promise<{ ok: true; id: string; name: string } | { ok: false; res: Response }> {
    if (!ID_RE.test(as)) return { ok: false, res: fail(HTTP.badRequest, "as: not a manager id") };
    let who: AgentIdentity | null;
    try {
      who = await deps.lookup(as);
    } catch (err) {
      return { ok: false, res: fail(HTTP.unavailable, `could not check manager ${as.slice(0, ID_SHOWN)} with the host (${msg(err)}); nothing was done`) };
    }
    if (!who) return { ok: false, res: fail(HTTP.notFound, `manager ${as.slice(0, ID_SHOWN)} is not known to the host`) };
    const name = who.callName?.trim() || `manager ${as.slice(0, ID_SHOWN)}`;
    if ((await real(projectRootOf(who.cwd))) !== (await real(projectRootOf(root)))) return { ok: false, res: fail(HTTP.forbidden, `${name} works in another project; its terminals are not yours to use`) };
    return { ok: true, id: as, name };
  }

  /** One audit line: the manager, the call, the terminal and the first 80 characters typed (secrets masked, at the owner's log level). */
  function audit(who: { id: string; name: string }, root: string, call: string, decision: "allow" | "deny" | "error", target: string, text?: string): void {
    // Shaped as a Bash call so `auditDetail` keeps the command at the owner's log level ("off" keeps no detail at all).
    const input: HookInput = { tool_name: "Bash", tool_input: { command: maskText((text ?? "").slice(0, AUDIT_TEXT_MAX)).text }, cwd: root, session_id: who.id };
    const detail = auditDetail(input, "manager", readLogDetail(), { CLAUDE_PROJECT_DIR: root });
    const failure = appendAudit({
      ts: new Date().toISOString(), session_id: who.id, agent_id: null, role: "manager", tool: "claude-manager", cap: null, decision, rule: `manager-change:${call}`, mode: null,
      ...(detail ? { detail: { ...detail, tool: call, manager: who.id, target } } : {}),
    });
    if (failure) process.stderr.write(`claude-manager: ${failure}\n`);
  }

  /** A read by a manager: one terminal's output (`id`), else the list the page shows. */
  async function read(root: string, url: URL): Promise<Response | null> {
    const as = url.searchParams.get("as");
    if (as === null) return url.searchParams.has("id") ? fail(HTTP.forbidden, "id: reading a terminal's output is for a manager (as=<manager id>)") : null;
    const who = await identify(root, as);
    if (!who.ok) return who.res;
    const asked = url.searchParams.get("id");
    if (asked === null) return null;
    const info = registry.find(root, asked);
    if (!info) return notFound(asked);
    const out = readOutput(registry, info, url.searchParams.get("lines"));
    return out.ok ? Response.json(out.body, { headers: { "Cache-Control": "no-store" } }) : fail(HTTP.badRequest, out.error);
  }

  /** Typed input into `info`: refused (and recorded as refused) when a control byte or the policy says no. */
  function send(who: { id: string; name: string }, root: string, info: ShellInfo, body: Record<string, unknown>, snap: PolicySnapshot | null): Response {
    const label = `${info.title} (${info.id})`;
    const refuse = (decision: "deny" | "error", status: number, error: string, text: string) => {
      audit(who, root, "terminal_send", decision, label, text);
      return fail(status, error);
    };
    const plan = planInput(body, pending.get(info.id) ?? "");
    if (!plan.ok) return refuse("deny", HTTP.badRequest, plan.error, typeof body.text === "string" ? body.text.replace(/[^\x20-\x7e\n]/g, "?") : String(body.key));
    const why = policyRefusal(plan.commands, root, who.id, snap);
    if (why) return refuse("deny", HTTP.forbidden, `refused by your rules: ${why} Nothing was typed.`, plan.shown);
    if (info.state !== "running" || !registry.write(info.id, plan.data)) return refuse("error", HTTP.conflict, `terminal ${info.title}: not running`, plan.shown);
    if (plan.pending) pending.set(info.id, plan.pending);
    else pending.delete(info.id);
    audit(who, root, "terminal_send", "allow", label, plan.shown);
    registry.announce(info.id, { kind: "agent-input", by: who.name, text: plan.shown.slice(0, NOTICE_TEXT_MAX) });
    return Response.json({ sent: true, id: info.id, name: info.title, bytes: plan.data.byteLength });
  }

  /** A write by a manager: type (`id` in the body), rename (PATCH) or open a terminal. */
  async function write(root: string, url: URL, method: string, body: Record<string, unknown>): Promise<Response> {
    const who = await identify(root, url.searchParams.get("as") ?? "");
    if (!who.ok) return who.res;
    for (const id of pending.keys()) if (!registry.has(id)) pending.delete(id);
    const snap = deps.snapshot();
    if (method === "PATCH") {
      const info = registry.find(root, url.searchParams.get("id") ?? "");
      if (!info) return notFound(url.searchParams.get("id") ?? "");
      const renamed = registry.rename(info.id, typeof body.title === "string" ? body.title : "");
      const res = !renamed ? notFound(info.id) : renamed.ok ? Response.json(renamed.info) : fail(HTTP.conflict, renamed.error);
      audit(who, root, "terminal_rename", res.ok ? "allow" : "error", `${info.title} (${info.id})`, typeof body.title === "string" ? body.title : "");
      return res;
    }
    if (body.id !== undefined) {
      const info = typeof body.id === "string" ? registry.find(root, body.id) : undefined;
      return info ? send(who, root, info, body, snap) : notFound(String(body.id));
    }
    const command = typeof body.command === "string" ? body.command : undefined;
    const why = command ? policyRefusal(command.split(/\r?\n/).map((l) => l.trim()).filter(Boolean), root, who.id, snap) : null;
    if (why) {
      audit(who, root, "terminal_open", "deny", "(new)", command);
      return fail(HTTP.forbidden, `refused by your rules: ${why} No terminal was opened.`);
    }
    const info = registry.start(root, { command, title: typeof body.title === "string" ? body.title : undefined });
    audit(who, root, "terminal_open", "allow", `${info.title} (${info.id})`, command);
    return Response.json(info, { status: 201 });
  }

  return { read, write };
}
