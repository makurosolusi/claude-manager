import { constants, chmodSync, closeSync, lstatSync, mkdirSync, openSync, renameSync, rmSync, writeSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { appDir } from "../app.paths.ts";
import { CliError } from "../cli.error.ts";
import { SECRET_SERVICE } from "./secrets.names.ts";
import { runTool, scrub, toHex } from "./secrets.run.ts";

/** Where values live. `read` is for this process only (`secret exec`); nothing prints it. */
export interface Backend {
  label: string;
  put(name: string, value: string): Promise<void>;
  read(name: string): Promise<string | null>;
  remove(name: string): Promise<void>;
}

const noTrailingNewline = (s: string) => s.replace(/\r?\n$/, "");
const fail = (op: string, name: string, r: { code: number; err: string }, value?: string) =>
  new CliError(`secret ${op} ${name}: exit ${r.code}${r.err.trim() ? `: ${(value ? scrub(r.err, value) : r.err).trim()}` : ""}`, 1, "server");

/** macOS login Keychain. The add command goes through `security -i` on stdin, hex-coded, so the value is never in argv. */
export const keychain: Backend = {
  label: "the login Keychain",
  async put(name, value) {
    // -X takes hex: no quoting rules for the interactive parser to get wrong. The tool's exit code is not trusted in -i mode: read back.
    const r = await runTool(["security", "-i"], `add-generic-password -U -s ${SECRET_SERVICE} -a ${name} -X ${toHex(value)}\n`);
    if (r.code !== 0) throw fail("set", name, r, value);
    if ((await keychain.read(name)) !== value) throw new CliError(`secret set ${name}: the Keychain did not keep the value as given (non-ASCII values are not supported there)`, 1, "server");
  },
  async read(name) {
    const r = await runTool(["security", "find-generic-password", "-s", SECRET_SERVICE, "-a", name, "-w"]);
    if (r.code === 44) return null; // errSecItemNotFound
    if (r.code !== 0) throw fail("read", name, r);
    return noTrailingNewline(r.out);
  },
  async remove(name) {
    const r = await runTool(["security", "delete-generic-password", "-s", SECRET_SERVICE, "-a", name]);
    if (r.code !== 0 && r.code !== 44) throw fail("rm", name, r);
  },
};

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

/**
 * The store for this machine; Windows is not supported yet. `has` tells whether a program is on PATH.
 * PATH is passed explicitly: Bun.which keeps the PATH from process start and ignores later changes to process.env, which runTool does see.
 */
export function pickBackend(platform: NodeJS.Platform = process.platform, has: (bin: string) => boolean = (b) => Bun.which(b, { PATH: process.env.PATH }) !== null): Backend {
  if (platform === "darwin") return keychain;
  if (platform === "win32") throw new CliError("secret: not supported on Windows yet. Use macOS or Linux.");
  return has("secret-tool") ? libsecret : plainFile;
}
