import { readFileSync } from "node:fs";
import { join } from "node:path";
import { drainAlerts } from "../alerts/alerts.queue.ts";
import { MESSAGE_TURN_LINE } from "../host/drive.rules.ts";
import { noOrderStands, ownerWordsRead } from "../policy/message.lock.ts";
import { MACHINE } from "../policy/own.words.ts";
import { appDir } from "../app.paths.ts";
import { promptWords } from "../attachments/picture.marks.ts";
import { beatKey } from "../policy/heartbeat.ts";
import { isDeliveredPrompt } from "../policy/policy.orders.detect.ts";
import type { HookInput } from "../policy/policy.types.ts";
import { HOST_SESSION_ENV, readOwned, type OwnedMap } from "../host/host.owned.ts";
import { sweepDue } from "../reminders/reminder.store.ts";
import { TELEGRAM_LABEL } from "../telegram/telegram.label.ts";
import { SPOKEN_LINE, TALK_LINE, wasSpoken } from "../voice/voice.spoken.ts";
import { windowsLine } from "../windows/windows.context.ts";
import { anyDue, eventsBlock } from "./hook.reminders.ts";
import { isManagerSession } from "./hook.lifecycle.ts";
import { readStdin } from "./hook.stdin.ts";

// What a manager hears from the shared event log through hooks (UserPromptSubmit, PreToolUse). Sync reads only (no
// sqlite; the config store only for a turn that is read aloud), so the per-prompt and per-tool paths stay on the fast path.

type Env = Record<string, string | undefined>;
interface Input { session_id?: unknown; cwd?: unknown; agent_id?: unknown; agent_type?: unknown; prompt?: unknown }

/** Told on the owner's own turn while his dashboard conversation has voice replies on, so speech starts before tool work. */
export const VOICE_FIRST_LINE = "Voice replies are on: start with one short sentence to the owner (what you'll do, in his language) BEFORE any tool call, then work, then answer in full.";

const cwdOf = (input: Input, env: Env): string | null => (typeof input.cwd === "string" && input.cwd ? input.cwd : env.CLAUDE_PROJECT_DIR ?? null);

const ownedOrEmpty = (): OwnedMap => {
  try {
    return readOwned();
  } catch (err) {
    process.stderr.write(`claude-manager hook: owned.json unreadable (${(err as Error).name}); treating sessions as terminal\n`);
    return {};
  }
};

/** Queued verification and watchdog lines for this manager (alerts.queue.ts), one per line; "" when none or the key is invalid. */
function alertsBlock(input: Input, env: Env): string {
  const key = beatKey(input as HookInput, env);
  return key ? drainAlerts(key).join("\n") : "";
}

/**
 * Event lines this manager session has not heard yet, then its queued alerts, as a context block; "" for any other
 * session (workers, subagents, plain sessions) and when nothing is new. The common case costs one stat of events.jsonl
 * (events.deliver.ts) and one of the alert queue. Events come first: if they throw, no alert has been consumed.
 */
export function pendingContext(input: Input, env: Env, owned: OwnedMap, mainAgent?: string): string {
  if (typeof input.session_id !== "string" || !isManagerSession(input, env, owned, mainAgent)) return "";
  const cwd = cwdOf(input, env);
  const events = cwd ? eventsBlock(input.session_id, cwd) : "";
  return [events, alertsBlock(input, env)].filter(Boolean).join("\n");
}

/**
 * VOICE_FIRST_LINE when this host child's conversation has voice replies on (`<appDir>/voice/replies.json`, kept by
 * voice.replies.ts) and the prompt is the owner's own (not a Telegram, peer, worker or host turn); "" otherwise.
 */
export function voiceFirstLine(input: Input, env: Env): string {
  const id = env[HOST_SESSION_ENV];
  if (!id || typeof input.prompt !== "string" || isDeliveredPrompt(promptWords(input.prompt, id))) return "";
  let raw: { version?: unknown; web?: Record<string, { on?: unknown } | undefined> } | null;
  try {
    raw = JSON.parse(readFileSync(join(appDir(), "voice", "replies.json"), "utf8"));
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== "ENOENT") process.stderr.write(`claude-manager hook: voice/replies.json unreadable (${(err as Error).name}); no voice hint\n`);
    return "";
  }
  return raw?.version === 1 && raw.web?.[id]?.on === true ? VOICE_FIRST_LINE : "";
}

/**
 * The app itself says a first sentence to him (`answerAtOnce`, in Indonesian and English only; unset is English), so the manager need not.
 * False when the config cannot be read. Loaded here only, for the turns that would get the line.
 */
async function saidAtOnce(): Promise<boolean> {
  try {
    const [{ loadConfigSync }, { managersSettings }, { listenLang }] = await Promise.all([import("../config/config.store.ts"), import("../config/config.managers.ts"), import("../telegram/telegram.lang.ts")]);
    const { answerAtOnce, ownerLanguage } = managersSettings(loadConfigSync()).settings;
    return answerAtOnce && listenLang(ownerLanguage?.trim() || "en") !== "";
  } catch (err) {
    process.stderr.write(`claude-manager hook: config unreadable (${(err as Error).name}); the voice hint stays\n`);
    return false;
  }
}

/** SPOKEN_LINE when this host child's prompt carries the owner message the host recorded as spoken (voice.spoken.ts); "" otherwise. */
export function spokenLine(input: Input, env: Env, now = Date.now()): string {
  return spokenOf(input, env, now) ? SPOKEN_LINE : "";
}

function spokenOf(input: Input, env: Env, now = Date.now()): ReturnType<typeof wasSpoken> {
  const id = env[HOST_SESSION_ENV];
  if (!id || typeof input.prompt !== "string") return null;
  try {
    return wasSpoken(id, input.prompt, now);
  } catch (err) {
    process.stderr.write(`claude-manager hook: voice/spoken.json unreadable (${(err as Error).name}); no spoken hint\n`);
    return null;
  }
}

/** windows.context.ts's line, on the owner's own message only; "" otherwise. */
export function closedWindowLine(input: Input, env: Env, now = Date.now()): string {
  if (typeof input.session_id !== "string" || typeof input.prompt !== "string" || isDeliveredPrompt(promptWords(input.prompt, env[HOST_SESSION_ENV]))) return "";
  return windowsLine(input.session_id, { now });
}

/**
 * MESSAGE_TURN_LINE for a turn the owner did not write after a message from another device (T-1406); "" otherwise. A prompt
 * that already quotes the line gets it too: no text may silence it. While the lock stands (`locked`) only a machine prompt does. A turn with his own words gets none and ends the sign.
 */
export function noOrderLine(input: Input, env: Env, locked = false): string {
  const id = env[HOST_SESSION_ENV];
  if (!id) return "";
  const prompt = typeof input.prompt === "string" ? input.prompt : "";
  const machine = MACHINE.test(prompt);
  if (locked) return machine ? MESSAGE_TURN_LINE : "";
  if (!noOrderStands(id)) return "";
  return !machine && ownerWordsRead(id, promptWords(prompt, id)) ? "" : MESSAGE_TURN_LINE;
}

const contextOutput = (text: string) => (text ? JSON.stringify({ hookSpecificOutput: { hookEventName: "UserPromptSubmit", additionalContext: text } }) : "");
// Name only: error messages can quote the input.
const failed = (err: unknown) => void process.stderr.write(`claude-manager hook prompt-context: failed (${(err as NodeJS.ErrnoException).code ?? (err as Error).name}); prompt continues\n`);

/** `hook prompt-context` while a message lock stands (hook.command.ts): the no-order line or nothing. Always 0. */
export async function runLockedPromptHook(): Promise<number> {
  try {
    const input = JSON.parse(await readStdin()) as Input;
    if (input.agent_id === undefined || input.agent_id === null) process.stdout.write(contextOutput(noOrderLine(input, process.env, true)));
  } catch (err) {
    failed(err);
  }
  return 0;
}

/** For PreToolUse: `pendingContext` with the real owned map; never throws (a failure is one stderr line, no context). */
export function preToolContext(input: Input, env: Env): string {
  try {
    return pendingContext(input, env, ownedOrEmpty());
  } catch (err) {
    process.stderr.write(`claude-manager hook: events skipped (${(err as NodeJS.ErrnoException).code ?? (err as Error).name})\n`);
    return "";
  }
}

/** `claude-manager hook prompt-context [--main <agent>]`: sync UserPromptSubmit hook; prints `additionalContext` for a manager, nothing else. Always 0. */
export async function runPromptContextHook(args: string[]): Promise<number> {
  let out = "";
  try {
    const parsed: unknown = JSON.parse(await readStdin());
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new TypeError("stdin is not a JSON object");
    const input = parsed as Input;
    const main = args.includes("--main") ? args[args.indexOf("--main") + 1] : undefined;
    // Cheap: `anyDue` is one file read, no lock. Only managers sweep, so workers pay nothing.
    const owned = ownedOrEmpty();
    if (typeof input.session_id === "string" && (input.agent_id === undefined || input.agent_id === null) && isManagerSession(input, process.env, owned, main)) {
      const noOrder = noOrderLine(input, process.env);
      out = contextOutput(noOrder); // kept when anything below throws
      if (!noOrder && anyDue()) await sweepDue(); // the sweep can wait longer than this hook may run
      const first = voiceFirstLine(input, process.env);
      const spoken = spokenOf(input, process.env);
      // Only for an answer that is heard: words dictated at the computer with replies off are answered in writing.
      const heard = first || (spoken && (spoken.aloud || (typeof input.prompt === "string" && input.prompt.includes(TELEGRAM_LABEL))));
      out = contextOutput([noOrder, first && !(await saidAtOnce()) ? first : "", spoken ? SPOKEN_LINE : "", heard ? TALK_LINE : "", closedWindowLine(input, process.env), pendingContext(input, process.env, owned, main)].filter(Boolean).join("\n"));
    }
  } catch (err) {
    failed(err);
  }
  process.stdout.write(out);
  return 0;
}
