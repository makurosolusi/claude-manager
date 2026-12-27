import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { maskText } from "../claude/secret.mask.ts";
import { appendAudit } from "../commands/hook.audit.ts";
import { policyAuditFilePath } from "../policy/policy.paths.ts";
import {
  DRIVE_KEYS, DRIVE_MAX_PER_MIN, DRIVE_MIN_GAP_MS, DRIVE_OPS,DRIVE_PLAN_MAX, DRIVE_SCROLL, DRIVE_TYPE_MAX, driveHostWaitMs,
  type DriveArgs, type DriveOp, type DriveResult, type DriveSnapshot, type DriveStep, type DriveVerbs,
} from "./drive.types.ts";
import type { HostEvent } from "./host.event.types.ts";
import { personName } from "./manager.people.ts";
import { CliError } from "../cli.error.ts";
import { centralOnlyRefusal } from "./central.rules.ts";
import type { ManagerRecord } from "./manager.record.ts";

/** The 409 (with the "ask Central" hint) for a manager that may not drive or show now: a Central exists and it is not the caller. Else null. */
export function centralOnly(managerId: string | null | undefined, list: (() => readonly ManagerRecord[]) | undefined, verb: string): CliError | null {
  const refusal = list ? centralOnlyRefusal(managerId, list()) : null;
  return refusal ? new CliError(`${verb}: ${refusal}`, 1, "conflict") : null;
}

// `ui.drive` (T-838): a manager drives the owner's open dashboard tab. The host checks the args and the per-manager limits,
// emits a `drive` event (the dashboard server sends it to one owner tab), and waits for that tab's `ui.drive.done`.
// Every op, refusals included, leaves one audit line. Plan: docs/plans/manager-drives-dashboard-t838.md


/** A dashboard hash route: lower-case segments only, so never an external URL (the same rule as `ui.show`). */
const PATH_RE = /^\/[a-z0-9/_-]*$/;
const PATH_MAX = 200;
const TARGET_MAX = 120;
const VALUE_MAX = 200;
const LABEL_MAX = 120;
const DETAIL_MAX = 120;
const MINUTE_MS = 60_000;
const CTRL_RE = /[\u0000-\u001f\u007f]/;
/** Typed text may hold tabs and new lines, no other control characters. */
const TYPE_CTRL_RE = /[\u0000-\u0008\u000b-\u001f\u007f]/;
const TEXT_MAX = 200;
const CELL_MAX = 60;

export interface DriveDeps {
  emit: (e: HostEvent) => void;
  /** How many dashboard servers hold the host-wide feed; with none no tab can answer. */
  tabs: () => number;
  nameOf: (managerId: string) => string | undefined;
  /** The managers, for the Central-only rule (T-854): while a Central exists only it drives. Unset = no rule. */
  list?: () => readonly ManagerRecord[];
  now?: () => number;
  /** One audit line; returns an error text or null. Defaults to the policy audit file. */
  audit?: (line: DriveAuditLine) => string | null;
  timeoutMs?: number;
  log?: (msg: string) => void;
}

/** `note`: what was done without its content, e.g. "typed 12 chars" (never the typed text) or a plan's step outcomes. */
export interface DriveAuditLine { managerId: string | null; op: string; route: string; ref: string; outcome: string; note?: string }

const mask = (s: string) => maskText(s, { prose: true }).text;
const oneLine = (s: string) => s.replace(/\s+/g, " ").trim();
const fail = (error: NonNullable<DriveResult["error"]>, detail?: string): DriveResult => ({ ok: false, error, ...(detail ? { detail } : {}) });

/** Writes one drive audit line to the policy audit file (pattern of apps.quit.audit.ts). */
export function auditDrive(l: DriveAuditLine, now = new Date()): string | null {
  try {
    mkdirSync(dirname(policyAuditFilePath()), { recursive: true });
  } catch (err) {
    return `audit append failed (${(err as NodeJS.ErrnoException).code ?? (err as Error).name})`;
  }
  return appendAudit({
    ts: now.toISOString(), session_id: l.managerId, agent_id: null, role: l.managerId ? "manager" : "owner", tool: "claude-manager", cap: "dashboard",
    decision: l.outcome === "refused" ? "deny" : "allow", rule: `drive:${l.op}`, mode: null,
    detail: { command: `${l.route} ${l.ref} ${l.outcome}${l.note ? ` ${l.note}` : ""}`.slice(0, DETAIL_MAX) },
  });
}

/** Checks the args for their op; returns the clean args (no managerId) or a bad-args reason. */
export function driveArgs(a: Partial<Record<keyof DriveArgs, unknown>>): { args: Omit<DriveArgs, "managerId"> } | { error: string } {
  const r = stepArgs(a);
  if ("error" in r || r.args.op !== "plan") return r;
  const steps = a.steps;
  if (!Array.isArray(steps) || steps.length === 0 || steps.length > DRIVE_PLAN_MAX) return { error: `steps must be a list of 1 to ${DRIVE_PLAN_MAX} ops` };
  const out: DriveStep[] = [];
  for (const [i, s] of steps.entries()) {
    const step = s && typeof s === "object" ? (s as Partial<Record<keyof DriveArgs, unknown>>) : {};
    if (step.op === "plan" || step.steps !== undefined) return { error: `step ${i + 1}: a plan step cannot be a plan` };
    const c = stepArgs(step);
    if ("error" in c) return { error: `step ${i + 1}: ${c.error}` };
    out.push(c.args);
  }
  return { args: { ...r.args, steps: out } };
}

/** One op's own fields (a plan's steps are checked by driveArgs). */
function stepArgs(a: Partial<Record<keyof DriveArgs, unknown>>): { args: Omit<DriveArgs, "managerId"> } | { error: string } {
  const op = a.op;
  if (typeof op !== "string" || !(DRIVE_OPS as readonly string[]).includes(op)) return { error: `op must be one of ${DRIVE_OPS.join(", ")}` };
  const out: Omit<DriveArgs, "managerId"> = { op: op as DriveOp };
  const needTarget = op === "point" || op === "open" || op === "click" || op === "set" || op === "type";
  if (op === "go" || a.path !== undefined) {
    const p = a.path;
    if (typeof p !== "string" || p.length > PATH_MAX || !PATH_RE.test(p) || p.startsWith("//")) return { error: `path must be a dashboard route like /settings/voice (lower-case letters, digits, / _ -; at most ${PATH_MAX} characters)` };
    out.path = p;
  }
  if (needTarget || a.target !== undefined) {
    const t = typeof a.target === "string" ? oneLine(a.target) : "";
    if (!t || t.length > TARGET_MAX || CTRL_RE.test(t)) return { error: `target must be a ref from the snapshot (a spot id or role:Label, 1 to ${TARGET_MAX} characters)` };
    out.target = t;
  }
  if (op === "type") {
    const v = a.value;
    if (typeof v !== "string" || v.length > DRIVE_TYPE_MAX || TYPE_CTRL_RE.test(v)) return { error: `value must be the text to type, at most ${DRIVE_TYPE_MAX} characters (new lines allowed)` };
    out.value = v;
  } else if (op === "set" || a.value !== undefined) {
    const v = a.value;
    if (typeof v !== "boolean" && (typeof v !== "string" || v.length > VALUE_MAX || CTRL_RE.test(v))) return { error: `value must be true, false or a choice of at most ${VALUE_MAX} characters` };
    out.value = v;
  }
  if (a.submit !== undefined) {
    if (op !== "type" || typeof a.submit !== "boolean") return { error: "submit goes with type only: true to press Enter after the text" };
    out.submit = a.submit;
  }
  if (op === "key" || a.key !== undefined) {
    if (op !== "key" || typeof a.key !== "string" || !(DRIVE_KEYS as readonly string[]).includes(a.key)) return { error: `key goes with the key op only and must be one of ${DRIVE_KEYS.join(", ")}` };
    out.key = a.key as DriveArgs["key"];
  }
  if (op === "scroll" || a.dir !== undefined) {
    if (typeof a.dir !== "string" || !(DRIVE_SCROLL as readonly string[]).includes(a.dir)) return { error: `dir must be one of ${DRIVE_SCROLL.join(", ")}` };
    out.dir = a.dir as DriveArgs["dir"];
  }
  if (a.label !== undefined) {
    const l = typeof a.label === "string" ? oneLine(a.label) : "";
    if (!l || l.length > LABEL_MAX) return { error: `label must be 1 to ${LABEL_MAX} characters` };
    out.label = mask(l);
  }
  if (a.text !== undefined) {
    const t = typeof a.text === "string" ? oneLine(a.text) : "";
    if (op !== "point" || !t || t.length > TEXT_MAX) return { error: `text goes with point only: the words to highlight, 1 to ${TEXT_MAX} characters` };
    out.text = t;
  }
  if (a.cell !== undefined) {
    const c = a.cell as Partial<Record<"row" | "col", unknown>> | null;
    const row = typeof c?.row === "string" ? oneLine(c.row) : "";
    const col = typeof c?.col === "string" ? oneLine(c.col) : "";
    if (op !== "point" || !row || !col || row.length > CELL_MAX || col.length > CELL_MAX) return { error: `cell goes with point only: {row: a row label, col: a column header}, each 1 to ${CELL_MAX} characters` };
    out.cell = { row, col };
  }
  return { args: out };
}

/** Masks every text the tab sent back before it reaches the manager. */
export function maskResult(r: DriveResult): DriveResult {
  const s: DriveSnapshot | undefined = r.snapshot;
  return {
    ...r,
    ...(r.done !== undefined ? { done: mask(String(r.done)) } : {}),
    ...(r.detail !== undefined ? { detail: mask(String(r.detail)) } : {}),
    ...(r.steps ? { steps: r.steps.map((x) => ({ ...x, ...(x.done !== undefined ? { done: mask(String(x.done)) } : {}), ...(x.detail !== undefined ? { detail: mask(String(x.detail)) } : {}) })) } : {}),
    ...(s ? { snapshot: { ...s, title: mask(String(s.title ?? "")), dialogs: (s.dialogs ?? []).map((x) => mask(String(x))), items: (s.items ?? []).map((i) => ({ ...i, label: mask(String(i.label ?? "")) })) } } : {}),
  };
}

/** The `ui.drive` and `ui.drive.done` handlers. */
export function driveVerbs(d: DriveDeps) {
  const now = d.now ?? Date.now;
  const audit = d.audit ?? ((l: DriveAuditLine) => auditDrive(l));
  const pending = new Map<string, (r: DriveResult) => void>();
  const inFlight = new Set<string>();
  const lastAt = new Map<string, number>();
  const recent = new Map<string, number[]>();

  const record = (managerId: string | null, op: string, args: Partial<DriveArgs>, r: DriveResult) => {
    const route = r.snapshot?.route ?? args.path ?? "-";
    const ref = args.target ? mask(args.target).replace(/\s+/g, "_") : "-";
    const note = op === "type" && typeof args.value === "string" ? `typed ${args.value.length} chars${args.submit ? " + Enter" : ""}`
      : op === "key" && args.key ? `pressed ${args.key}`
      : op === "plan" ? `${args.steps?.length ?? 0} steps${r.steps?.length ? `: ${r.steps.map((s) => `${s.op}:${s.ok ? "ok" : (s.error ?? "error")}`).join(",")}` : ""}` : undefined;
    const err = audit({ managerId, op: (DRIVE_OPS as readonly string[]).includes(op) ? op : "-", route: mask(String(route)).slice(0, 60), ref: ref.slice(0, 60), outcome: r.ok ? "ok" : (r.error ?? "error"), ...(note ? { note } : {}) });
    if (err) d.log?.(`ui.drive: ${err}`);
  };

  return {
    "ui.drive": async (raw: DriveVerbs["ui.drive"]["args"]): Promise<DriveResult> => {
      const managerId = typeof raw?.managerId === "string" && raw.managerId ? raw.managerId : null;
      const key = managerId ?? "cli";
      const checked = driveArgs(raw ?? {});
      const op = typeof raw?.op === "string" ? raw.op : "-";
      const refuse = (r: DriveResult) => (record(managerId, op, "args" in checked ? checked.args : {}, r), r);
      const notCentral = centralOnly(managerId, d.list, "ui.drive");
      if (notCentral) {
        refuse(fail("refused", "Central only"));
        throw notCentral;
      }
      if ("error" in checked) return refuse(fail("bad-args", checked.error));
      const args = checked.args;
      if (inFlight.has(key)) return refuse(fail("busy", "one drive op at a time; wait for the last one to finish"));
      const at = now();
      const window = (recent.get(key) ?? []).filter((t) => at - t < MINUTE_MS);
      // A plan counts as its steps.
      const count = args.steps?.length ?? 1;
      if (window.length + count > DRIVE_MAX_PER_MIN) return refuse(fail("busy", `at most ${DRIVE_MAX_PER_MIN} drive ops a minute; wait a moment`));
      const gap = (lastAt.get(key) ?? -Infinity) + DRIVE_MIN_GAP_MS - at;
      if (args.op !== "look" && gap > 0) return refuse(fail("busy", `ops at least ${DRIVE_MIN_GAP_MS} ms apart; try again in ${Math.ceil(gap)} ms`));
      if (!d.tabs()) return refuse(fail("no-tab", "no dashboard is open; give the owner the address from open_link"));
      recent.set(key, [...window, ...Array<number>(count).fill(at)]);
      const timeoutMs = d.timeoutMs ?? driveHostWaitMs(args);
      lastAt.set(key, at);
      inFlight.add(key);
      const id = crypto.randomUUID();
      const by = personName((managerId && d.nameOf(managerId)) || "") || "A manager";
      let timer: ReturnType<typeof setTimeout> | undefined;
      const result = await new Promise<DriveResult>((resolve) => {
        pending.set(id, resolve);
        timer = setTimeout(() => resolve(fail("timeout", `the dashboard did not answer within ${timeoutMs / 1000} s`)), timeoutMs);
        d.emit({ type: "drive", id, by, ...(managerId ? { managerId } : {}), at, args });
      }).finally(() => {
        clearTimeout(timer);
        pending.delete(id);
        inFlight.delete(key);
      });
      const masked = maskResult(result);
      record(managerId, args.op, args, masked);
      return masked;
    },
    /** The dashboard server reports the tab's answer. A late or unknown id is ignored: the op already timed out. */
    "ui.drive.done": (a: DriveVerbs["ui.drive.done"]["args"]): DriveVerbs["ui.drive.done"]["result"] => {
      const resolve = typeof a?.id === "string" ? pending.get(a.id) : undefined;
      if (resolve && a.result && typeof a.result === "object" && typeof a.result.ok === "boolean") resolve(a.result);
      return { ok: true };
    },
  };
}
