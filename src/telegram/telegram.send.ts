import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { CliError } from "../cli.error.ts";
import { appendAudit, safe } from "../commands/hook.audit.ts";
import type { HostHandler, HostHandlers } from "../host/host.socket.ts";
import { machineName } from "../host/manager.label.ts";
import { policyAuditFilePath } from "../policy/policy.paths.ts";
import { sha256 } from "../storage/json.file.ts";
import { milestoneText, ownerText, type PushResult } from "./telegram.milestone.ts";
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
/** The same text is sent once per this window. */
export const TEXT_DEDUPE_MS = 10 * 60_000;
const HOUR_MS = 3_600_000;
const HASH_LEN = 16;
const TOO_MANY = 429;
/** What a manager says when the channel is not linked: the owner's next step. */
export const NOT_LINKED_NEXT = "Telegram is not linked here, so nothing was sent. The owner links it in Settings › Telegram (on a remote machine it goes through `claude-manager nodes report --kind done --title <t> --telegram \"<text>\"`).";

export interface SendDeps {
  /** The owner channel is set up here (token, switched on, paired). */
  sendable: () => boolean;
  /** Queues the message in the Telegram outbox under `dedupe`. */
  push: (text: string, dedupe: string) => PushResult;
  /** Masks secrets (the same masker as captions). */
  redact: (text: string) => string;
  now: Clock;
  log: (line: string) => void;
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

/** The `telegram.send` verb. Errors: 400 empty text, 429 over the hourly limit; not linked is an answer, not an error. */
export function createTextSend(d: SendDeps): { handlers: HostHandlers } {
  const recent: number[] = [];
  const audit = d.audit ?? auditSend;

  const send: HostHandler<"telegram.send"> = (a) => {
    const managerId = typeof a?.managerId === "string" ? a.managerId : "";
    if (!managerId) throw new CliError("telegram send: the sender is unknown; run it from a manager chat", 1, "invalid");
    if (typeof a.text !== "string") throw new CliError("telegram send: text must be text", 1, "invalid");
    const text = ownerText("", "", d.redact(a.text));
    if (!text) throw new CliError("telegram send: the text is empty", 1, "invalid");
    if (!d.sendable()) return { status: "not-linked", next: NOT_LINKED_NEXT };
    const now = d.now();
    while (recent.length && now - recent[0]! >= HOUR_MS) recent.shift();
    if (recent.length >= TEXTS_PER_HOUR) throw new CliError(`at most ${TEXTS_PER_HOUR} texts an hour to the owner; try again later`, TOO_MANY, "conflict", "rate-limited");
    const header = senderHeader({ machine: (d.machine ?? machineName)(), managerId, cwd: typeof a.cwd === "string" ? a.cwd : null }, d.log);
    const hash = sha256(text.replace(/\s+/g, " ").trim().toLowerCase()).slice(0, HASH_LEN);
    const pushed = d.push(milestoneText(header, [text]), `send:${hash}:${Math.floor(now / TEXT_DEDUPE_MS)}`);
    if (pushed === "refused") throw new CliError("the owner's Telegram settings do not take this message now; nothing was sent", 1, "conflict");
    if (pushed === "queued") recent.push(now);
    d.log(`telegram: ${pushed === "queued" ? "text" : "repeated text not"} sent for manager ${managerId.slice(0, 8)} (${text.length} chars)`);
    audit(managerId, text.length, pushed);
    return { status: pushed };
  };

  const handlers: { [V in keyof TelegramSendVerbs]: HostHandler<V> } = { "telegram.send": send };
  return { handlers: handlers as HostHandlers };
}
