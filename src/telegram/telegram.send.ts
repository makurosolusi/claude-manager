import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { CliError } from "../cli.error.ts";
import { appendAudit, safe } from "../commands/hook.audit.ts";
import type { HostHandler, HostHandlers } from "../host/host.socket.ts";
import { machineName } from "../host/manager.label.ts";
import { policyAuditFilePath } from "../policy/policy.paths.ts";
import { sha256 } from "../storage/json.file.ts";
import type { ManagerRecord } from "../host/host.types.ts";
import { milestoneText, type PushResult } from "./telegram.milestone.ts";
import { senderHeader } from "./telegram.sender.ts";
import type { Clock } from "./telegram.types.ts";
import type { TelegramSendVerbs } from "./telegram.verbs.types.ts";

// A short text to the owner's linked Telegram (`telegram.send`): a test, a result. It goes out with the same
// "machine · project" header as a milestone, through the Telegram outbox (telegram.db), so a restart does not lose it.
// Main manager sessions only (the policy hook denies workers, policy.telegram.photo.ts); the owner keeps the token, the
// pairing and the settings. At most TEXTS_PER_HOUR texts an hour, the same text once per TEXT_DEDUPE_MS. The log and the
// audit hold the length, never the text.

/** Texts accepted per rolling hour on this machine. */
export const TEXTS_PER_HOUR = 20;
/** The same text is sent once per this rolling window, counted from its last accepted send. */
export const TEXT_DEDUPE_MS = 10 * 60_000;
const HOUR_MS = 3_600_000;
const HASH_LEN = 16;
const TOO_MANY = 429;
const FORBIDDEN = 403;
/** Longest text taken (raw, before masking): with the header it stays well under Telegram's 4096. */
export const SEND_TEXT_MAX = 3500;
/** What a manager says when the channel is not linked: the owner's next step. */
export const NOT_LINKED_NEXT = "Telegram is not linked here, so nothing was sent. The owner links it in Settings › Telegram (on a remote machine it goes through `claude-manager nodes report --kind done --title <t> --telegram \"<text>\"`).";

export interface SendDeps {
  /** The owner channel is set up here (token, switched on, paired). */
  sendable: () => boolean;
  /** Queues the message in the Telegram outbox under `dedupe`; "central": kept for the next bundle (telegram.gate.ts). */
  push: (text: string, dedupe: string, managerId?: string) => PushResult | "central";
  /** A text of this manager would be kept for Central now, not sent. Default: it would. */
  keeps?: (managerId: string) => boolean;
  /** Masks secrets (the same masker as captions). */
  redact: (text: string) => string;
  now: Clock;
  log: (line: string) => void;
  /** This host's managers: only one of them may text the owner. */
  managers: () => ManagerRecord[];
  /** The persisted window (telegram.db `textSends`), so a restart keeps the limits. Default: in memory. */
  state?: { load: () => string | null; save: (value: string) => void };
  /** Default: this computer's node or host name. test-only override. */
  machine?: () => string;
  /** Default: one line in the policy audit file. test-only override. */
  audit?: (managerId: string, length: number, status: string) => void;
}

/** One audit line per send: who (the session id), the rule and the outcome; never the text. */
function auditSend(managerId: string, length: number, status: string): void {
  try {
    mkdirSync(dirname(policyAuditFilePath()), { recursive: true });
  } catch (err) {
    process.stderr.write(`telegram: send audit not written (${(err as Error).message})\n`);
    return;
  }
  const failed = appendAudit({
    ts: new Date().toISOString(), session_id: safe(managerId), agent_id: null, role: "manager", tool: "claude-manager", cap: null,
    decision: "allow", rule: `telegram-send:${status}`, mode: null, detail: { command: `telegram send (${length} chars)` },
  });
  if (failed) process.stderr.write(`telegram: send audit not written (${failed})\n`);
}

/** What survives a restart: when each text (by hash) was last accepted, which were only kept for Central, and when the texts of the last hour were. */
interface Window { last: Record<string, number>; kept: Record<string, number>; recent: number[] }

function readWindow(raw: string | null, now: number): Window {
  let j: Partial<Window> = {};
  try {
    j = raw ? (JSON.parse(raw) as Partial<Window>) : {};
  } catch {
    j = {}; // a damaged value only forgets the limits; the next accepted text writes it again
  }
  const live = (at: unknown, span: number): at is number => typeof at === "number" && now - at < span;
  const recentHashes = (m: Record<string, number> | undefined) => Object.fromEntries(Object.entries(m ?? {}).filter(([, at]) => live(at, TEXT_DEDUPE_MS)));
  return {
    last: recentHashes(j.last),
    kept: recentHashes(j.kept),
    recent: (Array.isArray(j.recent) ? j.recent : []).filter((at) => live(at, HOUR_MS)),
  };
}

/**
 * The `telegram.send` verb. Errors: 400 empty or over-long text, 403 a sender that is not a manager of this host, 429 over
 * the hourly limit; not linked and a repeat are answers, not errors.
 */
export function createTextSend(d: SendDeps): { handlers: HostHandlers } {
  let memory: string | null = null;
  const state = d.state ?? { load: () => memory, save: (v: string) => void (memory = v) };
  const audit = d.audit ?? auditSend;

  const send: HostHandler<"telegram.send"> = (a) => {
    const managerId = typeof a?.managerId === "string" ? a.managerId : "";
    const sender = d.managers().find((m) => m.id === managerId || m.sessionId === managerId);
    if (!managerId || !sender) {
      throw new CliError("only a manager chat of this host may text the owner", FORBIDDEN, "invalid", "not-a-manager");
    }
    if (typeof a.text !== "string") throw new CliError("telegram send: text must be text", 1, "invalid");
    if (a.text.length > SEND_TEXT_MAX) throw new CliError(`telegram send: the text is ${a.text.length} characters; the limit is ${SEND_TEXT_MAX}. Send a shorter one.`, 1, "invalid");
    const text = d.redact(a.text).trim();
    if (!text) throw new CliError("telegram send: the text is empty", 1, "invalid");
    if (!d.sendable()) return { status: "not-linked", next: NOT_LINKED_NEXT };
    const now = d.now();
    const win = readWindow(state.load(), now);
    const hash = sha256(text.replace(/\s+/g, " ").toLowerCase()).slice(0, HASH_LEN);
    // Queued or sent within TEXT_DEDUPE_MS: not sent again, no allowance used. One only kept for Central goes out once it may.
    if (hash in win.last && !(hash in win.kept && d.keeps?.(sender.id) === false)) return { status: "duplicate" };
    if (win.recent.length >= TEXTS_PER_HOUR) throw new CliError(`at most ${TEXTS_PER_HOUR} texts an hour to the owner; try again later`, TOO_MANY, "conflict", "rate-limited");
    const header = senderHeader({ machine: (d.machine ?? machineName)(), managerId, cwd: typeof a.cwd === "string" ? a.cwd : null }, d.log);
    // One outbox key per accepted text (its time): the rolling window above decides what is a repeat, not the outbox.
    const pushed = d.push(milestoneText(header, [text]), `send:${hash}:${now}`, sender.id);
    if (pushed === "refused") throw new CliError("the owner's Telegram settings do not take this message now; nothing was sent", 1, "conflict");
    const status = pushed === "central" ? "to-central" : pushed;
    const { [hash]: _, ...kept } = win.kept;
    if (status !== "duplicate") state.save(JSON.stringify({ last: { ...win.last, [hash]: now }, kept: status === "to-central" ? { ...kept, [hash]: now } : kept, recent: [...win.recent, now] }));
    d.log(`telegram: ${status === "queued" ? "text sent" : status === "to-central" ? "text kept for Central" : "repeated text not sent"} for manager ${managerId.slice(0, 8)} (${text.length} chars)`);
    audit(managerId, text.length, status);
    return { status };
  };

  const handlers: { [V in keyof TelegramSendVerbs]: HostHandler<V> } = { "telegram.send": send };
  return { handlers: handlers as HostHandlers };
}
