import { dirname, isAbsolute, relative, sep } from "node:path";
import { agentBlock, CM_TOOLS_REASON, CM_TOOLS_RULE, cmToolsDecision, MAIN_CM_TOOLS_RULE } from "./policy.agents.ts";
import { bashCap, isHostControl, isOwnerOnly, isRecursiveRm, isSimple, isUncertain, SECRET_CMD_RE, unquote } from "./policy.bash.ts";
import { isDashboardUrl } from "./policy.bash.claudecfg.ts";
import { escalate, UNCERTAIN_CAUSE } from "./policy.escalate.ts";
import { canonical, DOTDOT_RE, isSecretGlob, isSecretPath, underAppDir } from "./policy.eval.paths.ts";
/** Re-exported: the hook and tests take the real PolicyFs from here. */
export { nodePolicyFs } from "./policy.eval.paths.ts";
import { BYPASS_MODE, findGrant, grantScope, parseDelegate } from "./policy.grants.ts";
import { insideScratch, scratchRoot } from "./policy.scratch.ts";
import { absDir, isShadowed } from "./policy.shadow.ts";
import { applySleep, parseSleep, sleepView } from "./policy.sleep.ts";
import { isDecision, MAIN_ROW, OWNER_ONLY_TOKENS, RESERVED_ROWS, UNKNOWN_ROW } from "./policy.presets.ts";
import type { Capability, Decision, HookInput, PolicyEnv, PolicyFs, PolicyResult, PolicySnapshot } from "./policy.types.ts";

// Hook fast path (§3): imports stay minimal (no roles registry, config store or role prompts).
/** `map[key]` only for an own property, so "__proto__"/"constructor" never resolve to Object.prototype. */
const ownValue = <T>(map: Record<string, T>, key: string): T | undefined => (Object.hasOwn(map, key) ? map[key] : undefined);

const isRecord = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const isStrings = (v: unknown): v is string[] => Array.isArray(v) && v.every((s) => typeof s === "string");

/** Parses policy.compiled.json text; throws with the failing field so the hook can fail open (§3). */
export function parseSnapshot(text: string): PolicySnapshot {
  const s: unknown = JSON.parse(text);
  if (!isRecord(s) || s.version !== 1) throw new Error("policy snapshot: unsupported version");
  if (!isRecord(s.matrix) || !Object.values(s.matrix).every(isRecord)) throw new Error("policy snapshot: bad matrix");
  if (!isStrings(s.testCommands) || !isStrings(s.ownerOnly)) throw new Error("policy snapshot: bad testCommands/ownerOnly");
  if (!isRecord(s.owned) || !Object.values(s.owned).every((v) => typeof v === "string")) throw new Error("policy snapshot: bad owned");
  if (s.projectDir !== undefined && typeof s.projectDir !== "string") throw new Error("policy snapshot: bad projectDir");
  if (s.escalate !== undefined && typeof s.escalate !== "boolean") throw new Error("policy snapshot: bad escalate");
  // ownedStat only skips hashing: a bad one is dropped (every file hashed), not a reason to fail open.
  const ownedStat = isRecord(s.ownedStat) && Object.values(s.ownedStat).every((v) => typeof v === "string") ? s.ownedStat : undefined;
  return { ...s, ownedStat, escalate: s.escalate === true, sleep: parseSleep(s.sleep), temporary: parseTemporary(s.temporary), delegate: parseDelegate(s.delegate) } as unknown as PolicySnapshot;
}

const isTemporary = (t: unknown) => isRecord(t) && typeof t.until === "string" && !Number.isNaN(Date.parse(t.until)) && isDecision(t.fallback);
function parseTemporary(raw: unknown): PolicySnapshot["temporary"] {
  if (raw === undefined) return undefined;
  if (!isRecord(raw) || !Object.values(raw).every(isTemporary)) throw new Error("policy snapshot: bad temporary");
  return raw as PolicySnapshot["temporary"];
}

/** v0.6.0 §8: a temporary cell whose `until` has passed reads as its fallback, even if nothing finalized it yet. */
function temporaryView(snap: PolicySnapshot, now: Date): PolicySnapshot {
  if (!snap.temporary) return snap;
  let matrix: PolicySnapshot["matrix"] | null = null;
  for (const [key, t] of Object.entries(snap.temporary)) {
    const dot = key.lastIndexOf("."); // role names may contain dots, capabilities never do
    const row = key.slice(0, dot);
    if (dot < 1 || Date.parse(t.until) > now.getTime() || !Object.hasOwn(snap.matrix, row)) continue;
    matrix ??= { ...snap.matrix };
    matrix[row] = { ...matrix[row]!, [key.slice(dot + 1)]: t.fallback };
  }
  return matrix ? { ...snap, matrix } : snap;
}

/** §3 row selection: agent_type regex. */
const AGENT_NAME_RE = /^[A-Za-z0-9_.:-]{1,64}$/;
const TOOL_CAP: Record<string, Capability> = {
  Read: "read", Grep: "read", Glob: "read", LSP: "read", Edit: "edit", Write: "edit", MultiEdit: "edit", NotebookEdit: "edit",
  WebFetch: "web", WebSearch: "web", Agent: "agents", SendMessage: "agents", TaskStop: "agents",
};
const MCP_PREFIX = "mcp__";
/** Never "project" for edit: git internals, Claude Code config (incl. the project's MCP servers), and direnv's `.envrc` (it runs on cd). */
const PROTECTED_NAMES = [".git", ".claude", ".mcp.json", ".envrc"];
const PATH_FIELDS = ["file_path", "notebook_path", "path"];
/** WebFetch/MCP input fields that may hold a URL the tool opens. */
const URL_FIELDS = ["url", "uri", "endpoint", "href"];

function selectRow(input: HookInput, snap: PolicySnapshot, fs: PolicyFs, env: PolicyEnv, cwd: string | undefined) {
  if (input.agent_id === undefined || input.agent_id === null) return { row: MAIN_ROW, shadowed: false };
  const name = input.agent_type;
  const valid = typeof name === "string" && AGENT_NAME_RE.test(name) && !name.includes("..") && !Object.hasOwn(Object.prototype, name);
  if (!valid || RESERVED_ROWS.includes(name) || !Object.hasOwn(snap.matrix, name)) return { row: UNKNOWN_ROW, shadowed: false };
  return isShadowed(name, snap, fs, env, cwd) ? { row: UNKNOWN_ROW, shadowed: true } : { row: name, shadowed: false };
}

/** Edit scope root; null when it can't be resolved or is `/` or HOME (that would make every dotfile "project"). */
function scopeRoot(snap: PolicySnapshot, env: PolicyEnv, cwd: string | undefined, fs: PolicyFs): string | null {
  const raw = absDir(snap.projectDir) ?? absDir(env.CLAUDE_PROJECT_DIR) ?? cwd;
  const root = raw ? fs.realpath(raw) : null;
  if (!root || dirname(root) === root) return null;
  const home = absDir(env.HOME) ? fs.realpath(env.HOME!) : null;
  return root === home ? null : root;
}

/** Inside the scope root; for `edit` also not under a protected name. The root itself counts for `read` (Grep in cwd). */
function insideProject(target: string | null, root: string | null, cap: Capability): boolean {
  if (!target || !root) return false;
  const rel = relative(root, target);
  if (rel.startsWith("..") || isAbsolute(rel)) return false;
  if (cap === "read") return true;
  return !!rel && !rel.toLowerCase().split(sep).some((s) => PROTECTED_NAMES.includes(s));
}


const cellOf = (snap: PolicySnapshot, row: string, cap: Capability): Decision => {
  const cells = ownValue(snap.matrix, row) as Record<string, unknown> | undefined;
  const d = cells && typeof cells === "object" ? ownValue(cells, cap) : undefined;
  return isDecision(d) ? d : "default";
};

const VERB: Record<Decision, string> = { allow: "may use", ask: "must ask the owner for", deny: "may not use", default: "" };
const SECRET_REASON = "claude-manager policy: secrets (.env, keys, credentials) stay with the owner.";
const OWNER_REASON = "claude-manager policy: push, publish, deploy, release and rm -r are owner-only; the owner decides.";
const HOST_CONTROL_REASON = "claude-manager policy: this command controls the claude-manager host/policy; only the owner may run it.";
const APP_DIR_RULE = "app-dir";
const APP_DIR_REASON = "claude-manager policy: this path is claude-manager's own state (config, policy, grants, mods, vault, audit); workers never read or edit it and the manager must ask to edit it.";
const BYPASS_OUTSIDE_RULE = "bypass:outside-project";
const BYPASS_MAIN_REASON = "claude-manager policy: the owner runs in bypassPermissions mode, so owner-only actions are the session's call.";
const DELEGATED_PUSH_REASON = "claude-manager policy: bypassPermissions mode, and the manager granted this owner-only action.";
const OWNER_ALLOWED_REASON = (row: string) =>
  `claude-manager policy: the owner set ${row}'s push to allow, so this push, publish, deploy or release runs without asking.`;
const UNCERTAIN_REASON = (row: string, cap: Capability) =>
  `claude-manager policy: ${row} must ask the owner for ${cap}: ${UNCERTAIN_CAUSE}, so it is never auto-allowed.`;

/** The hook's agent_type when it is a valid name, else the row: what a grant and the grant hint name. */
const agentTypeOf = (input: HookInput, row: string): string =>
  typeof input.agent_type === "string" && AGENT_NAME_RE.test(input.agent_type) ? input.agent_type : row;

/**
 * PreToolUse decision for one hook input (§3), first match wins, then worker escalation (v0.4.1). No I/O except through
 * `fs`. `default` = no hook output. `reason` names row and capability only; it never echoes the input.
 * v0.7.0 bypass: with `permission_mode` bypassPermissions the owner handed responsibility to the manager, so on main an
 * owner-only action is allowed (a simple, certain command; else no hook decision) and for workers it is grantable.
 */
export function decide(input: HookInput, snapshot: PolicySnapshot, fs: PolicyFs, env: PolicyEnv = {}, now = new Date()): PolicyResult {
  // v0.6.0: expired temporary cells first; v0.5.0: sleep main row, then the asleep step.
  const { snap, ctx } = sleepView(input, temporaryView(snapshot, now), fs, env, now);
  const bypass = input.permission_mode === BYPASS_MODE;
  const { pathFloor, ...result } = decideCell(input, snap, fs, env, now, bypass);
  const scope = grantScope(snap.delegate, input.session_id, bypass);
  return applySleep(escalate(result, snap, { bypass, scope, agentType: agentTypeOf(input, result.row), pathFloor: pathFloor === true }), ctx);
}

/** `pathFloor`: the project/protected-path check applies, so no grant of the cell can clear it (escalate words the hint from it). */
function decideCell(input: HookInput, snapshot: PolicySnapshot, fs: PolicyFs, env: PolicyEnv, now: Date, bypass: boolean): PolicyResult & { pathFloor?: true } {
  const cwd = absDir(input.cwd);
  const { row, shadowed } = selectRow(input, snapshot, fs, env, cwd);
  const out = (decision: Decision, cap: Capability | null, rule: string, reason = ""): PolicyResult =>
    ({ decision, row, cap, rule, reason: decision === "default" ? "" : reason });
  // A manager grant for `cap`; never for a shadowed agent, never for main/manager (findGrant), read only on this path.
  const grantFor = (cap: Capability) => shadowed ? null : findGrant(fs, {
    managerId: input.session_id, row, agentType: agentTypeOf(input, row), agentId: input.agent_id, cap,
    scope: grantScope(snapshot.delegate, input.session_id, bypass), maxTtlMin: snapshot.delegate?.maxTtlMin, now,
  });
  const tool = typeof input.tool_name === "string" ? input.tool_name : "";
  const ti = isRecord(input.tool_input) ? input.tool_input : {};
  const cmd = tool === "Bash" && typeof ti.command === "string" ? ti.command : null;
  const base = cwd ?? scopeRoot(snapshot, env, cwd, fs) ?? undefined;
  const paths = PATH_FIELDS.map((k) => ti[k]).filter((p): p is string => typeof p === "string" && p.length > 0 && !p.includes("\0"));
  // Joined, not `resolve`d: `canonical` applies `..` after symlinks, as the kernel does.
  const resolved = paths.map((p) => (isAbsolute(p) ? canonical(p, fs) : base ? canonical(`${base}${sep}${p}`, fs) : null));

  // 1. Secret floor. Main is covered by the settings deny rules, so the hook stays out of its way.
  // Grep's `glob` and Glob's `pattern` filter files by name: one aimed at secrets (`.env*`, `**/*.pem`) reads them too.
  const globs = [tool === "Grep" ? ti.glob : undefined, tool === "Glob" ? ti.pattern : undefined].filter((g): g is string => typeof g === "string");
  const secret = cmd !== null ? SECRET_CMD_RE.test(unquote(cmd).toLowerCase())
    : [...paths, ...resolved].some((p) => p && isSecretPath(p)) || globs.some(isSecretGlob);
  if (secret) return row === MAIN_ROW ? out("default", null, "secret") : out("deny", null, "secret", SECRET_REASON);
  // 1b. App-dir floor: config, compiled policy, grants, mods, vault and audit are host state. Workers never read or edit
  // it (no grant lifts it); main asks for edits, bypass included, and reads as before. Runs before the scratchpad
  // allowance, which never covers the app dir. Grep/Glob without `path` search the project, so no floor there.
  const toolCap = TOOL_CAP[tool];
  if ((toolCap === "edit" || (toolCap === "read" && row !== MAIN_ROW)) && underAppDir(paths, resolved, fs)) {
    return row === MAIN_ROW ? out("ask", "edit", APP_DIR_RULE, APP_DIR_REASON) : out("deny", toolCap, APP_DIR_RULE, APP_DIR_REASON);
  }

  // 2. Owner-only floor: ask, or deny when the row's push cell says deny. The push cell governs the whole owner-only
  // bundle isOwnerOnly matches: the OWNER_ONLY_TOKENS words (push, publish, deploy, release, vercel, send-pack,
  // dcommit, `-push`/`-release` suffixes), the snapshot's extra ownerOnly words, `gh … merge|sync`, `npm pub…`
  // abbreviations and recursive `rm`. An owner-set push `allow` lifts the push family only (every form above except
  // recursive `rm`, which keeps ask/deny: owner decision, v0.9.0), for simple, certain commands.
  const tokens = new Set([...OWNER_ONLY_TOKENS, ...snapshot.ownerOnly.map((t) => t.toLowerCase())]);
  // Host control rides the same rule, so sleep queues it and workers escalate it exactly like a push.
  // A WebFetch/MCP `url` at the local dashboard API is the same host control as `curl` there.
  const fetchesDashboard = (tool === "WebFetch" || tool.startsWith(MCP_PREFIX)) &&
    URL_FIELDS.map((k) => ti[k]).some((u) => typeof u === "string" && isDashboardUrl(u));
  // A worker's `claude` launch is host control: the child has no agent_id, so it would run as main.
  const hostControl = cmd !== null ? isHostControl(cmd, row !== MAIN_ROW) : fetchesDashboard;
  if (hostControl || (cmd !== null && isOwnerOnly(cmd, tokens))) {
    const pushCell = cellOf(snapshot, row, "push");
    const denied = pushCell === "deny";
    const certain = cmd !== null && isSimple(cmd) && !isUncertain(cmd, tokens);
    // Owner allow: never host control (claude-manager's own controls stay ask/deny) or recursive rm; unclear text still asks.
    if (pushCell === "allow" && !hostControl && !isRecursiveRm(cmd ?? "")) {
      return certain ? out("allow", "push", "owner-only:allowed", OWNER_ALLOWED_REASON(row)) : out("ask", "push", "owner-check-uncertain", UNCERTAIN_REASON(row, "push"));
    }
    // Bypass: host control and the owner's push deny stay; only a simple command the floor can read literally is lifted.
    if (bypass && !hostControl && !denied) {
      if (row === MAIN_ROW) return out(certain ? "allow" : "default", "push", "owner-only:bypass", BYPASS_MAIN_REASON);
      const g = grantFor("push");
      if (g) return certain ? out("allow", "push", `delegated:${g.id}`, DELEGATED_PUSH_REASON) : out("ask", "push", "owner-check-uncertain", UNCERTAIN_REASON(row, "push"));
    }
    return out(denied ? "deny" : "ask", "push", "owner-only:push", hostControl ? HOST_CONTROL_REASON : OWNER_REASON);
  }

  // 2b. Agent-control floor: workers never TaskStop/SendMessage; main never stops a worker mid git command.
  const blocked = agentBlock(row, tool, ti, input, fs);
  if (blocked) return out("deny", "agents", blocked.rule, blocked.reason);
  // 2c. claude-manager's own tools: workers never; main only in the host's manager child (unless main.mcp is deny).
  const cm = cmToolsDecision(row, tool, input, env.CLAUDE_MANAGER_HOST_SESSION);
  if (cm === "deny") return out("deny", "mcp", CM_TOOLS_RULE, CM_TOOLS_REASON);
  if (cm === "allow" && cellOf(snapshot, row, "mcp") !== "deny") {
    return out("allow", "mcp", MAIN_CM_TOOLS_RULE, "claude-manager policy: the manager session may use claude-manager's own tools.");
  }

  // 3-4. Capability; Bash compound commands fall to `shell`.
  let cap: Capability | undefined = Object.hasOwn(TOOL_CAP, tool) ? TOOL_CAP[tool] : tool.startsWith(MCP_PREFIX) ? "mcp" : undefined;
  let compound = false;
  if (tool === "Bash") ({ cap, compound } = bashCap(cmd ?? "", snapshot.testCommands));
  if (!cap) return out("default", null, "unknown-tool");

  // 5. Cell value.
  let decision = cellOf(snapshot, row, cap);
  let rule = shadowed ? "shadowed" : compound ? "compound-shell" : `role:${row}.${cap}`;
  // 5b. Manager grant (v0.7.0): only where escalation would apply (ask, or a default that isn't a read). The owner's
  // deny is never lifted; the checks below (project scope, scratchpad, uncertain shell) still run on the lifted allow.
  // Compound shell is never lifted: its text can't be read literally, so a shell grant covers simple commands only.
  if (!compound && (decision === "ask" || (decision === "default" && cap !== "read"))) {
    const g = grantFor(cap);
    if (g) [decision, rule] = ["allow", `delegated:${g.id}`];
  }
  // Grep/Glob without a path search cwd.
  const target = resolved[0] ?? (cap === "read" && !paths.length && cwd ? canonical(cwd, fs) : null);
  // §3 step 3 says "treat the cell as default" outside the project. Safer reading: drop only `allow`, keep ask/deny,
  // so a reviewer's `edit: deny` still denies outside the project instead of loosening to the normal flow.
  // `read` is scoped too (§2.4: it only matters inside), else read allow would auto-approve ~/.npmrc or ~/.netrc.
  // Any `..` segment drops allow: lexical and kernel resolution disagree after a symlink (`lnk/../.zshrc`).
  const scoped = cap === "edit" || cap === "read";
  let pathFloor = false;
  // Claude Code's own session scratchpad: allow unless the cell says deny (the secret floor above already ran).
  const dotdot = paths.some((p) => DOTDOT_RE.test(p));
  if (scoped && paths.length && !dotdot && decision !== "deny" && insideScratch(resolved, scratchRoot(input, env, fs))) {
    decision = "allow";
    rule = "scratchpad";
  } else if (scoped && decision !== "deny" && (dotdot || !insideProject(target, scopeRoot(snapshot, env, cwd, fs), cap))) {
    // Bypass auto-allows `default`, so there an edit outside the project or under a protected name (.git/hooks,
    // .claude/settings*.json) asks instead; a worker's ask then escalates to deny (policy.escalate.ts). Reads keep the
    // non-bypass outcome (allow drops to default), as before 0.7.0; the app-dir floor above covers host state.
    pathFloor = true;
    if (bypass && cap === "edit") [decision, rule] = ["ask", BYPASS_OUTSIDE_RULE];
    else if (decision === "allow") [decision, rule] = ["default", "outside-project"];
  }
  // Text the owner-only and secret floors can't read literally (`git pu$(true)sh`, `cat .en?`) never reaches allow.
  if (cmd !== null && decision === "allow" && isUncertain(cmd, tokens)) {
    return out("ask", cap, "owner-check-uncertain", UNCERTAIN_REASON(row, cap));
  }
  const last = out(decision, cap, rule, `claude-manager policy: ${row} ${VERB[decision]} ${cap} (${rule}). Change it: claude-manager policy set ${row} ${cap} <allow|ask|deny|default>`);
  return pathFloor ? { ...last, pathFloor: true } : last;
}
