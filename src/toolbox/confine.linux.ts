import type { HiddenEntries } from "./confine.hidden";
import type { ConfineSpec } from "./toolbox.types";

const SYSTEM_READ = ["/usr", "/bin", "/sbin", "/lib", "/lib64", "/etc/ld.so.cache", "/etc/alternatives"];

/**
 * The `bwrap` argv that runs `command` confined to `spec`. The root starts empty; only what is bound exists. There is
 * no network: tools with it are refused on Linux until that is tried. `bwrap` can only cover what exists when the run
 * starts, so unlike on macOS a run can still create a new secret-named or locked entry.
 */
export function linuxArgv(bwrap: string, spec: ConfineSpec, env: Record<string, string>, hidden: HiddenEntries, command: string[]): string[] {
  const { grant, projectDir } = spec;
  const both = (flag: string, path: string) => [flag, path, path];
  const argv = [bwrap, "--unshare-all", "--die-with-parent", "--new-session", "--clearenv"];
  for (const [name, value] of Object.entries(env)) argv.push("--setenv", name, value);
  argv.push("--proc", "/proc", "--dev", "/dev", "--tmpfs", "/tmp");
  for (const path of SYSTEM_READ) argv.push(...both("--ro-bind-try", path));
  argv.push(...both("--ro-bind", spec.runtime), ...both("--ro-bind", spec.toolDir), ...both("--bind", spec.workDir));
  if (grant.project !== "none" && projectDir) argv.push(...both(grant.project === "change" ? "--bind" : "--ro-bind", projectDir));
  // After the writable binds, so these stay on top; secrets last, some sit inside a locked folder.
  for (const path of [...hidden.locked, ...hidden.targets]) argv.push(...both("--ro-bind-try", path));
  for (const secret of hidden.secrets) argv.push(...(secret.dir ? ["--tmpfs", secret.path] : ["--ro-bind", "/dev/null", secret.path]));
  argv.push("--chdir", spec.workDir, "--", ...command);
  return argv;
}
