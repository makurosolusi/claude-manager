import { dirname, isAbsolute, relative, sep } from "node:path";
import { inHostManager, isCmTool } from "./policy.agents.ts";
import { bashCaps, isHostControl, SECRET_CMD_RE, SHELL_TOOLS, touchesPush, unquote } from "./policy.bash.ts";
import { isDashboardUrl } from "./policy.bash.claudecfg.ts";
import { absDir, canonical, isControlPath, isSecretGlob, isSecretPath, underAppDir } from "./policy.eval.paths.ts";
/** Re-exported: the hook and tests take the real PolicyFs from here. */
export { nodePolicyFs } from "./policy.eval.paths.ts";
import { ORDER_WORKER_PREFIX, OUTSIDE_RULE, toManager } from "./policy.eval.manager.ts";
import { orderedCaps } from "./policy.orders.ts";
import { activeOverlays, managerOf, type Overlay, OWNER_BY } from "./policy.overlays.ts";
import { insideScratch, scratchRoot } from "./policy.scratch.ts";
import { applySleep, overlaysFor, parseSleep, sleepView } from "./policy.sleep.ts";
import { isCapability, isDecision, MAIN_ROW, RESERVED_ROWS, UNKNOWN_ROW } from "./policy.presets.ts";
import type { Capability, Decision, HookInput, PolicyEnv, PolicyFs, PolicyResult, PolicySnapshot } from "./policy.types.ts";

// Hook fast path (§3), v2.0.0 "simple policy": the matrix is the truth. A call touches a set of caps; each reads its
// cell, then bypass (ask → allow), an owner order or an overlay lifts it to allow (never a deny); the strictest wins.

/** `map[key]` only for an own property, so "__proto__"/"constructor" never resolve to Object.prototype. */
const ownValue = <T>(map: Record<string, T>, key: string): T | undefined => (Object.hasOwn(map, key) ? map[key] : undefined);
const isRecord = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const isStrings = (v: unknown): v is string[] => Array.isArray(v) && v.every((s) => typeof s === "string");

/** Parses policy.compiled.json text; throws with the failing field so the hook can fail open (§3). */
export function parseSnapshot(text: string): PolicySnapshot {
  const s: unknown = JSON.parse(text);
  if (!isRecord(s) || s.version !== 2) throw new Error("policy snapshot: unsupported version");
  if (typeof s.compiledBy !== "string" || typeof s.configSha !== "string") throw new Error("policy snapshot: bad compiledBy/configSha");
  if (!isRecord(s.matrix) || !Object.values(s.matrix).every(isRecord)) throw new Error("policy snapshot: bad matrix");
  if (!isStrings(s.testCommands)) throw new Error("policy snapshot: bad testCommands");
  if (s.projectDir !== undefined && typeof s.projectDir !== "string") throw new Error("policy snapshot: bad projectDir");
  if (s.mainUsesAgentRow !== undefined && typeof s.mainUsesAgentRow !== "boolean") throw new Error("policy snapshot: bad mainUsesAgentRow");
  if (s.workersAskManager !== undefined && typeof s.workersAskManager !== "boolean") throw new Error("policy snapshot: bad workersAskManager");
  const d = s.delegate;
  if (!isRecord(d) || !Array.isArray(d.caps) || !d.caps.every(isCapability) || typeof d.maxTtlMin !== "number") {
    throw new Error("policy snapshot: bad delegate");
  }
  return { ...s, sleep: parseSleep(s.sleep) } as unknown as PolicySnapshot;
}

const AGENT_NAME_RE = /^[A-Za-z0-9_.:-]{1,64}$/;
const BYPASS_MODE = "bypassPermissions";
const TOOL_CAP: Record<string, Capability> = {
  Read: "read", Grep: "read", Glob: "read", LSP: "read", Edit: "edit", Write: "edit", MultiEdit: "edit", NotebookEdit: "edit",
  WebFetch: "web", WebSearch: "web", Agent: "agents", Task: "agents", SendMessage: "agents", TaskStop: "agents",
  CronCreate: "agents", ScheduleWakeup: "agents", RemoteTrigger: "agents",
};
const MCP_PREFIX = "mcp__";
/** Under the project but not "project" for edit: git internals and Claude Code's config dir (its worktrees excepted). */
const PROTECTED_NAMES = [".git", ".claude"];
const PATH_FIELDS = ["file_path", "notebook_path", "path"];
/** WebFetch/MCP input fields that may hold a URL the tool opens. */
const URL_FIELDS = ["url", "uri", "endpoint", "href"];
/** Strictness order for combining caps: deny > ask > default > allow. */
const RANK: Record<Decision, number> = { allow: 0, default: 1, ask: 2, deny: 3 };
const VERB: Record<Decision, string> = { allow: "may use", ask: "must ask the owner for", deny: "may not use", default: "" };

/** The main session: no `agent_id` (a subagent or teammate always carries one). */
const isMainSession = (input: HookInput) => input.agent_id === undefined || input.agent_id === null;

/** `agent_type` when it names a role row in the matrix (not main/unknown), else null. */
function roleRow(name: unknown, snap: PolicySnapshot): string | null {
  const valid = typeof name === "string" && AGENT_NAME_RE.test(name) && !name.includes("..") && !Object.hasOwn(Object.prototype, name);
  return valid && !RESERVED_ROWS.includes(name) && Object.hasOwn(snap.matrix, name) ? name : null;
}

/**
 * Row from `agent_type` only. A subagent: its own row when the matrix has it, else unknown. The main session: the row
 * of the role it was started as (`claude --agent manager` puts `agent_type` on its hook input, hooks docs checked
 * 2026-11-29) unless `mainUsesAgentRow` is off, else main.
 */
function selectRow(input: HookInput, snap: PolicySnapshot): string {
  if (isMainSession(input)) return (snap.mainUsesAgentRow !== false && roleRow(input.agent_type, snap)) || MAIN_ROW;
  return roleRow(input.agent_type, snap) ?? UNKNOWN_ROW;
}

/** Edit scope root; null when it can't be resolved or is `/` or HOME (that would make every dotfile "project"). */
function scopeRoot(snap: PolicySnapshot, env: PolicyEnv, cwd: string | undefined, fs: PolicyFs): string | null {
  const raw = absDir(snap.projectDir) ?? absDir(env.CLAUDE_PROJECT_DIR) ?? cwd;
  const root = raw ? fs.realpath(raw) : null;
  if (!root || dirname(root) === root) return null;
  const home = absDir(env.HOME) ? fs.realpath(env.HOME!) : null;
  return root === home ? null : root;
}

/** Inside the root; for `edit` also not under a protected name, except inside `.claude/worktrees/<name>/`. */
function insideProject(target: string | null, root: string | null, cap: Capability): boolean {
  if (!target || !root) return false;
  const rel = relative(root, target);
  if (rel.startsWith("..") || isAbsolute(rel)) return false;
  if (cap === "read") return true;
  let segs = rel.toLowerCase().split(sep);
  if (segs[0] === ".claude" && segs[1] === "worktrees" && segs.length > 3) segs = segs.slice(3);
  return !!rel && !segs.some((s) => PROTECTED_NAMES.includes(s));
}

const cellOf = (snap: PolicySnapshot, row: string, cap: Capability): Decision => {
  const cells = ownValue(snap.matrix, row) as Record<string, unknown> | undefined;
  const d = cells && typeof cells === "object" ? ownValue(cells, cap) : undefined;
  return isDecision(d) ? d : "default";
};

/** What one call touches, read from the tool name and input. */
interface Touch { caps: Capability[]; paths: string[]; resolved: (string | null)[]; hostManager: boolean }

function touches(input: HookInput, snap: PolicySnapshot, row: string, fs: PolicyFs, env: PolicyEnv, cwd: string | undefined): Touch {
  const tool = typeof input.tool_name === "string" ? input.tool_name : "";
  const ti = isRecord(input.tool_input) ? input.tool_input : {};
  const cmd = SHELL_TOOLS.includes(tool) && typeof ti.command === "string" ? ti.command : null;
  const base = cwd ?? scopeRoot(snap, env, cwd, fs) ?? undefined;
  const paths = PATH_FIELDS.map((k) => ti[k]).filter((p): p is string => typeof p === "string" && p.length > 0 && !p.includes("\0"));
  // Joined, not `resolve`d: `canonical` applies `..` after symlinks, as the kernel does.
  const resolved = paths.map((p) => (isAbsolute(p) ? canonical(p, fs) : base ? canonical(`${base}${sep}${p}`, fs) : null));
  const caps = new Set<Capability>();
  if (SHELL_TOOLS.includes(tool)) for (const c of bashCaps(cmd ?? "", snap.testCommands)) caps.add(c);
  else if (Object.hasOwn(TOOL_CAP, tool)) caps.add(TOOL_CAP[tool]!);
  else if (tool.startsWith(MCP_PREFIX)) caps.add("mcp");
  if (cmd !== null && touchesPush(cmd)) caps.add("push");
  // Grep's `glob` and Glob's `pattern` filter files by name: one aimed at secrets (`.env*`, `**/*.pem`) reads them too.
  const globs = [tool === "Grep" ? ti.glob : undefined, tool === "Glob" ? ti.pattern : undefined].filter((g): g is string => typeof g === "string");
  const named = [...paths, ...resolved].filter((p): p is string => !!p);
  const secret = cmd !== null ? SECRET_CMD_RE.test(unquote(cmd).toLowerCase()) : named.some(isSecretPath) || globs.some(isSecretGlob);
  if (secret) caps.add("secrets");
  const wsUrl = tool === "Monitor" && isRecord(ti.ws) ? ti.ws.url : undefined;
  const urls = [wsUrl, ...(tool === "WebFetch" || tool.startsWith(MCP_PREFIX) ? URL_FIELDS.map((k) => ti[k]) : [])];
  const control = (cmd !== null && isHostControl(cmd, !isMainSession(input), cwd)) || named.some(isControlPath) || (paths.length > 0 && underAppDir(paths, resolved, fs)) ||
    urls.some((u) => typeof u === "string" && isDashboardUrl(u)) || (isCmTool(tool) && !isMainSession(input));
  if (control) caps.add("control");
  const hostManager = isCmTool(tool) && isMainSession(input) && inHostManager(input, env.CLAUDE_MANAGER_HOST_SESSION);
  return { caps: [...caps], paths, resolved, hostManager };
}

/**
 * PreToolUse decision for one hook input (§3, v2.0.0). No I/O except through `fs`. `default` = no hook output.
 * Each touched cap reads its cell; bypass lifts ask, an order or overlay lifts ask/default (main: orders, owner and sleep
 * overlays; a worker: its session's orders, owner overlays and its manager's grant); none lifts deny. Read/edit in this session's scratchpad
 * is allowed unless denied; elsewhere a read/edit allow holds only in the project and `.claude/worktrees/**`. The
 * strictest cap wins; a worker's Ask then goes to its manager (`workersAskManager`, default on), and so does a worker's
 * `default` outside the project, or in bypass for anything but an in-scope read.
 * `reason` never echoes input.
 */
export function decide(input: HookInput, snap: PolicySnapshot, fs: PolicyFs, env: PolicyEnv = {}, now = new Date()): PolicyResult {
  const { ctx } = sleepView(input, snap, fs, env, now);
  const cwd = absDir(input.cwd);
  const row = selectRow(input, snap);
  const t = touches(input, snap, row, fs, env, cwd);
  if (!t.caps.length) return applySleep({ decision: "default", row, cap: null, rule: "unknown-tool", reason: "" }, ctx);
  let orders: Capability[] | undefined, overlays: Overlay[] | undefined;
  const main = isMainSession(input);
  const bypass = input.permission_mode === BYPASS_MODE;
  const asksManager = snap.workersAskManager !== false;
  let forced = false;
  // Bypass is the owner's trust in the main/manager session, not leave for its workers to skip the manager. An owner
  // order names what to do now, so its caps also cover the workers sent in that session (same `session_id`, host
  // children too), logged as `order-worker:<cap>`. An owner "Allow 24 h" overlay lifts a worker on its own row only.
  // A manager grant (in delegation scope) lifts only workers: a manager never grants itself.
  const liftsThis = (o: Overlay) => (managerOf(o) !== null ? !main : o.by === OWNER_BY || main);
  const lift = (cap: Capability, cell: Decision): [Decision, string] | null => {
    if (main && cell === "ask" && bypass) return ["allow", "bypass"];
    if ((orders ??= orderedCaps(fs, input.session_id, now)).includes(cap)) return ["allow", main ? "owner-order" : `${ORDER_WORKER_PREFIX}${cap}`];
    overlays ??= overlaysFor(activeOverlays(fs, input.session_id, now, snap.delegate), ctx.asleep);
    const o = overlays.find((x) => x.row === row && x.cap === cap && liftsThis(x));
    return o ? ["allow", `overlay:${o.id}`] : null;
  };
  let best: { decision: Decision; cap: Capability; rule: string; escalated: boolean } | null = null;
  for (const cap of t.caps) {
    let decision = cellOf(snap, row, cap);
    let rule = `role:${row}.${cap}`;
    if (cap === "mcp" && t.hostManager && decision !== "deny") [decision, rule] = ["allow", "main:cm-tools"];
    // The session scratchpad is low risk: read/edit there never prompts (an owner Deny still holds).
    if ((cap === "read" || cap === "edit") && (decision === "ask" || decision === "default") && t.paths.length &&
      insideScratch(t.resolved, scratchRoot(input, env, fs))) [decision, rule] = ["allow", "scratchpad"];
    const lifted = decision === "ask" || decision === "default" ? lift(cap, decision) : null;
    if (lifted) [decision, rule] = lifted;
    // A worker's `default` read/edit is checked too: outside the project it must not run unchecked in bypass.
    if ((decision === "allow" || (!main && decision === "default")) && (cap === "read" || cap === "edit") && !inScope(cap, t, input, snap, env, cwd, fs)) {
      [decision, rule] = ["default", OUTSIDE_RULE];
    }
    // A worker's `default` goes to its manager as an Ask: outside the project (it would prompt the owner, or in bypass
    // run unchecked), and in bypass for any cap but an in-scope read, since subagents inherit bypass.
    const escalated = !main && decision === "default" && (rule === OUTSIDE_RULE ? bypass || asksManager : bypass && cap !== "read");
    if (escalated) [decision, forced] = ["ask", true];
    // On a tie a real Ask (e.g. control) names the reason, not an escalated default; a worker's order use is what's logged.
    const tieWins = decision === best?.decision && ((best.escalated && !escalated) || rule.startsWith(ORDER_WORKER_PREFIX));
    if (!best || RANK[decision] > RANK[best.decision] || tieWins) best = { decision, cap, rule, escalated };
  }
  const { decision, cap, rule } = best!;
  if (decision === "ask" && !main && (asksManager || forced)) return applySleep(toManager(row, cap, rule, snap), ctx);
  const reason = decision === "default" ? ""
    : `claude-manager policy: ${row} ${VERB[decision]} ${cap} (${rule}). Change it: claude-manager policy set ${row} ${cap} <allow|ask|deny|default>`;
  return applySleep({ decision, row, cap, rule, reason }, ctx);
}

/** Read/edit target inside the project, this session's scratchpad or a Claude Code worktree; Grep/Glob without a path search cwd. */
function inScope(cap: Capability, t: Touch, input: HookInput, snap: PolicySnapshot, env: PolicyEnv, cwd: string | undefined, fs: PolicyFs): boolean {
  if (t.paths.length && insideScratch(t.resolved, scratchRoot(input, env, fs))) return true;
  const target = t.resolved[0] ?? (cap === "read" && !t.paths.length && cwd ? canonical(cwd, fs) : null);
  return insideProject(target, scopeRoot(snap, env, cwd, fs), cap);
}
