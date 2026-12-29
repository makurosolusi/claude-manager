import { CliError } from "../cli.error.ts";
import { callerOf, type Caller } from "../control/control.caller.ts";
import { realDeps, type BrowserDeps } from "../browser/browser.deps.ts";
import { splitSecretFlags } from "../browser/browser.secret.ts";
import { assertMine } from "./browser.command.guard.ts";
import { isSessionId, readSessions } from "../browser/browser.registry.ts";

/** What every `browser` verb needs: the wiring, who is calling, and where text goes (a fake of each in tests). */
export interface BrowserIo extends SecretIo {
  deps: BrowserDeps;
  caller: Caller;
  out(text: string): void;
  err(text: string): void;
  /** test-only: replaces the real wait of `browser record`. */
  sleep?: (ms: number) => Promise<void>;
}

/** Where a secret can come from: this process's environment and standard input (fakes in tests). */
export interface SecretIo {
  env?: Record<string, string | undefined>;
  readStdin?: () => Promise<string>;
}

/**
 * Takes --secret-env NAME / --secret-stdin out of the args and reads the value, so it is on no argv.
 * Returns the args without those flags and the value (undefined when none was asked). Errors name the variable, never a value.
 */
export async function takeSecret(args: string[], io: SecretIo): Promise<{ args: string[]; secret?: string }> {
  const { args: rest, source } = splitSecretFlags(args);
  if (!source) return { args: rest };
  let value: string | undefined;
  if (source.env) {
    const env = io.env ?? process.env;
    value = env[source.env];
    // The value is ours now: drop the variable so launchEnv() cannot hand it to agent-browser or its daemon.
    delete env[source.env];
    if (!value) throw new CliError(`--secret-env ${source.env}: that variable is not set or is empty. Run this under the secret command's exec (see \`claude-manager guide browser\`).`, 1, "not_found");
  } else {
    value = (await (io.readStdin ?? (() => Bun.stdin.text()))()).replace(/\r?\n$/, "");
    if (!value) throw new CliError("--secret-stdin: nothing was piped in. Pipe the value in, or use `claude-manager secret exec <name> --stdin -- ...`.", 1, "not_found");
  }
  return { args: rest, secret: value };
}

/** Prints what a failed verb said and returns its exit code. */
export function printFail(r: { code: number; out: string; err: string }, io: BrowserIo): number {
  if (r.out.trim()) io.out(r.out);
  if (r.err.trim()) io.err(r.err);
  return r.code;
}

export const realIo =(): BrowserIo => ({
  deps: realDeps(),
  caller: callerOf(),
  out: (t) => console.log(t.replace(/\n$/, "")),
  err: (t) => console.error(t.replace(/\n$/, "")),
});

/** The `code` of the refusal to guess: its text already says the way out, so no `Next:` line goes after it. */
export const SEVERAL_BROWSERS = "several-browsers";
/** Most browsers that refusal names. */
const NAMED_MAX = 5;

/**
 * The caller's one live session: one it opened, or (with `attached`, the default) an owner-started one it is attached
 * to; `close` passes false, since only the owner closes theirs. A manager and its helpers share one list, so with
 * several none is picked: the error names them. With none, it says how to open one.
 */
export function defaultSession(caller: Caller, attached = true): string {
  const mine = readSessions()
    .filter((s) => (s.owner.callerId ?? null) === caller.id || (attached && caller.id !== null && s.attached?.callerId === caller.id))
    .sort((a, b) => b.createdAt - a.createdAt);
  if (!mine.length) throw new CliError("You have no open browser. Run `browser open` with a page address first.", 1, "not_found");
  if (mine.length === 1) return mine[0]!.id;
  const named = mine.slice(0, NAMED_MAX).map((s) => `${s.id} (${s.url})`).join(", "); // a stored page has no query or fragment
  const more = mine.length > NAMED_MAX ? ` and ${mine.length - NAMED_MAX} more` : "";
  const wayOut = attached ? "--session <id>" : "browser close <id>";
  throw new CliError(`Several browsers are open here, some may be another helper's: ${named}${more}. Name yours: ${wayOut}.`, 1, "conflict", SEVERAL_BROWSERS);
}

/** The id as given; a not-found error when it cannot be a session id (so nothing odd reaches a file path), forbidden when an agent targets another session. */
export function sessionIdArg(id: string, caller: Caller, verb: string): string {
  if (!isSessionId(id)) throw new CliError(`There is no browser session ${JSON.stringify(id.slice(0, 40))}. List them with \`claude-manager browser list\`.`, 1, "not_found");
  assertMine(id, caller, verb);
  return id;
}
