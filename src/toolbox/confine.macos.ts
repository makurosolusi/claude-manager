import { dirname } from "node:path";
import { LOCKED_NAMES, namesPattern, SECRET_NAMES } from "./toolbox.names";
import type { ConfineSpec } from "./toolbox.types";

export const SANDBOX_EXEC = "/usr/bin/sandbox-exec";

// Known limit: any process of this user can read the environment of the others (sysctl kern.procargs2); no profile stops it.

const SYSTEM_READ = ["/usr", "/bin", "/sbin", "/System", "/Library/Apple", "/private/var/db/dyld", "/private/var/db/timezone", "/private/var/select"];
/** Never all of /dev: it holds the owner's terminals. */
const DEVICES = `${["null", "zero", "random", "urandom", "tty"].map((d) => `(literal "/dev/${d}")`).join(" ")} (subpath "/dev/fd")`;
/** Links into /private, and /dev, that must be seen to be followed. */
const SEEN = ["/etc", "/tmp", "/var", "/dev"];

/**
 * Matches `names` only below `folder`: its own path may well contain one (a project under `.claude/worktrees`).
 * The folder is skipped by counting its parts, so no path enters the profile text.
 */
const below = (folder: string, names: string[]) =>
  `^${"/[^/]+".repeat(folder.split("/").filter(Boolean).length)}(/[^/]+)*/${namesPattern(names)}(/|$)`;

/** `sandbox-exec` cannot read a longer string (it failed somewhere above 1020 bytes). */
const MAX_PATTERN = 1000;

/** `names` as one pattern each time, in as many as it takes to keep every one readable. */
function patterns(folder: string, names: string[]): string[] {
  const groups: string[][] = [];
  for (const name of names) {
    const last = groups.at(-1);
    if (last && Buffer.byteLength(below(folder, [...last, name])) <= MAX_PATTERN) last.push(name);
    else groups.push([name]);
  }
  return groups.map((group) => below(folder, group));
}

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
  if (spec.mark) params.push(["MARK", spec.mark]);
  const parents = [...new Set(params.flatMap(([, path]) => ancestors(path)))];
  const named = (prefix: string, paths: string[]) =>
    paths.map((path, i) => {
      params.push([`${prefix}${i}`, path]);
      return `(param "${prefix}${i}")`;
    });

  // /usr/local is third-party software and its settings; the runtime itself stays readable through its own literal.
  const system = SYSTEM_READ.map((p) => (p === "/usr" ? '(require-all (subpath "/usr") (require-not (subpath "/usr/local")))' : `(subpath "${p}")`)).join(" ");
  const folders = `(literal (param "RUNTIME")) (subpath (param "TOOL")) (subpath (param "WORK"))${project ? ' (subpath (param "PROJECT"))' : ""}`;
  const guarded: [string, string][] = [["WORK", spec.workDir], ...(project ? [["PROJECT", project] as [string, string]] : [])];
  const deny = (verbs: string, name: string, folder: string, names: string[]) =>
    patterns(folder, names).map((pattern) => `(deny ${verbs} (require-all (subpath (param "${name}")) (regex #"${pattern}")))`);

  const lines = [
    "(version 1)",
    "(deny default)",
    "(allow process-exec process-fork)",
    "(allow signal (target same-sandbox))",
    "(allow sysctl-read)",
    '(allow mach-lookup (global-name "com.apple.system.opendirectoryd.libinfo"))',
    `(allow file-read-metadata ${system} ${folders} ${SEEN.map((p) => `(literal "${p}")`).join(" ")} ${named("PARENT", parents).map((p) => `(literal ${p})`).join(" ")})`,
    `(allow file-read* (literal "/") ${system} ${DEVICES} ${folders}${spec.mark ? ' (literal (param "MARK"))' : ""})`,
    '(allow file-write* (subpath (param "WORK")) (literal "/dev/null") (literal "/dev/tty"))',
  ];
  if (project && spec.grant.project === "change") lines.push('(allow file-write* (subpath (param "PROJECT")))');
  // Last rule wins. The work folder is guarded too: a secret moved there stays unreadable, and nothing locked can be
  // prepared there and then moved into the project. The folders themselves stay: a link in their place would be followed.
  for (const [name, folder] of guarded) {
    lines.push(
      `(deny file-write* (literal (param "${name}")))`,
      ...deny("file-write*", name, folder, LOCKED_NAMES),
      ...deny("file-read* file-write*", name, folder, SECRET_NAMES),
    );
  }
  for (const path of named("LOCK", spec.lock ?? [])) lines.push(`(deny file-write* (subpath ${path}))`);
  for (const path of named("KEEP", spec.keep ?? [])) lines.push(`(deny file-write-unlink (literal ${path}))`);
  // The run's own proxy and nothing else: no other address, no DNS, no local socket.
  if (spec.grant.network && spec.proxyPort) {
    lines.push(
      `(allow network-outbound (remote ip4 "localhost:${Number(spec.proxyPort)}"))`,
      // The system's curl and openssl do not start without their settings and the public certificates.
      '(allow file-read-metadata (literal "/private") (literal "/private/etc") (literal "/private/etc/ssl"))',
      '(allow file-read* (literal "/private/etc/ssl/cert.pem") (literal "/private/etc/ssl/openssl.cnf") (subpath "/private/etc/ssl/certs"))',
    );
  }
  const profile = lines.join("\n");
  return { profile, argv: [SANDBOX_EXEC, ...params.flatMap(([k, v]) => ["-D", `${k}=${v}`]), "-p", profile, ...command] };
}
