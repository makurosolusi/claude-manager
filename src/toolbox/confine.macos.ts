import { dirname } from "node:path";
import { LOCKED_NAMES, namesPattern, SECRET_NAMES } from "./toolbox.names";
import type { ConfineSpec } from "./toolbox.types";

export const SANDBOX_EXEC = "/usr/bin/sandbox-exec";

const SYSTEM_READ = ["/usr", "/bin", "/sbin", "/System", "/Library/Apple", "/private/var/db/dyld", "/private/var/db/timezone", "/private/var/select", "/dev"];
/** Links into /private that must be seen to be followed. */
const SYSTEM_LINKS = ["/etc", "/tmp", "/var"];

/**
 * Matches `names` only below `folder`: its own path may well contain one (a project under `.claude/worktrees`).
 * The folder is skipped by counting its parts, so no path enters the profile text.
 */
const below = (folder: string, names: string[]) =>
  `^${"/[^/]+".repeat(folder.split("/").filter(Boolean).length)}(/[^/]+)*/${namesPattern(names)}(/|$)`;

/** Every folder above `path`, "/" included. */
function ancestors(path: string): string[] {
  const out: string[] = [];
  for (let p = dirname(path); ; p = dirname(p)) {
    out.push(p);
    if (p === dirname(p)) return out;
  }
}

/** The profile text and `sandbox-exec` argv that run `command` confined to `spec`. Paths travel only as -D params. */
export function macosConfinement(spec: ConfineSpec, command: string[]): { profile: string; argv: string[] } {
  const project = spec.grant.project === "none" ? undefined : spec.projectDir;
  const params: [string, string][] = [["RUNTIME", spec.runtime], ["TOOL", spec.toolDir], ["WORK", spec.workDir]];
  if (project) params.push(["PROJECT", project]);
  const parents = [...new Set(params.flatMap(([, path]) => ancestors(path)))];
  parents.forEach((path, i) => params.push([`PARENT${i}`, path]));

  const system = SYSTEM_READ.map((p) => `(subpath "${p}")`).join(" ");
  const folders = `(literal (param "RUNTIME")) (subpath (param "TOOL")) (subpath (param "WORK"))${project ? ' (subpath (param "PROJECT"))' : ""}`;
  const guarded: [string, string][] = [["WORK", spec.workDir], ...(project ? [["PROJECT", project] as [string, string]] : [])];
  const within = (name: string, folder: string, names: string[]) => `(require-all (subpath (param "${name}")) (regex #"${below(folder, names)}"))`;

  const lines = [
    "(version 1)",
    "(deny default)",
    "(allow process-exec process-fork)",
    "(allow signal (target same-sandbox))",
    "(allow sysctl-read)",
    '(allow mach-lookup (global-name "com.apple.system.opendirectoryd.libinfo"))',
    `(allow file-read-metadata ${system} ${folders} ${SYSTEM_LINKS.map((p) => `(literal "${p}")`).join(" ")} ${parents.map((_, i) => `(literal (param "PARENT${i}"))`).join(" ")})`,
    `(allow file-read* (literal "/") ${system} ${folders})`,
    '(allow file-write* (subpath (param "WORK")) (literal "/dev/null") (literal "/dev/tty"))',
  ];
  if (project && spec.grant.project === "change") lines.push('(allow file-write* (subpath (param "PROJECT")))');
  // Last rule wins. The work folder is guarded too: a secret moved there stays unreadable, and nothing locked can be
  // prepared there and then moved into the project.
  for (const [name, folder] of guarded) {
    lines.push(`(deny file-write* ${within(name, folder, LOCKED_NAMES)})`, `(deny file-read* file-write* ${within(name, folder, SECRET_NAMES)})`);
  }
  if (spec.grant.network) {
    // IP and the DNS resolver only: other local sockets (ssh agent, docker) stay closed. To the sandbox "localhost" is
    // every address of this computer (loopback, 0.0.0.0, its LAN address), so the deny closes its own servers.
    lines.push(
      '(allow network-outbound (remote ip) (literal "/private/var/run/mDNSResponder"))',
      '(deny network-outbound (remote ip "localhost:*"))',
      "(allow system-socket)",
      '(allow mach-lookup (global-name "com.apple.dnssd.service") (global-name "com.apple.SystemConfiguration.configd") (global-name "com.apple.trustd.agent"))',
      '(allow file-read* (subpath "/private/etc"))',
    );
  }
  const profile = lines.join("\n");
  return { profile, argv: [SANDBOX_EXEC, ...params.flatMap(([k, v]) => ["-D", `${k}=${v}`]), "-p", profile, ...command] };
}
