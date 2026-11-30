import { basename } from "node:path";
import { KILLABLE, type ProcClass, type ProcRow } from "../server/machine.types.ts";
import { classify as classifyOrphans, isClaude, type Orphan } from "./orphans.ts";
import type { PsRow } from "./process.scan.ts";

// PLAN/18 §6: pure, first match wins, and any doubt means not killable. The owner's own `claude` sessions (a tty, or a
// live non-init parent) must never land in a KILLABLE class.

/** What classification needs besides the `ps` rows. `records` are state.json managers; `roots` feed the bun-orphan rule. */
export interface ClassifyCtx {
  selfPid: number;
  selfPpid: number;
  hostPid: number | null;
  records: { id: string; pid: number | null; status: string }[];
  dashboards: { pid: number; port: number }[];
  liveBin: string | null;
  now: number;
  /** Checkout and install paths a stray bun must mention to count as ours; none means no bun-orphan rows. */
  roots?: readonly string[];
}

const INIT_PID = 1;
const KB_PER_MB = 1024;
const MS_PER_SEC = 1000;
const MAX_DEPTH = 64;
const MIN_ID_CHARS = 8;
const SHORT_ID_CHARS = 8;
const SUBREAPERS = new Set(["launchd", "systemd", "init"]);
const NO_TTY = new Set(["", "?", "??", "-"]);
const PROG = String.raw`(?:^|[\s\\/])(?:claude-manager|src[\\/]cli\.ts)\s+`;
const HOST_SERVE = new RegExp(`${PROG}host\\s+serve(?:\\s|$)`);
const MCP_SERVE = new RegExp(`${PROG}mcp\\s+serve\\s(?:.*\\s)?--manager[= ]([\\w-]+)`);
const DETACHED_WHY = "Not started by claude-manager. If it's a scheduled job of yours, don't stop it.";

/** `killable: false` holds a KILLABLE class back for this one row (a doubt the class alone can't express). */
type Verdict = { cls: ProcClass; label: string; why: string; managerId?: string | null; killable?: false };
type Parent = "init" | "alive" | "unknown";

const prog = (command: string) => basename(command.split(/\s+/)[0] ?? "") || "?";
const short = (id: string) => id.slice(0, SHORT_ID_CHARS);
const hasTty = (tty: string) => !NO_TTY.has(tty);

/** Everything one pass needs: rows by pid, the validated host pid, the orphan verdicts and the host plus manager pids. */
interface Kit {
  ctx: ClassifyCtx;
  byPid: Map<number, PsRow>;
  hostPid: number | null;
  orphans: Map<number, Orphan>;
  /** Host and manager-claude pids, each with its manager id (null for the host). */
  owners: Map<number, string | null>;
  /** Pids with at least one live (non-zombie) child. */
  parents: Set<number>;
}

/** A liveBin-started command reads as `claude-manager …`, so a renamed live binary still matches. */
function normalize(command: string, liveBin: string | null): string {
  return liveBin && command.startsWith(`${liveBin} `) ? `claude-manager ${command.slice(liveBin.length + 1)}` : command;
}

/** `init` = pid 1 or a subreaper (launchd, systemd, init); `unknown` = not in our listing (another user's, or just exited). */
function parentOf(p: PsRow, byPid: Map<number, PsRow>): Parent {
  if (p.ppid <= INIT_PID) return "init";
  const parent = byPid.get(p.ppid);
  if (!parent) return "unknown";
  return SUBREAPERS.has(prog(parent.command)) ? "init" : "alive";
}

/** Nearest ancestor (parent first) whose pid is in `set`, or null. */
function ancestorIn(p: PsRow, byPid: Map<number, PsRow>, set: { has(pid: number): boolean }): number | null {
  let pid = p.ppid;
  for (let depth = 0; depth < MAX_DEPTH && pid > INIT_PID; depth++) {
    if (set.has(pid)) return pid;
    const next = byPid.get(pid);
    if (!next) return null;
    pid = next.ppid;
  }
  return null;
}

const recordIdIn = (command: string, ctx: ClassifyCtx) => ctx.records.find((r) => r.id.length >= MIN_ID_CHARS && command.includes(r.id))?.id ?? null;

function orphanVerdict(o: Orphan, k: Kit): Verdict {
  if (o.kind === "dashboard") {
    const port = o.port ?? k.ctx.dashboards.find((d) => d.pid === o.pid)?.port ?? null;
    const label = port && !o.port ? `${o.label} :${port}` : o.label;
    return o.status === "leftover"
      ? { cls: "dashboard-leftover", label, why: "a dashboard whose parent is gone" }
      : { cls: "dashboard", label, why: "a dashboard started from a live terminal; stop it there" };
  }
  if (o.kind === "chrome-headless") {
    // A live parent (a test run or an agent of the owner's) may still drive it, however old it is; an unseen parent may too.
    return parentOf(k.byPid.get(o.pid)!, k.byPid) !== "init"
      ? { cls: "chrome-headless", label: o.label, why: "headless Chrome whose parent still runs or can't be seen; stop that instead", killable: false }
      : { cls: "chrome-headless", label: o.label, why: o.qa ? "a QA browser with a temporary profile that a test or an agent left running" : "headless Chrome left by a test or an agent" };
  }
  return { cls: "bun-orphan", label: o.label, why: "a bun process of this checkout whose parent is gone" };
}

/** The claude rules 6, 7, 9 and 10 plus rule 8 for any descendant; null when the row is none of ours to list. */
function claudeVerdict(p: PsRow, c: string, k: Kit): Verdict | null {
  const claude = isClaude(c);
  const parent = parentOf(p, k.byPid);
  if (claude) {
    const own = k.owners.get(p.pid);
    if (own !== undefined) return { cls: "manager", label: own ? `claude · manager ${short(own)}` : "claude · manager", why: "a live manager; stop it from its page", managerId: own };
    const id = recordIdIn(c, k.ctx);
    if (id && parent === "init") return { cls: "manager-leftover", label: `claude · manager ${short(id)}`, why: "its manager record is exited or the host is down", managerId: id };
  }
  const owner = ancestorIn(p, k.byPid, k.owners);
  if (owner !== null) {
    const managerId = k.owners.get(owner) ?? null;
    return { cls: "manager-child", label: prog(c), why: "started by the host or a manager; stop the manager instead", managerId };
  }
  if (!claude) return null;
  if (hasTty(p.tty)) return { cls: "interactive", label: "claude", why: "has a terminal: one of your sessions" };
  if (parent === "alive") return { cls: "interactive", label: "claude", why: "started by a live app (terminal, IDE, desktop): one of your sessions" };
  if (parent === "unknown") return { cls: "interactive", label: "claude", why: "its parent can't be seen, so it is treated as yours" };
  return { cls: "claude-detached", label: "claude", why: DETACHED_WHY };
}

function verdict(p: PsRow, k: Kit): Verdict | null {
  const { ctx } = k;
  const c = normalize(p.command, ctx.liveBin);
  if (p.pid === ctx.selfPid || p.pid === ctx.selfPpid) return { cls: "self", label: prog(c), why: "this dashboard or the process that started it" };
  if (p.stat.startsWith("Z")) return { cls: "zombie", label: `${prog(c).replace(/^[[(](.*)[\])]$/, "$1")} (exited)`, why: `already exited; its parent pid ${p.ppid} must reap it` };
  if (p.pid === k.hostPid) return { cls: "host", label: "claude-manager host", why: "the running host (host.pid)" };
  if (HOST_SERVE.test(c)) return strayVerdict(p, k);
  const mcp = MCP_SERVE.exec(c);
  if (mcp) {
    const managerId = ctx.records.some((r) => r.id === mcp[1]) ? mcp[1]! : null;
    const label = `claude-manager mcp ${short(mcp[1]!)}`;
    return parentOf(p, k.byPid) === "init"
      ? { cls: "mcp-orphan", label, why: "an MCP server whose manager is gone", managerId }
      : { cls: "mcp", label, why: "the MCP server of a running claude", managerId };
  }
  const o = k.orphans.get(p.pid);
  // Started by the host or a manager wins over the orphan rules (a manager's headless Chrome is the manager's).
  if (o && (o.kind !== "chrome-headless" || ancestorIn(p, k.byPid, k.owners) === null)) return orphanVerdict(o, k);
  return claudeVerdict(p, c, k);
}

/**
 * A `host serve` host.pid doesn't name. It may still be the live host (host.pid missing, stale or not yet written) or the
 * host of another CLAUDE_MANAGER_HOME, so it is killable only when host.pid names a live `host serve` (another one), its
 * parent is init and it has no live children.
 */
function strayVerdict(p: PsRow, k: Kit): Verdict {
  const v = { cls: "host-stray", label: "claude-manager host (stray)" } as const;
  if (k.hostPid === null) return { ...v, why: "host.pid is missing or stale, so this may be the running host", killable: false };
  if (parentOf(p, k.byPid) !== "init") return { ...v, why: "a host started from a live process; stop it there", killable: false };
  if (k.parents.has(p.pid)) return { ...v, why: "a host with running children; it may be the live host", killable: false };
  return { ...v, why: "a host that host.pid doesn't name, with no parent or children left" };
}

function kit(rows: readonly PsRow[], ctx: ClassifyCtx): Kit {
  const byPid = new Map(rows.map((r) => [r.pid, r]));
  // A stale host.pid can name a reused pid; only a row that runs `host serve` is the host.
  const h = ctx.hostPid === null ? undefined : byPid.get(ctx.hostPid);
  const hostPid = h && HOST_SERVE.test(normalize(h.command, ctx.liveBin)) ? h.pid : null;
  const recordByPid = new Map(ctx.records.flatMap((r) => (r.status !== "exited" && r.pid !== null ? [[r.pid, r.id] as const] : [])));
  const { orphans } = classifyOrphans(rows, { selfPid: ctx.selfPid, selfPpid: ctx.selfPpid, roots: ctx.roots ?? [] });
  const owners = new Map<number, string | null>(hostPid === null ? [] : [[hostPid, null]]);
  const hostSet = new Set(owners.keys());
  for (const r of rows) {
    if (r.pid === ctx.selfPid || r.pid === ctx.selfPpid || r.pid === hostPid || r.stat.startsWith("Z") || !isClaude(normalize(r.command, ctx.liveBin))) continue;
    const id = recordByPid.get(r.pid);
    if (id !== undefined || ancestorIn(r, byPid, hostSet) !== null) owners.set(r.pid, id ?? recordIdIn(r.command, ctx));
  }
  const parents = new Set(rows.filter((r) => !r.stat.startsWith("Z")).map((r) => r.ppid));
  return { ctx, byPid, hostPid, orphans: new Map(orphans.map((x) => [x.pid, x])), owners, parents };
}

/** Classifies `ps` rows (PLAN/18 §6) into rows to show, biggest first; rows that aren't ours or Claude's are left out. Pure. */
export function classifyProcesses(rows: PsRow[], ctx: ClassifyCtx): ProcRow[] {
  const k = kit(rows, ctx);
  const out: ProcRow[] = [];
  for (const p of rows) {
    const v = verdict(p, k);
    if (!v) continue;
    out.push({
      pid: p.pid, ppid: p.ppid, cls: v.cls, label: v.label, rssMb: Math.round(p.rssKb / KB_PER_MB), cpu: p.cpu, ageSec: p.ageSec,
      startedAt: new Date(ctx.now - p.ageSec * MS_PER_SEC).toISOString(), managerId: v.managerId ?? null, tty: hasTty(p.tty),
      killable: KILLABLE.includes(v.cls) && v.killable !== false, why: v.why,
    });
  }
  return out.sort((a, b) => b.rssMb - a.rssMb || a.pid - b.pid);
}
