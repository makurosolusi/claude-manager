import { readdir } from "node:fs/promises";
import { join } from "node:path";
import type { ConfineSpec } from "./toolbox.types";

/** Entries of a project folder that `bwrap` has to cover one by one. */
export interface HiddenEntries {
  secrets: { path: string; dir: boolean }[];
  git: string[];
}

const SECRET_NAME = /^\.env|\.(pem|key|p12)$/i;
const SCAN_LIMIT = 200_000;

/** Finds what must be covered in `projectDir`; throws when it is too big to look through completely. */
export async function findHidden(projectDir: string, limit = SCAN_LIMIT): Promise<HiddenEntries> {
  const out: HiddenEntries = { secrets: [], git: [] };
  const folders = [projectDir];
  let seen = 0;
  for (let folder = folders.pop(); folder !== undefined; folder = folders.pop()) {
    for (const entry of await readdir(folder, { withFileTypes: true })) {
      if (++seen > limit) throw new Error(`project has more than ${limit} entries, cannot check all of them for secrets: ${projectDir}`);
      const path = join(folder, entry.name);
      // A link is judged by what it points to, which bwrap shows only if that is mounted anyway.
      if (entry.isSymbolicLink()) continue;
      if (SECRET_NAME.test(entry.name)) out.secrets.push({ path, dir: entry.isDirectory() });
      else if (entry.name.toLowerCase() === ".git") out.git.push(path);
      else if (entry.isDirectory()) folders.push(path);
    }
  }
  return out;
}

const SYSTEM_READ = ["/usr", "/bin", "/sbin", "/lib", "/lib64", "/etc/ld.so.cache", "/etc/alternatives"];
const NETWORK_READ = ["/etc/resolv.conf", "/etc/hosts", "/etc/nsswitch.conf", "/etc/ssl", "/etc/pki"];

/** The `bwrap` argv that runs `command` confined to `spec`. The root starts empty; only what is bound exists. */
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
    if (grant.project === "change") for (const path of hidden.git) argv.push(...both("--ro-bind", path));
    for (const secret of hidden.secrets) argv.push(...(secret.dir ? ["--tmpfs", secret.path] : ["--ro-bind", "/dev/null", secret.path]));
  }
  argv.push("--chdir", spec.workDir, "--", ...command);
  return argv;
}
