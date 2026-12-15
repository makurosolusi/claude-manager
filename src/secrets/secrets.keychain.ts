import { join } from "node:path";
import { home } from "../app.paths.ts";
import { CliError } from "../cli.error.ts";
import type { Backend } from "./secrets.backend.ts";
import { SECRET_SERVICE } from "./secrets.names.ts";
import { type Ran, runTool, scrub, toHex } from "./secrets.run.ts";

// The macOS login keychain, always named by path. Over ssh, or in a process started from an ssh session, `security`'s
// default keychain can be /Library/Keychains/System.keychain, which a user cannot write (add-generic-password: -61).

/** The owner's login keychain file, from HOME (not CLAUDE_MANAGER_HOME). */
export const loginKeychainPath = (): string => join(home(), "Library", "Keychains", "login.keychain-db");

/** The exact command that unlocks it, shown as the fix. */
export const unlockCommand = (): string => `security unlock-keychain "${loginKeychainPath()}"`;

/** errSecItemNotFound (-25300) as an exit byte. */
const NOT_FOUND = 44;
/**
 * `security` exits with the low byte of the OSStatus. These mean "the keychain can't be used from here", not "the call
 * was wrong": 36 = -25308 interaction not allowed (locked, no screen session), 50 = -25294 no such keychain,
 * 51 = -25293 auth failed (locked), 195 = -61 write permission (the owner's bug: a write that went to System).
 */
const UNAVAILABLE: Record<number, string> = {
  36: "the login keychain is locked, and this process has no screen session to ask for the password (ssh or a background service)",
  50: "the login keychain was not found",
  51: "the login keychain is locked",
  195: "macOS refused to write to the login keychain from this session (write permission error)",
};

/** The keychain cannot be used from this process; `why` is plain words for Settings and doctor. */
export class KeychainUnavailable extends CliError {
  constructor(readonly why: string, op: string, name: string) {
    super(`Could not ${op} secret ${name} in the login keychain: ${why}. Fix: unlock it with: ${unlockCommand()}`, 1, "server", "keychain-unavailable");
  }
}

/** The raw tool output goes to the log only (stderr: the host log, or the terminal), scrubbed of the value; never to the UI. */
function logRaw(op: string, r: Ran, value?: string): void {
  const err = r.err.trim();
  console.error(`secrets: security ${op} exited ${r.code}${err ? `: ${value ? scrub(err, value) : err}` : ""}`);
}

/** The plain reason when `r` says the keychain is unavailable, else null. In `-i` mode the status is also in the text. */
function unavailableReason(r: Ran): string | null {
  if (UNAVAILABLE[r.code]) return UNAVAILABLE[r.code]!;
  return /returned -61\b/.test(r.err) ? UNAVAILABLE[195]! : null;
}

/** Turns a failed run into a plain error: unavailable (the caller may fall back) or any other failure. */
function failure(op: string, name: string, r: Ran, value?: string): CliError {
  logRaw(`${op} ${name}`, r, value);
  const why = unavailableReason(r);
  if (why) return new KeychainUnavailable(why, op, name);
  return new CliError(`Could not ${op} secret ${name} in the login keychain (security exit ${r.code}; details are in the log). Fix: unlock it with: ${unlockCommand()}, or run "claude-manager doctor"`, 1, "server", "keychain-failed");
}

/** `security` has no flag that turns prompts off: a check still running after this is treated as locked. */
export const KEYCHAIN_CHECK_TIMEOUT_MS = 3000;

/** Why the login keychain can't be used now (`security show-keychain-info`), or null when it can. Never throws. */
export async function keychainProblem(timeoutMs = KEYCHAIN_CHECK_TIMEOUT_MS): Promise<string | null> {
  let r: Ran;
  try {
    r = await runTool(["security", "show-keychain-info", loginKeychainPath()], "", timeoutMs);
  } catch (err) {
    console.error(`secrets: show-keychain-info could not run: ${(err as Error).message}`);
    return "the login keychain could not be checked (the security tool did not run)";
  }
  if (r.killed) return `the login keychain did not answer within ${timeoutMs / 1000} s (it may be locked and waiting for a password)`;
  if (r.code === 0) return null;
  logRaw("show-keychain-info", r);
  return unavailableReason(r) ?? `the login keychain cannot be opened (security exit ${r.code})`;
}

const noTrailingNewline = (s: string) => s.replace(/\r?\n$/, "");
/** The path as one word for `security -i`, which splits its line on spaces and honours double quotes. */
const quoted = (path: string) => {
  if (/["\n\\]/.test(path)) throw new CliError(`secret: the login keychain path ${path} has a quote, backslash or newline; it cannot be passed safely`, 1, "server");
  return `"${path}"`;
};

/** macOS login keychain, by path. The add command goes through `security -i` on stdin, hex-coded, so the value is never in argv. */
export const keychain: Backend = {
  label: "the login keychain",
  async put(name, value) {
    // -X takes hex: no quoting rules for the interactive parser to get wrong. The tool's exit code is not trusted in -i mode: read back.
    const r = await runTool(["security", "-i"], `add-generic-password -U -s ${SECRET_SERVICE} -a ${name} -X ${toHex(value)} ${quoted(loginKeychainPath())}\n`);
    if (r.code !== 0 || unavailableReason(r)) throw failure("save", name, r, value);
    if ((await keychain.read(name)) !== value) throw new CliError(`Could not save secret ${name} in the login keychain: it did not keep the value as given (non-ASCII values are not supported there)`, 1, "server");
  },
  async read(name) {
    const r = await runTool(["security", "find-generic-password", "-s", SECRET_SERVICE, "-a", name, "-w", loginKeychainPath()]);
    if (r.code === NOT_FOUND) return null;
    if (r.code !== 0) throw failure("read", name, r);
    return noTrailingNewline(r.out);
  },
  async remove(name) {
    const r = await runTool(["security", "delete-generic-password", "-s", SECRET_SERVICE, "-a", name, loginKeychainPath()]);
    if (r.code !== 0 && r.code !== NOT_FOUND) throw failure("remove", name, r);
  },
};
