import { CliError } from "../cli.error.ts";
import { readStdin } from "../commands/hook.stdin.ts";
import { changeSetting } from "../control/config.change.ts";
import { callerOf } from "../control/control.caller.ts";
import { openDb } from "../db/db.schema.ts";
import { sendNow } from "../feedback/feedback.status.ts";
import { isTokenShape } from "../feedback/feedback.tokens.ts";
import { ADMIN_TOKEN_NAME, DEVICE_TOKEN_NAME, FEEDBACK_URL_DEFAULT } from "../feedback/feedback.types.ts";
import { removeSecret, storeSecret } from "../secrets/secrets.store.ts";

// `nodes feedback-token` on a node: the managing dashboard's Apply, Enroll or role switch sends this node's feedback device
// token over ssh on stdin (never argv), and it is stored in the vault. With a role the stdin is `{device, admin}`: `admin`
// is the admin token (this node becomes an Admin) or null (a Reporter: any admin token here is removed). Then the queue is
// sent at once. Owner-only: the dashboard runs it without the CLAUDECODE guard, an agent here is refused, and the agent
// gate denies the verb everywhere. Prints only {"stored":true, sent, waiting}; no token is ever echoed.

/** Most bytes read from stdin: a device and an admin token in JSON are far shorter. */
const STDIN_MAX_BYTES = 2048;
const NOT_TOKEN = "nodes feedback-token: stdin is not a device token (16 to 512 characters, no spaces, commas or colons); nothing stored";

export const FEEDBACK_TOKEN_USAGE = "  nodes feedback-token                                              (owner only; reads the device token from stdin)";

/** Seams tests replace: where the tokens come from and go, and the queue send that follows. */
export interface FeedbackTokenDeps {
  read: () => Promise<string>;
  store: (name: string, value: string) => Promise<void>;
  remove: (name: string) => Promise<unknown>;
  send: () => Promise<{ sent: number; queue: { waiting: number } }>;
  print: (line: string) => void;
}
const DEFAULTS: FeedbackTokenDeps = {
  read: () => readStdin(STDIN_MAX_BYTES), store: (n, v) => storeSecret(n, v, { note: "feedback token, set by the managing dashboard" }),
  remove: (n) => removeSecret(n), send: sendNow, print: (l) => console.log(l),
};

/** stdin as {device, admin?}: a raw token (older dashboards) leaves the admin token alone (`admin` undefined). */
function parseInput(raw: string): { device: string; admin?: string | null } {
  if (!raw.startsWith("{")) {
    if (!isTokenShape(raw)) throw new CliError(NOT_TOKEN);
    return { device: raw };
  }
  let v: { device?: unknown; admin?: unknown };
  try {
    v = JSON.parse(raw) as typeof v;
  } catch (err) {
    throw new CliError(`nodes feedback-token: stdin is not valid JSON (${(err as Error).name}); nothing stored`);
  }
  if (typeof v.device !== "string" || !isTokenShape(v.device)) throw new CliError(NOT_TOKEN);
  if (v.admin !== null && (typeof v.admin !== "string" || !isTokenShape(v.admin))) throw new CliError("nodes feedback-token: admin must be an admin token or null; nothing stored");
  return { device: v.device, admin: v.admin };
}

/** Reads the token(s) from stdin, stores them, sets this node's role when one is given, then sends the queue at once. */
export async function runFeedbackToken(positionals: string[], deps: FeedbackTokenDeps = DEFAULTS): Promise<number> {
  if (callerOf().agent) throw new CliError("nodes feedback-token is owner-only: the managing dashboard sets it with Settings › Feedback › Apply to all remotes", 1, "conflict");
  if (positionals.length) throw new CliError("nodes feedback-token takes no arguments: the token comes on stdin, never in argv");
  const raw = (await deps.read()).trim();
  const input = parseInput(raw);
  const scrub = (m: string) => [input.device, input.admin ?? ""].filter(Boolean).reduce((t, s) => t.replaceAll(s, "[token]"), m);
  try {
    await deps.store(DEVICE_TOKEN_NAME, input.device);
    if (typeof input.admin === "string") await deps.store(ADMIN_TOKEN_NAME, input.admin);
    else if (input.admin === null) await deps.remove(ADMIN_TOKEN_NAME);
  } catch (err) {
    throw new CliError(`nodes feedback-token: could not store the feedback token in the vault: ${scrub((err as Error).message)}`);
  }
  let out: Record<string, unknown> = { stored: true };
  try {
    const r = await deps.send();
    out = { ...out, sent: r.sent, waiting: r.queue.waiting };
  } catch (err) {
    out = { ...out, sendError: scrub(`sending the queue failed: ${(err as Error).message}`) }; // stored anyway; the host retries
  }
  deps.print(JSON.stringify(out));
  return 0;
}

export const FEEDBACK_URL_USAGE = "  nodes feedback-url <url|default>                                  (owner only; sets this node's feedback server)";
const FEEDBACK_URL_KEY = "feedbackUrl";

/** Seam tests replace: sets or (null) resets feedbackUrl as the owner, and answers the effective value. */
export type FeedbackUrlSet = (value: string | null) => Promise<string>;
const setFeedbackUrl: FeedbackUrlSet = async (value) => {
  const db = openDb();
  try {
    return String((await changeSetting(FEEDBACK_URL_KEY, value === null ? null : { value }, { db, caller: callerOf(), dryRun: false })).to);
  } finally {
    db.close();
  }
};

/**
 * `nodes feedback-url <url|default>` on a node: the laptop's "Use on all remotes" sets this machine's feedback server over
 * ssh. Owner-only like feedback-token; the URL is checked (https) before it is saved. Prints {"feedbackUrl": "<now>"}.
 */
export async function runFeedbackUrl(positionals: string[], set: FeedbackUrlSet = setFeedbackUrl, print: (line: string) => void = (l) => console.log(l)): Promise<number> {
  if (callerOf().agent) throw new CliError("nodes feedback-url is owner-only: the laptop sets it with Settings › Feedback › Use on all remotes", 1, "conflict");
  const [value, ...extra] = positionals;
  if (!value || extra.length) throw new CliError(`nodes feedback-url: expected one URL or "${FEEDBACK_URL_DEFAULT}"\n${FEEDBACK_URL_USAGE}`);
  print(JSON.stringify({ feedbackUrl: await set(value === FEEDBACK_URL_DEFAULT ? null : value) }));
  return 0;
}
