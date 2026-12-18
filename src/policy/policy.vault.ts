import { homedir } from "node:os";
import { appDir } from "../app.paths.ts";
import { baseName, type Call } from "./policy.shell.ts";

// The secret vault (`claude-manager secret`): an agent uses a secret by name, so a call that reads the store directly
// counts as touching a secret. Hook fast path: light imports only.
// Limits: a path is read as written (`.`, `..`, `//`, `~`, `$HOME`, globs), and the Read tool's is resolved through links;
// a shell command through a link the agent made first (`ln -s` is itself caught) or an address built at run time is not seen.

const VAULT_SERVICE = "claude-manager";
const VAULT_DIR = "secrets";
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

/** A path as written, as lower-case segments: `~` and `$HOME` spelled out, `.`, `..` and `//` resolved. */
function segments(word: string, home: string): string[] {
  const raw = word.replace(/^[\w-]+=(?=.)/, "").replace(/^(?:~|\$HOME|\$\{HOME\})(?=$|[\\/])/, home);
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

/** True for a path inside the file store, `~/.claude-manager/secrets/…`, or a glob that can expand to it. */
export function isVaultPath(path: string, home = process.env.HOME || homedir()): boolean {
  const parts = segments(path, home);
  if (parts.some((s, i) => s === STATE_DIR && parts[i + 1] !== undefined && globMatches(parts[i + 1]!, VAULT_DIR))) return true;
  const store = [...segments(appDir(), home), VAULT_DIR];
  return store.every((s, i) => parts[i] === s);
}

/** True when `word` is the state folder or a folder above it (home, `/`): a walker started there reaches the vault. */
export function holdsVault(word: string, home = process.env.HOME || homedir()): boolean {
  const parts = segments(word, home);
  if (parts.at(-1) === STATE_DIR) return true;
  if (!/^(?:~|\$HOME|\$\{HOME\}|\/)/.test(word) && !word.startsWith("..")) return false;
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
  // a link to the state folder hides the `.claude-manager/secrets` pair from every later path through it
  const links = name === "ln" && words.some((w) => segments(w, home).at(-1) === STATE_DIR);
  return links || words.some((w) => isVaultPath(w, home)) || (walks(call) && words.some((w) => holdsVault(w, home)));
}
