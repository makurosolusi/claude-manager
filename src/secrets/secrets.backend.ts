import { constants, chmodSync, closeSync, lstatSync, mkdirSync, openSync, renameSync, rmSync, writeSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { appDir } from "../app.paths.ts";
import { CliError } from "../cli.error.ts";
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

/** Why a keychain write in this process fell back to the file store; it stays there until the process restarts. */
let fellBack: string | null = null;
let lastStore: Backend = keychain;

/** The macOS store now: the login keychain, or the file store when the keychain is locked or can't be written from here. */
async function macStatus(): Promise<SecretStoreStatus> {
  const why = (await keychainProblem()) ?? fellBack;
  return why
    ? { store: "file", label: plainFile.label, reason: `${why}, so secrets are saved in the file store`, fix: unlockCommand() }
    : { store: "keychain", label: keychain.label, reason: null, fix: null };
}

/**
 * macOS: writes go to the login keychain, or to the Linux file store when it is unavailable (the reason is kept for
 * Settings). Reads look in the file store first (a value there is the newer one), then the keychain, so a secret saved
 * earlier in the keychain is still found. A keychain write removes the file copy only after it was read back.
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
        fellBack = err.why;
      }
    }
    await plainFile.put(name, value);
    lastStore = plainFile;
  },
  async read(name) {
    return (await plainFile.read(name)) ?? keychain.read(name);
  },
  async remove(name) {
    await plainFile.remove(name);
    await keychain.remove(name); // an unavailable keychain fails here: its copy would otherwise come back on the next read
  },
};

/** The store this process writes to now, and why; `platform` and `has` as for pickBackend. */
export async function secretStoreStatus(platform: NodeJS.Platform = process.platform, has?: (bin: string) => boolean): Promise<SecretStoreStatus> {
  if (platform === "darwin") return macStatus();
  const b = pickBackend(platform, has);
  return { store: b === libsecret ? "keyring" : "file", label: b.label, reason: null, fix: null };
}

/** Test seam: forget a fallback recorded by an earlier write. */
export const resetSecretStoreFallback = (): void => { fellBack = null; lastStore = keychain; };

/**
 * The store for this machine; Windows is not supported yet. `has` tells whether a program is on PATH.
 * PATH is passed explicitly: Bun.which keeps the PATH from process start and ignores later changes to process.env, which runTool does see.
 */
export function pickBackend(platform: NodeJS.Platform = process.platform, has: (bin: string) => boolean = (b) => Bun.which(b, { PATH: process.env.PATH }) !== null): Backend {
  if (platform === "darwin") return macStore;
  if (platform === "win32") throw new CliError("secret: not supported on Windows yet. Use macOS or Linux.");
  return has("secret-tool") ? libsecret : plainFile;
}
