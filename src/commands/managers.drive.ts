import { CliError } from "../cli.error.ts";
import { callerOf, withOwnerYes } from "../control/control.caller.ts";
import { localApi } from "../control/control.call.ts";
import { type CliDeps, parseOp, runOpCli } from "../control/control.cli.ts";
import { runOp } from "../control/control.run.ts";
import type { Api } from "../control/control.types.ts";
import { findOp } from "../control/ops.catalog.ts";
import { openDb } from "../db/db.schema.ts";
import type { UiMessage } from "../managers/transcript.read.ts";
import type { PeerIdentity } from "../control/peer.identity.ts";
import { hostManagerIdentity } from "../host/manager.label.self.ts";

// `managers message --wait`, `managers wait` and `managers reply`: drive a manager from a script or over SSH, through the
// same dashboard routes `managers show` and the transcript page use (no new host protocol; the status is polled).

/** Verbs of this file, for the group dispatcher and the usage text. */
export const DRIVE_VERBS = ["wait", "reply"] as const;

export interface DriveDeps extends CliDeps {
  /** Milliseconds between status reads. */
  pollMs?: number;
  /** How long a manager that never showed work may sit in an end state before the wait gives up waiting for the turn to start. */
  graceMs?: number;
  /** Who a host manager is (a JSON reply's `from`); defaults to its record in the host state file. */
  identity?: (managerId: string) => PeerIdentity | null;
}

export const DRIVE_USAGE = `  managers message <id> --text <text> --wait [--timeout <duration>] [--json]
      Send, wait until that turn ends, print the manager's final text of it
  managers wait <id> [--until idle] [--timeout <duration>] [--json]
      Block until the manager is idle (or suspended, exited, stuck)
  managers reply <id> [--json]
      Print the last assistant message that has text (tool-only messages are skipped)`;

const POLL_MS = 1500;
const GRACE_MS = 15_000;
const DEFAULT_TIMEOUT = "30m";
const PAGE = 50;
const MAX_PAGES = 5;
const UNIT_MS = { s: 1000, m: 60_000, h: 3_600_000 } as const;
/** Statuses where the manager is not running a turn (`needs_you` and `starting` are not: they wait on an approval or a launch). */
const END = new Set(["waiting", "suspended", "exited", "stuck"]);
const EXIT_USAGE = 2;

const usageError = (verb: string, problem: string) => new CliError(`managers ${verb}: ${problem}\nUsage:\n${DRIVE_USAGE}`, EXIT_USAGE);

/** "30m", "90s", "2h" (a bare number is seconds) as milliseconds. */
export function parseTimeout(text: string, verb: string): number {
  const m = /^(\d{1,6})([smh]?)$/.exec(text.trim().toLowerCase());
  if (!m || Number(m[1]) < 1) throw usageError(verb, `--timeout expects a duration such as 90s, 30m or 2h; got ${JSON.stringify(text)}`);
  return Number(m[1]) * UNIT_MS[(m[2] || "s") as keyof typeof UNIT_MS];
}

/** Takes `--wait`, `--timeout <v>` and `--until <v>` out of `args`; the rest goes to the normal parser. */
function takeFlags(args: string[], verb: string): { rest: string[]; wait: boolean; timeout: string | undefined; until: string | undefined } {
  const rest: string[] = [];
  const out = { wait: false, timeout: undefined as string | undefined, until: undefined as string | undefined };
  for (let i = 0; i < args.length; i++) {
    const a = args[i]!;
    const [name, inline] = a.startsWith("--") ? a.split(/=(.*)/s) : [a];
    if (name === "--wait") out.wait = true;
    else if (name === "--timeout" || name === "--until") {
      const v = inline ?? args[i + 1];
      if (v === undefined || (inline === undefined && v.startsWith("--"))) throw usageError(verb, `${name} needs a value`);
      if (inline === undefined) i++;
      out[name.slice(2) as "timeout" | "until"] = v;
    }
    else rest.push(a);
  }
  return { rest, ...out };
}

async function get<T>(api: Api, path: string, what: string, allow404 = false): Promise<T | null> {
  const r = await api("GET", path);
  if (allow404 && r.status === 404) return null;
  if (r.status < 200 || r.status >= 300) {
    const b = r.body as { error?: string; action?: string } | null;
    throw new CliError(`${what}: ${b?.error ?? `GET ${path} answered ${r.status}`}${b?.action === "start-host" ? "\nStart it with: claude-manager host start" : ""}`);
  }
  return r.body as T;
}

const idPath = (id: string) => `/api/managers/${encodeURIComponent(id)}`;
/** A turn failure as the host records it on the manager (`ManagerRecord.lastError`). */
interface TurnFailure { class: string; message: string; at: string; retrying?: boolean }

async function statusOf(api: Api, id: string): Promise<{ status: string; failed: TurnFailure | null }> {
  const body = await get<{ manager?: { status?: string; lastTurnOk?: boolean; lastError?: TurnFailure } }>(api, idPath(id), `managers status ${id}`);
  const status = body?.manager?.status;
  if (!status) throw new CliError(`managers status ${id}: the host did not report a status; is it running? Start it with: claude-manager host start`, 1, "conflict");
  const m = body!.manager!;
  return { status, failed: m.lastTurnOk === false && m.lastError ? m.lastError : null };
}

/** The newest transcript page (oldest first); none when the manager has no transcript yet. */
async function page(api: Api, id: string, before?: number): Promise<{ items: UiMessage[]; before: number | null }> {
  const q = `limit=${PAGE}${before === undefined ? "" : `&before=${before}`}`;
  return (await get<{ items: UiMessage[]; before: number | null }>(api, `${idPath(id)}/transcript?${q}`, `managers transcript ${id}`, true)) ?? { items: [], before: null };
}

const hasText = (m: UiMessage) => m.role === "assistant" && m.text.trim() !== "";

/** The last assistant message with text, reading back up to MAX_PAGES pages; null when there is none. */
async function lastReply(api: Api, id: string): Promise<UiMessage | null> {
  let before: number | undefined;
  for (let n = 0; n < MAX_PAGES; n++) {
    const p = await page(api, id, before);
    const hit = p.items.findLast(hasText);
    if (hit || p.before === null) return hit ?? null;
    before = p.before;
  }
  return null;
}

/** Messages written after `baseline` (an id seen before the send); all of them when it is not on the page any more. */
const after = (items: UiMessage[], baseline: string | null): UiMessage[] => {
  const i = baseline === null ? -1 : items.findIndex((m) => m.id === baseline);
  return items.slice(i + 1);
};

interface Settled { status: string; text: string; turnEndedAt: string }

/**
 * Polls until the manager is in an end state. With `baseline` (a send just happened) the turn must have started first:
 * the host flips `waiting` to `working` a moment after the send, so an end state alone proves nothing. Started = the manager
 * showed work, or an assistant message newer than the baseline exists. After a send, a settled turn with no new assistant
 * text is waited on for `graceMs` more (the transcript may lag), then refused: an empty reply never counts as success.
 */
async function settle(api: Api, id: string, o: { verb: string; timeoutMs: number; pollMs: number; graceMs: number; baseline?: string | null }): Promise<Settled> {
  const t0 = Date.now();
  const sendMode = o.baseline !== undefined;
  let started = !sendMode;
  let endedAt: number | null = null;
  for (;;) {
    const { status, failed } = await statusOf(api, id);
    // The turn sent here failed and the host is not running it again (a switch in progress sets `retrying`): say so now.
    if (sendMode && failed && !failed.retrying && Date.parse(failed.at) >= t0) {
      throw new CliError(`managers ${o.verb} ${id}: the turn failed (${failed.class}): ${failed.message}`, 1, "conflict");
    }
    const fresh = sendMode ? after((await page(api, id)).items, o.baseline!) : [];
    if (!END.has(status) || fresh.some((m) => m.role === "assistant")) started = true;
    const elapsed = Date.now() - t0;
    const reply = sendMode ? fresh.findLast(hasText) : undefined;
    if (END.has(status) && reply) return { status, text: reply.text, turnEndedAt: reply.ts ?? new Date().toISOString() };
    if (END.has(status) && !sendMode) return { status, text: "", turnEndedAt: new Date().toISOString() };
    if (END.has(status) && started) endedAt ??= Date.now();
    if (END.has(status) && (endedAt === null ? elapsed >= o.graceMs : Date.now() - endedAt >= o.graceMs)) {
      throw new CliError(`managers ${o.verb} ${id}: the manager finished its turn but no reply text was seen; try: claude-manager managers reply ${id}`);
    }
    if (elapsed >= o.timeoutMs) {
      const approval = status === "needs_you" ? `\nAn approval is pending: answer it in the dashboard (Needs you inbox), a terminal prompt or on your phone, then run: claude-manager managers wait ${id}` : "";
      throw new CliError(`managers ${o.verb} ${id}: still ${status} after ${Math.round(o.timeoutMs / 1000)}s; the manager keeps working.${approval}\nFetch the reply later with: claude-manager managers reply ${id}  (or block again: claude-manager managers wait ${id})`);
    }
    await Bun.sleep(o.pollMs);
  }
}

/** Runs `managers message --wait`, `managers wait` or `managers reply`; returns the exit code. */
export async function runDrive(verb: "message" | "wait" | "reply", args: string[], deps: DriveDeps = {}): Promise<number> {
  const out = deps.out ?? ((t: string) => void console.log(t));
  const { rest, wait, timeout, until } = takeFlags(args, verb);
  const json = rest.includes("--json");
  const timing = { timeoutMs: parseTimeout(timeout ?? DEFAULT_TIMEOUT, verb), pollMs: deps.pollMs ?? POLL_MS, graceMs: deps.graceMs ?? GRACE_MS };
  const print = (plain: string, data: Record<string, unknown>) => out(json ? JSON.stringify({ ok: true, ...data }) : plain);
  // A JSON reply names the manager that wrote it (label, machine, project), so another machine reading it over ssh can show who.
  const replyFrom = (id: string) => { const from = (deps.identity ?? ((m: string) => hostManagerIdentity(m, `managers ${verb}`)))(id); return from ? { from } : {}; };
  if (until !== undefined && (verb !== "wait" || until !== "idle")) throw usageError(verb, `--until accepts only "idle", on managers wait`);
  if (wait && verb !== "message") throw usageError(verb, "--wait belongs to managers message");

  const caller = callerOf(deps.env);
  const db = openDb();
  try {
    const api = localApi(db, caller.by, caller);
    if (verb === "reply" || verb === "wait") {
      const flags = rest.filter((a) => a !== "--json");
      if (flags.length !== 1 || flags[0]!.startsWith("--")) throw usageError(verb, "expected <id> [--json]");
      const id = flags[0]!;
      if (verb === "reply") {
        const m = await lastReply(api, id);
        if (!m) throw new CliError(`managers reply ${id}: no assistant message with text yet`, 1, "not_found");
        print(m.text, { id, text: m.text, ts: m.ts, ...(json ? replyFrom(id) : {}) });
        return 0;
      }
      const s = await settle(api, id, { verb, ...timing });
      print(`${id.slice(0, 8)} ${s.status}`, { id, status: s.status, turnEndedAt: s.turnEndedAt });
      return 0;
    }
    // message --wait: the normal send, then the turn it started.
    const op = findOp("managers.message")!;
    const { values, dryRun } = parseOp(op, rest);
    if (!wait || dryRun) return await runOpCli(op, rest, deps);
    const id = String(values.id);
    const baseline = (await page(api, id)).items.at(-1)?.id ?? null;
    await withOwnerYes(caller, deps.ask, () => runOp(op, values, { db, caller, ensure: deps.ensure }));
    const s = await settle(api, id, { verb, ...timing, baseline });
    print(s.text, { id, status: s.status, text: s.text, turnEndedAt: s.turnEndedAt, ...(json ? replyFrom(id) : {}) });
    return 0;
  } finally {
    db.close();
  }
}
