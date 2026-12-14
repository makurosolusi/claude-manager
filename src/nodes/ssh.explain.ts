import { cleanLine } from "./nodes.text.ts";
import type { SshResult } from "./nodes.ssh.ts";
import type { SshFailKind, SshTestResult } from "./nodes.view.types.ts";

const DETAIL_MAX = 200;
/** Exit status 127: the remote shell did not find the command. */
const EXIT_NOT_FOUND = 127;

interface Rule { kind: SshFailKind; match: (r: SshResult) => boolean; title: string; fix: string }
const has = (re: RegExp) => (r: SshResult): boolean => re.test(r.stderr);

// Order matters: a changed host key also prints "Host key verification failed.", and a timeout can follow a lookup line.
const RULES: Rule[] = [
  { kind: "hostkey-changed", match: has(/REMOTE HOST IDENTIFICATION HAS CHANGED|Offending .* key in/i), title: "The server's host key changed",
    fix: "If you did not reinstall that machine, stop: someone may be impersonating it. Otherwise remove the old line with `ssh-keygen -R <host>` and connect once by hand." },
  { kind: "hostkey", match: has(/Host key verification failed|No .* host key is known/i), title: "This server is not in your known hosts yet",
    fix: "Connect once in a terminal (`ssh <alias>`) and accept the host key, then test again." },
  { kind: "auth", match: (r) => r.authFailed || /Permission denied|Too many authentication failures/i.test(r.stderr), title: "The server refused your key",
    fix: "Load your key (`ssh-add`) or check the IdentityFile and user of this alias in ~/.ssh/config." },
  { kind: "dns", match: has(/Could not resolve hostname|Name or service not known|nodename nor servname/i), title: "The host name could not be found",
    fix: "Check the HostName of this alias in ~/.ssh/config, and your network or VPN." },
  { kind: "timeout", match: (r) => r.timedOut || /timed out/i.test(r.stderr), title: "The server did not answer in time",
    fix: "Check that the machine is on, reachable (VPN, firewall) and that the port is right." },
  { kind: "refused", match: has(/Connection refused/i), title: "The server refused the connection",
    fix: "Nothing is listening on that port: start sshd there, or fix the Port of this alias." },
  { kind: "network", match: has(/No route to host|Network is unreachable|Connection reset|Connection closed|Broken pipe/i), title: "The network path to the server is broken",
    fix: "Check your network or VPN, then try again." },
  { kind: "not-installed", match: (r) => r.code === EXIT_NOT_FOUND || /claude-manager: (command )?not found|No such file or directory.*claude-manager/i.test(r.stderr), title: "claude-manager is not installed on that machine",
    fix: "Install claude-manager there (it must be on the PATH of a non-interactive ssh shell, or in ~/.local/bin)." },
];

/** One short plain-text line of what ssh said (no markup, escapes or control characters), or null when it said nothing. */
function detailOf(stderr: string): string | null {
  const last = stderr.trim().split("\n").filter(Boolean).pop();
  return last ? cleanLine(last.replace(/[<>&]/g, " "), DETAIL_MAX) : null;
}

/** Turns one ssh call into plain words: why it failed and what to do about it. `status` stays null: the caller fills it from the reply. */
export function explainSsh(r: SshResult): SshTestResult {
  if (r.code === 0 && !r.timedOut) return { ok: true, kind: null, title: "Connected", fix: null, detail: null, status: null };
  const rule = RULES.find((x) => x.match(r));
  return { ok: false, kind: rule?.kind ?? "unknown", title: rule?.title ?? "The connection failed", fix: rule?.fix ?? "Run `ssh <alias>` in a terminal to see the full message.", detail: detailOf(r.stderr) ?? `exit ${r.code}`, status: null };
}
