import { homedir } from "node:os";
import { appDir } from "../app.paths.ts";
import { baseName, type Call, scripted, type ScriptedCall } from "./policy.shell.ts";

// The secret vault (`claude-manager secret`): an agent uses a secret by name, so a call that reads the store directly
// counts as touching a secret. Hook fast path: light imports only.
// Limits: a shell path is read as written (`.`, `..`, `//`, `~`, `$HOME`, globs); the Read tool's is resolved through links
// (a Grep from the state folder or above is the connection guard's, policy.connection.ts). Making a link to the state folder or a folder above it (home, `/`) with `ln`, `mklink` or `New-Item
// -ItemType SymbolicLink|Junction` is itself caught, and so is a `cd` into the state folder followed by a relative
// `secrets/…`. Not seen: a link made another way (`os.symlink` in an inline script, `mount --bind`), a shell path through
// a link that already existed, or an address built at run time.

const VAULT_SERVICE = "claude-manager";
/**
 * Folders of the state folder no agent session may open: the secret file store, people's recorded voices with their text
 * (notes.rec.store.ts), the private chat between people, and `peers` (this device's identity keys, other devices' messages and
 * files; the `peers` commands and tools read it inside their own process and never name it in a call), and the owner's
 * unsent ideas (ideas.store.ts).
 */
const VAULT_DIRS = ["secrets", "recordings", "people-chat", "peers", "ideas"];
const STATE_DIR = ".claude-manager";
/**
 * `security` subcommands that print or delete Keychain items, and `-i`, which runs them from stdin where this check can't
 * see. A delete is listed because without `-s claude-manager` it still matches a vault item by its account name.
 */
const SECURITY_READS = new Set(["find-generic-password", "find-internet-password", "find-key", "find-certificate", "dump-keychain", "export", "-i", "delete-generic-password", "delete-internet-password"]);
/** `secret-tool` subcommands that print values, and `clear`, which removes every item matching the attributes given. */
const TOOL_READS = new Set(["lookup", "search", "clear"]);
/** The Keychain or libsecret read named inside another program's argument (`osascript -e '…'`, `python3 -c "…"`). */
const WRAPPED_KEYCHAIN_RE = /find-(?:generic|internet)-password|dump-keychain|secret-tool\W+(?:lookup|search)/;
/** Programs that walk a whole folder, and so reach the vault from its parent. */
const WALKERS = new Set(["rg", "ag", "find", "tar", "rsync", "zip", "ditto", "cpio", "scp", "7z", "7za", "du", "ls"]);
const GREPS = new Set(["grep", "egrep", "fgrep"]);
const COPIERS = new Set(["cp", "mv"]);
/** Programs that make a link; `New-Item` only with a link `-ItemType`. */
const LINKERS = new Set(["ln", "mklink"]);
const LINK_TYPES = new Set(["symboliclink", "junction", "hardlink"]);
/** Programs that change the shell's folder. */
const CHDIRS = new Set(["cd", "pushd", "set-location", "sl", "chdir"]);
/** How a command names the home folder: `~`, `$HOME`, cmd's `%USERPROFILE%`, PowerShell's `$env:USERPROFILE`. */
const HOME_RE = /^(?:~|\$HOME|\$\{HOME\}|%USERPROFILE%|\$\{?env:USERPROFILE\}?)(?=$|[\\/])/i;

/** A path as written, as lower-case segments: `~` and `$HOME` spelled out, `.`, `..` and `//` resolved. */
function segments(word: string, home: string): string[] {
  const raw = word.replace(/^[\w-]+=(?=.)/, "").replace(HOME_RE, home);
  const out: string[] = [];
  for (const s of raw.toLowerCase().split(/[\\/]+/)) {
    if (s === "..") out.pop();
    else if (s !== "" && s !== ".") out.push(s);
  }
  return out;
}

/** True when the shell glob `pattern` (`*`, `?`, `[…]`) can expand to `target`. */
function globMatches(pattern: string, target: string): boolean {
  if (!/[*?[]/.test(pattern)) return pattern === target;
  const re = pattern.replace(/[.+^${}()|\\]/g, "\\$&").replace(/\*/g, ".*").replace(/\?/g, ".");
  try {
    return new RegExp(`^${re}$`).test(target);
  } catch {
    return true; // an unbalanced `[`: the shell may take it as a class; ask rather than guess
  }
}

/** The state folder's name, or a glob that expands to it (`.claude-m*`; a glob reaches a dot name only from a leading `.`). */
const isStateName = (s: string | undefined): boolean => !!s?.startsWith(".") && globMatches(s, STATE_DIR);

/** The name of a VAULT_DIRS folder, or a glob that can expand to one. */
const isVaultName = (s: string): boolean => VAULT_DIRS.some((dir) => globMatches(s, dir));

/** True for a path inside a VAULT_DIRS folder, `~/.claude-manager/secrets/…`, or a glob that can expand to it. */
export function isVaultPath(path: string, home = process.env.HOME || homedir()): boolean {
  const parts = segments(path, home);
  if (parts.some((s, i) => isStateName(s) && parts[i + 1] !== undefined && isVaultName(parts[i + 1]!))) return true;
  const app = segments(appDir(), home);
  return app.every((s, i) => parts[i] === s) && VAULT_DIRS.includes(parts[app.length] ?? "");
}

/** True when `word` is the state folder or a folder above it (home, `/`): a walker started there reaches the vault. */
function holdsVault(word: string, home: string): boolean {
  const parts = segments(word, home);
  if (isStateName(parts.at(-1))) return true;
  if (!HOME_RE.test(word) && !word.startsWith("/") && !word.startsWith("..")) return false;
  const app = segments(appDir(), home);
  return parts.length <= app.length && parts.every((s, i) => s === app[i]);
}

/** `grep -r`, `cp -a`, `rg`, `find`, `tar`, `rsync` …: a call that reads what is under its folders. */
function walks({ argv: [head = "", ...args] }: Call): boolean {
  const name = baseName(head);
  if (WALKERS.has(name)) return true;
  const flags = args.filter((w) => /^-[A-Za-z]/.test(w) || w === "--recursive");
  if (GREPS.has(name)) return flags.some((w) => w === "--recursive" || /^-[A-Za-z]*[rR]/.test(w));
  return COPIERS.has(name) && flags.some((w) => w === "--recursive" || /^-[A-Za-z]*[rRa]/.test(w));
}

/** Reads the vault: a Keychain or libsecret read, a path in the file store given to any program, or a walker started above it. */
export function readsVault(call: Call, home = process.env.HOME || homedir()): boolean {
  const { argv: [head = "", ...args] } = call;
  const name = baseName(head);
  if (name === "security" && args.some((w) => SECURITY_READS.has(w) || w === VAULT_SERVICE)) return true;
  if (name === "secret-tool" && args.some((w) => TOOL_READS.has(w) || w === VAULT_SERVICE)) return true;
  if (args.some((w) => WRAPPED_KEYCHAIN_RE.test(w)) && call.argv.some((w) => w.includes(VAULT_SERVICE))) return true;
  const words = [...args, ...call.ins, ...call.outs];
  // a link to the state folder, or to a folder above it, hides the `.claude-manager/secrets` pair from every later path through it
  const links = LINKERS.has(name) || (name === "new-item" && args.some((w) => LINK_TYPES.has(w.toLowerCase())));
  return words.some((w) => isVaultPath(w, home)) || ((links || walks(call)) && words.some((w) => holdsVault(w, home)));
}

/**
 * A `cd` (`pushd`, `Set-Location`) into the state folder or a folder under it, then a relative path that starts at
 * a VAULT_DIRS folder (`cd ~/.claude-manager && cat secrets/x`), or a walker started there (`grep -r .`). A later `cd` elsewhere ends it.
 * A script a call hands to a shell starts where the call stands; a `cd` inside it ends with it.
 */
export const readsVaultAfterCd = (calls: Call[], home = process.env.HOME || homedir()): boolean => readsVaultFrom(scripted(calls), false, home);

function readsVaultFrom(calls: ScriptedCall[], inState: boolean, home: string): boolean {
  for (const { call, scripts, live } of calls) {
    if ([...scripts, ...live].some((s) => readsVaultFrom(s, inState, home))) return true;
    const [head = "", ...args] = call.argv;
    const plain = args.filter((w) => !w.startsWith("-"));
    if (CHDIRS.has(baseName(head))) inState = plain.length > 0 && segments(plain.at(-1)!, home).some(isStateName);
    else if (inState && (walks(call) || [...plain, ...call.ins, ...call.outs].some((w) => !HOME_RE.test(w) && !w.startsWith("/") && isVaultName(segments(w, home)[0] ?? "")))) return true;
  }
  return false;
}
