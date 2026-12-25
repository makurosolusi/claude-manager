import { readdir } from "node:fs/promises";
import { join } from "node:path";
import { LOCKED_NAMES, namesPattern, SECRET_NAMES } from "./toolbox.names";
import type { ConfineSpec } from "./toolbox.types";

/** Entries of the project or work folder that `bwrap` has to cover one by one. */
export interface HiddenEntries {
  secrets: { path: string; dir: boolean }[];
  locked: string[];
}

const SECRET = new RegExp(`^${namesPattern(SECRET_NAMES)}$`);
const LOCKED = new RegExp(`^${namesPattern(LOCKED_NAMES)}$`);
const SCAN_LIMIT = 200_000;

/** Finds what must be covered below `root`; throws when it is too big to look through completely. */
export async function findHidden(root: string, limit = SCAN_LIMIT): Promise<HiddenEntries> {
  const out: HiddenEntries = { secrets: [], locked: [] };
  const folders = [root];
  let seen = 0;
  for (let folder = folders.pop(); folder !== undefined; folder = folders.pop()) {
    for (const entry of await readdir(folder, { withFileTypes: true })) {
      if (++seen > limit) throw new Error(`project has more than ${limit} entries, cannot check all of them for secrets: ${root}`);
      const path = join(folder, entry.name);
      // A link is judged by what it points to, which bwrap shows only if that is mounted anyway.
      if (entry.isSymbolicLink()) continue;
      if (SECRET.test(entry.name)) {
        out.secrets.push({ path, dir: entry.isDirectory() });
        continue;
      }
      if (LOCKED.test(entry.name)) out.locked.push(path);
      // Secrets can sit in a locked folder too; git's own store is left out, it is large and holds none by name.
      if (entry.isDirectory() && entry.name.toLowerCase() !== ".git") folders.push(path);
    }
  }
  return out;
}

const SYSTEM_READ = ["/usr", "/bin", "/sbin", "/lib", "/lib64", "/etc/ld.so.cache", "/etc/alternatives"];
const NETWORK_READ = ["/etc/resolv.conf", "/etc/hosts", "/etc/nsswitch.conf", "/etc/ssl", "/etc/pki"];

/**
 * The `bwrap` argv that runs `command` confined to `spec`. The root starts empty; only what is bound exists.
 * `bwrap` can only cover what exists when the run starts: unlike on macOS, a run can still create a new secret-named or
 * locked entry, and with the network granted it reaches this computer's own servers.
 */
export function linuxArgv(bwrap: string, spec: ConfineSpec, env: Record<string, string>, hidden: HiddenEntries, command: string[]): string[] {
  const { grant, projectDir } = spec;
  const both = (flag: string, path: string) => [flag, path, path];
  const argv = [bwrap, "--unshare-all", ...(grant.network ? ["--share-net"] : []), "--die-with-parent", "--new-session", "--clearenv"];
  for (const [name, value] of Object.entries(env)) argv.push("--setenv", name, value);
  argv.push("--proc", "/proc", "--dev", "/dev", "--tmpfs", "/tmp");
  for (const path of [...SYSTEM_READ, ...(grant.network ? NETWORK_READ : [])]) argv.push(...both("--ro-bind-try", path));
  argv.push(...both("--ro-bind", spec.runtime), ...both("--ro-bind", spec.toolDir), ...both("--bind", spec.workDir));
  if (grant.project !== "none" && projectDir) {
    argv.push(...both(grant.project === "change" ? "--bind" : "--ro-bind", projectDir));
  }
  // After the writable binds, so these stay on top; secrets last, some sit inside a locked folder.
  for (const path of hidden.locked) argv.push(...both("--ro-bind", path));
  for (const secret of hidden.secrets) argv.push(...(secret.dir ? ["--tmpfs", secret.path] : ["--ro-bind", "/dev/null", secret.path]));
  argv.push("--chdir", spec.workDir, "--", ...command);
  return argv;
}
