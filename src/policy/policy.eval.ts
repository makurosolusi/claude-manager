import { agentCli } from "./policy.cli.command.ts";
import { briefScopeDeny, inHostManager, isCmTool } from "./policy.agents.ts";
import { basename, dirname, join, resolve } from "node:path";
import { appDir } from "../app.paths.ts";
import { absDir, isSecretPath, nodePolicyFs } from "./policy.eval.paths.ts";
import { orderedCaps } from "./policy.orders.ts";
import { activeOverlays, managerOf, type Overlay, OWNER_BY } from "./policy.overlays.ts";
import { GUARDED_CAPS, isCapability, MAIN_ROW, RESERVED_ROWS, UNKNOWN_ROW } from "./policy.presets.ts";
import { type Call, shellCalls, withScripts } from "./policy.shell.ts";
import { applyUnattended, scheduleDeny } from "./policy.unattended.ts";
import { ownerChannelDeny, usesOwnerChannel } from "./policy.telegram.ts";
import { sendsToOwner, workerChannelDeny } from "./policy.telegram.photo.ts";
import { togglesSleep } from "./policy.sleep.worker.ts";
import { workerWriteDeny, writesByShell } from "./policy.worker.writes.ts";
import { connectionGuard } from "./policy.connection.ts";
import { fullSuiteDeny } from "./policy.fullsuite.ts";
import { applySleep, CAP_NOUN, parseSleep, sleepView } from "./policy.sleep.ts";
import { isVaultPath, readsVaultAfterCd } from "./policy.vault.ts";
import { forgesOwnerRule, ownerRuleDeny } from "./policy.brain.ts";
import { judgeToolbox } from "./policy.toolbox.ts";
import { isAppConfig, isBrowserAnswers, isToolStore, shellWritesStore, storeDeny } from "./policy.toolbox.store.ts";
import { fetchesWeb } from "./policy.toolbox.online.ts";
import { answersApproval, changesProtection, deletesFolder, isBrainStore, isProtectionFile, PROTECTION_OPS, pushes, touchesSecret } from "./policy.three.ts";
import type { Capability, Decision, HookInput, OnUnreadable, PolicyEnv, PolicyFs, PolicyResult, PolicySnapshot } from "./policy.types.ts";
export { nodePolicyFs };

// Hook fast path. The rule: claude-manager adds nothing. A cell the owner set is honoured; with protection `ask` or
// `manager`, push, recursive delete, secret files and changing the protection itself ask the owner. Anything else is
// `default`: no output, Claude Code's own mode decides. A seat belt, not a sandbox.

const isRecord = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
export const TOOL_CAP: Record<string, Capability> = {
  Read: "read", Grep: "read", Glob: "read", LSP: "read", Edit: "edit", Write: "edit", MultiEdit: "edit", NotebookEdit: "edit",
  WebFetch: "web", WebSearch: "web", Agent: "agents", Task: "agents", SendMessage: "agents", TaskStop: "agents",
  CronCreate: "agents", ScheduleWakeup: "agents", RemoteTrigger: "agents",
};
/** Tools whose `command` input runs in a shell. */
export const SHELL_TOOLS: readonly string[] = ["Bash", "Monitor", "PowerShell"];
/** What runs a shell script given as a file, and a script that is started by its own name. */
const RUNS_SCRIPT = /^(?:(?:ba|z|da|k)?sh|source|\.)$/;
const SCRIPT_NAME = /\.(?:sh|bash|zsh|command)$/;
/** Scripts that run scripts: read this many files deep. */
const MAX_FILE_DEPTH = 3;
const PATH_FIELDS = ["file_path", "notebook_path", "path"];
const GIT_LOCAL = ["add", "commit", "switch", "checkout", "restore", "stash", "branch"];
/** The toolsmith only writes small tools: these are refused whatever the owner's cells say. */
const TOOLSMITH_NEVER: readonly Capability[] = ["web", "push", "secrets"];
/** The strictest cap of a call wins. */
const RANK: Record<Decision, number> = { allow: 0, default: 1, ask: 2, deny: 3 };
const VERB: Record<Decision, string> = { allow: "may use", ask: "must ask the owner for", deny: "may not use", default: "" };

/** The main session: no `agent_id`, or an empty one (a subagent or teammate always carries one). */
export const isMainSession = (input: HookInput) => input.agent_id === undefined || input.agent_id === null || input.agent_id === "";

/** The row whose owner cells apply: the agent's own when it has one, else main (main session) or unknown. */
export function selectRow(input: HookInput, snap: PolicySnapshot): string {
  const name = input.agent_type;
  if (typeof name === "string" && !RESERVED_ROWS.includes(name) && Object.hasOwn(snap.matrix, name)) return name;
  return isMainSession(input) ? MAIN_ROW : UNKNOWN_ROW;
}

/** The caps of a shell command's calls: `test` and local `git` for plain ones, `push`, else `shell`. */
function shellCaps(calls: Call[], testCommands: readonly string[]): Capability[] {
  const caps = new Set<Capability>();
  for (const c of calls) {
    const line = c.raw.join(" ");
    if (deletesFolder(c)) caps.add("delete").add("shell");
    else if (pushes(c)) caps.add("push");
    else if (!c.ins.length && !c.outs.length && testCommands.some((t) => line === t || line.startsWith(`${t} `))) caps.add("test");
    else if (c.raw[0] === "git" && GIT_LOCAL.includes(c.raw[1] ?? "")) caps.add("git");
    else if (c.argv.length) caps.add("shell");
  }
  return caps.size ? [...caps] : ["shell"];
}

/** The real path of `p`, through its nearest existing parent when it doesn't exist yet; null when nothing resolves. */
function realOf(fs: PolicyFs, p: string): string | null {
  for (let at = p, rest = ""; ; rest = join(basename(at), rest), at = dirname(at)) {
    const real = fs.realpath(at);
    if (real !== null) return rest ? join(real, rest) : real;
    if (dirname(at) === at) return null;
  }
}

/** Edit/Write to a protection file (or another file `is` knows), by name or through a link (a symlink or junction into the state folder). */
function editsProtection(fs: PolicyFs, paths: string[], cwd: string | undefined, is = isProtectionFile): boolean {
  if (paths.some((p) => is(p, cwd))) return true;
  const dir = fs.realpath(appDir()) ?? appDir();
  return paths.some((p) => {
    const real = absDir(p) ? realOf(fs, p) : null;
    return real !== null && is(real, cwd, undefined, undefined, dir);
  });
}

const pathsOf = (ti: Record<string, unknown>) => PATH_FIELDS.map((k) => ti[k]).filter((p): p is string => typeof p === "string");

/** An Edit or Write to a store no agent writes: the owner's rules (`isBrainStore`), the toolbox (`isToolStore`), the app's settings (`isAppConfig`), his browser answers (`isBrowserAnswers`). */
const editsStore = (input: HookInput, tool: string, fs: PolicyFs, is: typeof isBrainStore): boolean =>
  Object.hasOwn(TOOL_CAP, tool) && TOOL_CAP[tool] === "edit" && isRecord(input.tool_input) && editsProtection(fs, pathsOf(input.tool_input), absDir(input.cwd), is);

/** Each path resolved once, so two checks of one Edit cost no second disk read. */
function onceRealpath(fs: PolicyFs): PolicyFs {
  const seen = new Map<string, string | null>();
  return {
    readText: fs.readText,
    realpath: (p) => {
      if (!seen.has(p)) seen.set(p, fs.realpath(p));
      return seen.get(p)!;
    },
  };
}

/** What one call touches, read from the tool name and input. */
function touches(input: HookInput, snap: PolicySnapshot, fs: PolicyFs): Capability[] {
  const tool = typeof input.tool_name === "string" ? input.tool_name : "";
  const ti = isRecord(input.tool_input) ? input.tool_input : {};
  const worker = !isMainSession(input);
  const cwd = absDir(input.cwd);
  const guard = snap.protect !== "off";
  if (SHELL_TOOLS.includes(tool)) {
    const typed = typeof ti.command === "string" ? shellCalls(ti.command, tool === "PowerShell" ? "ps" : "sh") : [];
    const calls = withScripts(typed);
    // A script's calls add their own caps, but not `shell`: what hands them over counts as that already, and a commit message with a live part stays `git`.
    const caps = [...new Set([...shellCaps(typed, snap.testCommands), ...shellCaps(calls, snap.testCommands).filter((c) => c !== "shell")])];
    if (calls.some(touchesSecret) || readsVaultAfterCd(typed)) caps.push("secrets");
    if (guard && calls.some((c) => changesProtection(c, worker, cwd))) caps.push("control");
    return caps;
  }
  if (tool.startsWith("mcp__")) {
    const changes = (worker && (tool === "mcp__cm__grant_worker" || tool === "mcp__cm__tasks_close" || tool === "mcp__cm__request_decide")) || (tool === "mcp__cm__app_change" && PROTECTION_OPS.includes(ti.op) && ti.dryRun !== true);
    return guard && changes ? ["mcp", "control"] : ["mcp"];
  }
  if (!Object.hasOwn(TOOL_CAP, tool)) return [];
  const caps = [TOOL_CAP[tool]!];
  if (caps[0] !== "read" && caps[0] !== "edit") return caps;
  const paths = pathsOf(ti);
  // a link into the vault (`ln -s ~/.claude-manager/secrets x`) is read through its target
  if (paths.some(isSecretPath) || paths.some((p) => absDir(p) && isVaultPath(realOf(fs, p) ?? ""))) caps.push("secrets");
  if (guard && caps[0] === "edit" && editsProtection(fs, paths, cwd)) caps.push("control");
  return caps;
}

/**
 * The calls inside the shell scripts that calls run from a file (`bash x.sh`, `. x.sh`, `./x.sh`), also from one that the same
 * command writes first. A `cd <dir>` before it is followed. A script without a shell's name or ending is not read.
 */
function fileScripts(calls: Call[], cwd: string | undefined, fs: PolicyFs, depth = 0): Call[] {
  let at = cwd;
  return calls.flatMap(({ argv }) => {
    const [head = "", ...args] = argv;
    if (head === "cd" && args[0]) at = resolve(at ?? "/", args[0]);
    const files = RUNS_SCRIPT.test(basename(head)) ? args.filter((w) => !w.startsWith("-")) : SCRIPT_NAME.test(head) ? [head] : [];
    for (const file of files) {
      const path = resolve(at ?? "/", file);
      if (path.startsWith("/dev/") || isSecretPath(path)) continue;
      const written = calls.filter((c) => c.outs.includes(file)).flatMap((c) => [...(c.docs ?? []).map((d) => d.text), ...c.argv.slice(1)]);
      const text = [...written, fs.readText(path) ?? ""].join("\n").trim();
      if (!text) continue; // an option's value (`bash -o errexit x.sh`)
      const inner = withScripts(shellCalls(text));
      return depth < MAX_FILE_DEPTH ? [...inner, ...fileScripts(inner, at, fs, depth + 1)] : inner;
    }
    return [];
  });
}

/** A subagent's call that would answer an approval or a Mouse & keyboard question as its manager (the CLI, `app_change`, the host socket); for any protect level. */
function answersApproval_(input: HookInput, guard: boolean, fs: PolicyFs): boolean {
  const tool = typeof input.tool_name === "string" ? input.tool_name : "";
  const ti = isRecord(input.tool_input) ? input.tool_input : {};
  if (SHELL_TOOLS.includes(tool)) {
    if (typeof ti.command !== "string") return false;
    const calls = withScripts(shellCalls(ti.command, tool === "PowerShell" ? "ps" : "sh"));
    return [...calls, ...fileScripts(calls, absDir(input.cwd), fs)].some((c) => answersApproval(c, guard));
  }
  return tool === "mcp__cm__app_change" && (ti.op === "managers.approve" || ti.op === "managers.deny");
}

/** A worker's Ask under `manager`: a deny with the one command its manager runs to allow it. */
function toManager(row: string, cap: Capability, rule: string): PolicyResult {
  const grant = `${agentCli()} grant ${row} ${cap} --reason "why this worker needs it" --risk medium --reversible no`;
  const reason = `claude-manager: ${CAP_NOUN[cap].toLowerCase()} needs your manager's OK. Stop this step and report the exact command and why to your manager. ` +
    `To allow it, the manager runs: ${grant}`;
  return { decision: "deny", row, cap, rule: `to-manager:${rule}`, reason };
}

/**
 * PreToolUse decision for one hook input. No I/O except through `fs`: realpaths for an Edit or Write, else none unless
 * something asks. `default` = no
 * hook output. `notice` names a push, recursive delete or secret access that nothing decided, for the audit log.
 * An owner order, an owner overlay or (workers, protect "manager") their manager's grant lifts an ask, never a deny.
 */
export function decide(input: HookInput, snap: PolicySnapshot, fs: PolicyFs, env: PolicyEnv = {}, now = new Date(), onUnreadable?: OnUnreadable): PolicyResult {
  const row = selectRow(input, snap);
  const main = isMainSession(input);
  const cells: Partial<Record<Capability, Decision>> = Object.hasOwn(snap.matrix, row) ? snap.matrix[row]! : {};
  const guard = snap.protect !== "off";
  const tool = typeof input.tool_name === "string" ? input.tool_name : "";
  const denied = (cap: Capability): PolicyResult => result("deny", cap, `role:${row}.${cap}`);
  const result = (decision: Decision, cap: Capability, rule: string): PolicyResult => ({
    decision, row, cap, rule,
    reason: decision === "default" ? "" : cells[cap]
      ? `claude-manager: ${row} ${VERB[decision]} ${cap} (the owner set this). Only the owner changes it, on the Protection page`
      : `claude-manager: ${CAP_NOUN[cap].toLowerCase()} asks the owner (protection is on). The owner changes it on the Protection page`,
  });
  if (!main && answersApproval_(input, guard, fs)) {
    return { decision: "deny", row, cap: null, rule: "worker:answer-approval", reason: "claude-manager: only your manager's own session answers a permission prompt of its workers or a question of Mouse & keyboard. Stop this step and report it to your manager." };
  }
  if (!main && togglesSleep(input)) {
    return { decision: "deny", row, cap: null, rule: "worker:sleep", reason: "claude-manager: only your manager's own session turns sleep mode on or off. Stop this step and report it to your manager." };
  }
  if (!main && tool === "mcp__cm__owner_question") { // refused, never asked: an ask would put the worker's question before the owner after all
    return { decision: "deny", row, cap: null, rule: "worker:owner-question", reason: "claude-manager: only your manager puts questions to the owner. Stop this step and report the question to your manager." };
  }
  if (!main && tool === "mcp__cm__chat_recall") { // the manager's chat holds the owner's words: not a helper's to read
    return { decision: "deny", row, cap: null, rule: "worker:chat-recall", reason: "claude-manager: only your manager searches its own chat. Stop this step and ask your manager for what you need." };
  }
  if (!main && tool === "mcp__cm__proof_share") { // a card in the owner's chat: the manager looks at a picture before he does
    return { decision: "deny", row, cap: null, rule: "worker:proof", reason: "claude-manager: only your manager shows proof to the owner. Stop this step and report the file paths to your manager." };
  }
  const schedule = scheduleDeny(input, row, main, env); // a schedule is made from the owner's own words, which only the manager hears
  if (schedule) return schedule;
  if (!main && sendsToOwner(input)) return workerChannelDeny(row); // screenshots and texts: the main manager session only
  if (usesOwnerChannel(input, { photo: main })) {
    // Agents and workers alike, every protection level (H2, H3). A worker's file write whose heredoc body only mentions the channel
    // (a doc or code naming /api/feedback) is named for what it is, a shell write: the owner-only text would stop the worker for nothing.
    if (!main && writesByShell(input) && !usesOwnerChannel(input, { photo: main, callsOnly: true })) return workerWriteDeny(row);
    return ownerChannelDeny(row);
  }
  const storeFs = onceRealpath(fs);
  if (editsStore(input, tool, storeFs, isBrainStore) || forgesOwnerRule(input, absDir(input.cwd))) return ownerRuleDeny(row); // agents and workers alike, every protection level (T-1152)
  const kept = editsStore(input, tool, storeFs, isToolStore) ? "store" : editsStore(input, tool, storeFs, isAppConfig) ? "config"
    : editsStore(input, tool, storeFs, isBrowserAnswers) ? "browser" : shellWritesStore(input, absDir(input.cwd));
  if (kept) return storeDeny(row, kept); // the same for the toolbox, the app's config.json (T-1434) and the browser answers (T-2043)
  const conn = connectionGuard(input, row, main, fs, env); // the owner's token list: every protection level, nothing lifts it
  if (conn) return conn;
  const full = fullSuiteDeny(input, row, fs, env); // the owner's rule: the full suite runs only in CI or on their order (test --full)
  if (full) return full;
  const scope = briefScopeDeny(input, row); // the owner's rule: a testing brief names its scope (tests stay on the changed feature)
  if (scope) return scope;
  if (!main && writesByShell(input)) return workerWriteDeny(row); // after the specific guards, so their rule names win
  const toolbox = judgeToolbox(input, main, fs, env); // who may start which tool, every protection level
  if (toolbox && "deny" in toolbox) return { decision: "deny", row, cap: null, rule: toolbox.rule, reason: toolbox.deny };
  let caps: Capability[];
  try {
    caps = touches(input, snap, fs);
    if (row === "toolsmith" || (!main && input.agent_type === "toolsmith")) { // the row is missing while the role is disabled or nothing is compiled
      const never = TOOLSMITH_NEVER.find((c) => caps.includes(c)) ?? (fetchesWeb(input) ? "web" : null);
      if (never) return { decision: "deny", row, cap: never, rule: `role:toolsmith.${never}`, reason: `claude-manager: the toolsmith never uses ${never}: it only writes small tools from what is in the project. Go on without it, or report the need to your manager.` };
    }
    if (toolbox) caps.push(...toolbox.caps); // the tool's declared reach on top of the caller's own shell
  } catch (err) {
    // A broken check decides nothing, except an owner Deny that needs no check.
    const own = SHELL_TOOLS.includes(tool) ? "shell" : tool.startsWith("mcp__") ? "mcp" : TOOL_CAP[tool];
    if (own && cells[own] === "deny") return denied(own);
    throw err;
  }
  const readable = <T>(what: "overlays" | "orders", read: () => T[]): T[] => {
    try {
      return read();
    } catch (err) {
      onUnreadable?.(what, err);
      return [];
    }
  };
  const liftsThis = (o: Overlay) => (managerOf(o) !== null ? !main && snap.protect === "manager" : o.by === OWNER_BY);
  const lift = (cap: Capability): string | null => {
    if (readable("orders", () => orderedCaps(fs, input.session_id, now)).includes(cap)) return main ? "owner-order" : `order-worker:${cap}`;
    const o = readable("overlays", () => activeOverlays(fs, input.session_id, now, snap.delegate)).find((x) => x.row === row && x.cap === cap && liftsThis(x));
    return o ? `overlay:${o.id}` : null;
  };
  let best: PolicyResult | null = null;
  for (const cap of caps) {
    let decision: Decision = cells[cap] ?? (guard && GUARDED_CAPS.includes(cap) ? "ask" : "default");
    let rule = cells[cap] ? `role:${row}.${cap}` : `protect:${cap}`;
    if (cap === "mcp" && decision !== "deny" && main && isCmTool(tool) && inHostManager(input, env.CLAUDE_MANAGER_HOST_SESSION)) [decision, rule] = ["allow", "main:cm-tools"];
    const lifted = decision === "ask" ? lift(cap) : null;
    if (lifted) [decision, rule] = ["allow", lifted];
    if (!best || RANK[decision] > RANK[best.decision]) best = result(decision, cap, rule);
  }
  if (!best) return { decision: "default", row, cap: null, rule: "unknown-tool", reason: "" };
  if (best.decision === "default") {
    const notice = caps.find((c) => c === "push" || c === "delete" || c === "secrets");
    return notice ? { ...best, cap: notice, rule: `notice:${notice}`, notice: true } : best;
  }
  if (guard) best = applyUnattended(best, env); // a scheduled job run has nobody to ask, not even a manager
  if (best.decision === "ask" && !main && snap.protect === "manager" && snap.delegate.caps.includes(best.cap!)) return toManager(row, best.cap!, best.rule);
  return guard ? applySleep(best, sleepView(input, snap, fs, env, now)) : best;
}

/** Parses policy.compiled.json text; throws with the failing field. */
export function parseSnapshot(text: string): PolicySnapshot {
  const s: unknown = JSON.parse(text);
  if (!isRecord(s) || s.version !== 3) throw new Error("policy snapshot: unsupported version");
  if (typeof s.compiledBy !== "string" || typeof s.configSha !== "string") throw new Error("policy snapshot: bad compiledBy/configSha");
  if (s.protect !== "off" && s.protect !== "ask" && s.protect !== "manager") throw new Error("policy snapshot: bad protect");
  if (!isRecord(s.matrix) || !Object.values(s.matrix).every(isRecord)) throw new Error("policy snapshot: bad matrix");
  if (!Array.isArray(s.testCommands) || !s.testCommands.every((t) => typeof t === "string")) throw new Error("policy snapshot: bad testCommands");
  const d = s.delegate;
  if (!isRecord(d) || !Array.isArray(d.caps) || !d.caps.every(isCapability) || typeof d.maxTtlMin !== "number") throw new Error("policy snapshot: bad delegate");
  return { ...s, sleep: parseSleep(s.sleep) } as unknown as PolicySnapshot;
}
