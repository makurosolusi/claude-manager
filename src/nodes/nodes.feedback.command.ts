import { CliError } from "../cli.error.ts";
import { readStdin } from "../commands/hook.stdin.ts";
import { changeSetting } from "../control/config.change.ts";
import { callerOf } from "../control/control.caller.ts";
import { openDb } from "../db/db.schema.ts";
import { isTokenShape } from "../feedback/feedback.tokens.ts";
import { DEVICE_TOKEN_NAME, FEEDBACK_URL_DEFAULT } from "../feedback/feedback.types.ts";
import { storeSecret } from "../secrets/secrets.store.ts";

// `nodes feedback-token` on a node: the laptop's "Apply to all remotes" sends this node's feedback device token over ssh on
// stdin (never argv), and it is stored in the vault. Owner-only: the laptop runs it without the CLAUDECODE guard, an agent
// here is refused, and the agent gate denies the verb everywhere. Prints only {"stored":true}; the token is never echoed.

/** Most bytes read from stdin: a token is far shorter. */
const STDIN_MAX_BYTES = 1024;

export const FEEDBACK_TOKEN_USAGE = "  nodes feedback-token                                              (owner only; reads the device token from stdin)";

/** Seams tests replace: where the token comes from and where it goes. */
export interface FeedbackTokenDeps { read: () => Promise<string>; store: (name: string, value: string) => Promise<void>; print: (line: string) => void }
const DEFAULTS: FeedbackTokenDeps = { read: () => readStdin(STDIN_MAX_BYTES), store: (n, v) => storeSecret(n, v, { note: "feedback device token, set by the laptop" }), print: (l) => console.log(l) };

/** Reads the token from stdin, checks its shape and stores it as this machine's feedback device token. */
export async function runFeedbackToken(positionals: string[], deps: FeedbackTokenDeps = DEFAULTS): Promise<number> {
  if (callerOf().agent) throw new CliError("nodes feedback-token is owner-only: the laptop sets it with Settings › Feedback › Apply to all remotes", 1, "conflict");
  if (positionals.length) throw new CliError("nodes feedback-token takes no arguments: the token comes on stdin, never in argv");
  const token = (await deps.read()).trim();
  if (!isTokenShape(token)) throw new CliError("nodes feedback-token: stdin is not a device token (16 to 512 characters, no spaces, commas or colons); nothing stored");
  try {
    await deps.store(DEVICE_TOKEN_NAME, token);
  } catch (err) {
    throw new CliError(`nodes feedback-token: could not store the device token in the vault: ${(err as Error).message.replaceAll(token, "[token]")}`);
  }
  deps.print(JSON.stringify({ stored: true }));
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
