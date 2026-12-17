import { constants, chmodSync, closeSync, lstatSync, mkdirSync, openSync, renameSync, rmSync, writeSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { appDir } from "../app.paths.ts";
import { CliError } from "../cli.error.ts";
import { isHeadless } from "../machine/machine.headless.ts";
import { SECRET_SERVICE } from "./secrets.names.ts";
import { keychain, KeychainUnavailable, keychainProblem, unlockCommand } from "./secrets.keychain.ts";
import { runTool, scrub } from "./secrets.run.ts";

/** Where values live. `read` is for this process only (`secret exec`); nothing prints it. */
export interface Backend {
  label: string;
  put(name: string, value: string): Promise<void>;
  read(name: string): Promise<string | null>;
  remove(name: string): Promise<void>;
}

const fail = (op: string, name: string, r: { code: number; err: string }, value?: string) =>
  new CliError(`secret ${op} ${name}: exit ${r.code}${r.err.trim() ? `: ${(value ? scrub(r.err, value) : r.err).trim()}` : ""}`, 1, "server");

export { keychain };

/** libsecret through `secret-tool`: `store` reads the value from stdin when it is not a terminal. */
export const libsecret: Backend = {
  label: "the system keyring (secret-tool)",
  async put(name, value) {
    const r = await runTool(["secret-tool", "store", `--label=${SECRET_SERVICE} ${name}`, "service", SECRET_SERVICE, "account", name], value);
    if (r.code !== 0) throw fail("set", name, r, value);
  },
  async read(name) {
    const r = await runTool(["secret-tool", "lookup", "service", SECRET_SERVICE, "account", name]);
    return r.code === 0 ? r.out : null; // lookup exits 1 with no output when nothing matches
  },
  async remove(name) {
    const r = await runTool(["secret-tool", "clear", "service", SECRET_SERVICE, "account", name]);
    if (r.code !== 0) throw fail("rm", name, r);
  },
};

const fileDir = () => join(appDir(), "secrets");
const refuseLink = (op: string, name: string, path: string) =>
  new CliError(`secret ${op} ${name}: ${path} is a symbolic link; refusing to follow it. Remove it and run the command again.`, 1, "conflict");

/** True when `path` is a symbolic link (without following it); false when nothing is there. */
function isLink(path: string): boolean {
  try {
    return lstatSync(path).isSymbolicLink();
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return false;
    throw new CliError(`secret: cannot inspect ${path}: ${(err as Error).message}`, 1, "server");
  }
}

/** The store folder, created 700; a link in its place is refused. */
function storeDir(op: string, name: string): string {
  const dir = fileDir();
  if (isLink(dir)) throw refuseLink(op, name, dir);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  chmodSync(dir, 0o700);
  return dir;
}

/** Linux without secret-tool: `~/.claude-manager/secrets/<name>`, mode 600 in a 700 folder. Links are never followed. */
export const plainFile: Backend = {
  label: "files under ~/.claude-manager/secrets (mode 600)",
  async put(name, value) {
    const dir = storeDir("set", name);
    const path = join(dir, name);
    if (isLink(path)) throw refuseLink("set", name, path);
    // a new file made exclusively (never an existing one or a link), mode 600 from the start, then renamed into place
    const tmp = join(dir, `.${name}.${randomUUID()}.tmp`);
    const fd = openSync(tmp, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL, 0o600);
    try {
      writeSync(fd, value);
    } catch (err) {
      closeSync(fd);
      rmSync(tmp, { force: true });
      throw new CliError(`secret set ${name}: cannot write ${tmp}: ${(err as Error).message}`, 1, "server");
    }
    closeSync(fd);
    renameSync(tmp, path);
  },
  async read(name) {
    const path = join(fileDir(), name);
    if (isLink(fileDir())) throw refuseLink("read", name, fileDir());
    if (isLink(path)) throw refuseLink("read", name, path);
    const f = Bun.file(path);
    return (await f.exists()) ? f.text() : null;
  },
  async remove(name) {
    const path = join(fileDir(), name);
    if (isLink(fileDir())) throw refuseLink("rm", name, fileDir());
    rmSync(path, { force: true }); // a link at the name is removed itself, never followed
  },
};

/** Which store new secrets go to, and why when it is not the usual one. Shown in Settings and by doctor. */
export interface SecretStoreStatus { store: "keychain" | "keyring" | "file"; label: string; reason: string | null; fix: string | null }

/** How long a keychain check (or a refused keychain write) stands: Settings polls status every few seconds. */
export const STORE_CHECK_TTL_MS = 60_000;
/** The last check: why the keychain can't be used (null: it can), and when. A refused write replaces it with its reason. */
let checked: { at: number; why: string | null } | null = null;
let lastStore: Backend = keychain;

/** The cached reason, or a fresh `show-keychain-info` once the cache is older than STORE_CHECK_TTL_MS. */
async function keychainWhy(): Promise<string | null> {
  if (checked && Date.now() - checked.at < STORE_CHECK_TTL_MS) return checked.why;
  checked = { at: Date.now(), why: await keychainProblem() };
  return checked.why;
}

/** Forgets the cached check, so the next status or write asks the keychain again (doctor, an explicit recheck). */
export const recheckSecretStore = (): void => { checked = null; };

/** The macOS store now: the login keychain, or the file store when the keychain is locked or can't be written from here. */
async function macStatus(): Promise<SecretStoreStatus> {
  const why = await keychainWhy();
  return why
    ? { store: "file", label: plainFile.label, reason: `${why}, so secrets are saved in the file store`, fix: unlockCommand() }
    : { store: "keychain", label: keychain.label, reason: null, fix: null };
}

/**
 * macOS: writes go to the login keychain, or to the Linux file store when it is unavailable. A refused keychain write
 * is cached like a failed check (Settings shows its reason); once that is older than STORE_CHECK_TTL_MS the next write
 * tries the keychain again, so one failure never pins the file store. Reads look in the file store first (a value there
 * is the newer one), then the keychain, so a secret saved earlier in the keychain is still found. A keychain write
 * removes the file copy only after it was read back.
 */
export const macStore: Backend = {
  /** The store the last write here went to (the command line names it after `secret set`). */
  get label() { return lastStore.label; },
  async put(name, value) {
    if ((await macStatus()).store === "keychain") {
      try {
        await keychain.put(name, value);
        await plainFile.remove(name);
        lastStore = keychain;
        return;
      } catch (err) {
        if (!(err instanceof KeychainUnavailable)) throw err;
        checked = { at: Date.now(), why: err.why };
      }
    }
    await plainFile.put(name, value);
    lastStore = plainFile;
  },
  async read(name) {
    return (await plainFile.read(name)) ?? keychain.read(name);
  },
  async remove(name) {
    // keychain first: while it is locked this fails and the file copy stays, so an older keychain value (a revoked
    // token) can never come back through the read order
    await keychain.remove(name);
    await plainFile.remove(name);
  },
};

/** How long a keyring lookup may take on a headless machine, where a locked or absent keyring can hang waiting for a prompt. */
export const KEYRING_LOOKUP_TIMEOUT_MS = 5_000;

/** A keyring lookup that tells "no such item" (value null, no error) from "could not ask" (error text). */
async function keyringLookup(name: string, timeoutMs?: number): Promise<{ value: string | null; error: string | null }> {
  const r = await runTool(["secret-tool", "lookup", "service", SECRET_SERVICE, "account", name], "", timeoutMs);
  if (r.code === 0) return { value: r.out, error: null };
  if (r.killed) return { value: null, error: `timed out after ${timeoutMs} ms` };
  return r.code === 1 && !r.err.trim() ? { value: null, error: null } : { value: null, error: r.err.trim() || `exit ${r.code}` };
}

/**
 * Removes a secret from the keyring and the file store, keyring first. When the keyring cannot be asked (locked, no
 * session bus, timed out): a desktop rm fails and the file copy stays (an unlock prompt may take long, so no timeout);
 * a headless rm (5 s timeout) skips the keyring, as headless reads do, removes the file copy and warns.
 */
async function removeEverywhere(name: string, headless: boolean): Promise<void> {
  const found = await keyringLookup(name, headless ? KEYRING_LOOKUP_TIMEOUT_MS : undefined);
  if (found.error !== null) {
    if (!headless) throw new CliError(`secret rm ${name}: the keyring could not be checked (${found.error}), so nothing was removed. Fix: unlock or start the keyring, then run the command again.`, 1, "server");
    process.stderr.write(`warning: secret rm ${name}: the keyring could not be checked (${found.error}); removed the file copy only. A copy saved earlier in the keyring may remain.\n`);
  } else if (found.value !== null) await libsecret.remove(name);
  await plainFile.remove(name);
}

/**
 * Linux with secret-tool, on a desktop: writes go to the keyring and clear the file copy. Reads look in the file store
 * first (the daemon and ssh sessions have no DISPLAY and write there, see headlessStore), then the keyring, and rm clears
 * both, so a value removed from one process never lives on in the other.
 */
export const desktopStore: Backend = {
  label: libsecret.label,
  async put(name, value) {
    await libsecret.put(name, value);
    await plainFile.remove(name);
  },
  async read(name) {
    return (await plainFile.read(name)) ?? libsecret.read(name);
  },
  remove: (name) => removeEverywhere(name, false),
};

/**
 * Headless Linux with secret-tool installed (a VPS or a service: no DISPLAY, so the keyring is locked or absent). Writes go
 * to the file store. Reads look there first, then the keyring (with a timeout; any error reads as "not there"), so a
 * secret saved earlier from a desktop session is still found. Removing clears both.
 */
export const headlessStore: Backend = {
  label: plainFile.label,
  put: (name, value) => plainFile.put(name, value),
  async read(name) {
    return (await plainFile.read(name)) ?? (await keyringLookup(name, KEYRING_LOOKUP_TIMEOUT_MS)).value;
  },
  remove: (name) => removeEverywhere(name, true),
};

/** The store this process writes to now, and why; `platform`, `has` and `env` as for pickBackend. */
export async function secretStoreStatus(platform: NodeJS.Platform = process.platform, has?: (bin: string) => boolean, env: Record<string, string | undefined> = process.env): Promise<SecretStoreStatus> {
  if (platform === "darwin") return macStatus();
  const b = pickBackend(platform, has, env);
  return { store: b === desktopStore ? "keyring" : "file", label: b.label, reason: null, fix: null };
}

/** Test seam: forget the cached check, a refused write and the last store used. */
export const resetSecretStoreFallback = (): void => { checked = null; lastStore = keychain; };

/**
 * The store for this machine; Windows is not supported yet. `has` tells whether a program is on PATH.
 * PATH is passed explicitly: Bun.which keeps the PATH from process start and ignores later changes to process.env, which runTool does see.
 */
export function pickBackend(platform: NodeJS.Platform = process.platform, has: (bin: string) => boolean = (b) => Bun.which(b, { PATH: process.env.PATH }) !== null, env: Record<string, string | undefined> = process.env): Backend {
  if (platform === "darwin") return macStore;
  if (platform === "win32") throw new CliError("secret: not supported on Windows yet. Use macOS or Linux.");
  if (!has("secret-tool")) return plainFile;
  return isHeadless(platform, env) ? headlessStore : desktopStore;
}
