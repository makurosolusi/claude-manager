import { dirname } from "node:path";
import type { ConfineSpec } from "./toolbox.types";

export const SANDBOX_EXEC = "/usr/bin/sandbox-exec";

const SYSTEM_READ = ["/usr", "/bin", "/sbin", "/System", "/Library/Apple", "/private/var/db/dyld", "/private/var/db/timezone", "/private/var/select", "/dev"];
/** Links into /private that must be seen to be followed. */
const SYSTEM_LINKS = ["/etc", "/tmp", "/var"];

/** Names never readable or writable in the project or the work folder (the file system ignores case, so must we). */
const SECRET_NAMES = [String.raw`/\.[eE][nN][vV][^/]*(/|$)`, String.raw`\.([pP][eE][mM]|[kK][eE][yY]|[pP]12)$`];
const GIT_NAME = String.raw`/\.[gG][iI][tT](/|$)`;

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
  const guarded = ["WORK", ...(project ? ["PROJECT"] : [])];
  const within = (name: string, pattern: string) => `(require-all (subpath (param "${name}")) (regex #"${pattern}"))`;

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
  if (project && spec.grant.project === "change") lines.push('(allow file-write* (subpath (param "PROJECT")))', `(deny file-write* ${within("PROJECT", GIT_NAME)})`);
  // Last rule wins. The work folder is guarded too: a secret moved there out of the project stays unreadable.
  for (const name of guarded) for (const pattern of SECRET_NAMES) lines.push(`(deny file-read* file-write* ${within(name, pattern)})`);
  if (spec.grant.network) {
    // IP and the DNS resolver only: other local sockets (ssh agent, docker) stay closed.
    lines.push(
      '(allow network-outbound (remote ip) (literal "/private/var/run/mDNSResponder"))',
      "(allow system-socket)",
      '(allow mach-lookup (global-name "com.apple.dnssd.service") (global-name "com.apple.SystemConfiguration.configd") (global-name "com.apple.trustd.agent"))',
      '(allow file-read* (subpath "/private/etc"))',
    );
  }
  const profile = lines.join("\n");
  return { profile, argv: [SANDBOX_EXEC, ...params.flatMap(([k, v]) => ["-D", `${k}=${v}`]), "-p", profile, ...command] };
}
