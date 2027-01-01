import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { type Ran, scrub } from "../secrets/secrets.run.ts";
import { pidAlive } from "../storage/file.lock.owner.ts";

// codesign finds an identity only in a keychain on the user's search list, and in a launchd "Background" session (ssh)
// that list is ignored: only System.keychain is searched. A one-shot LaunchAgent in gui/<uid> runs in the Aqua session of
// the logged-in user, where it is honoured (spike, docs/signing.md). No gui session (nobody logged in): bootstrap fails
// and the caller signs ad hoc. The keychain password reaches the agent on its stdin file (0600), never on a command line.

/** Labels of the one-shot signing agents; each run adds a random suffix. */
export const SIGN_AGENT_PREFIX = "dev.claude-manager.sign.";
/** Longest wait for the agent to finish signing. */
export const SIGN_AGENT_TIMEOUT_MS = 60_000;
const POLL_MS = 100;
const LAUNCHCTL = "/bin/launchctl"; // a full path: the service's PATH has folders anyone may write to
/** launchd gives agents a bare environment; the script needs only the system tools. */
const AGENT_PATH = "/usr/bin:/bin:/usr/sbin:/sbin";

/**
 * Run by the agent: `sign.sh <keychain> <sha1> <identifier> <file> <result> [runtime]`, password on stdin. Unlocks the keychain,
 * puts it on the user search list only when it was not there, signs, removes it again, then writes codesign's exit code
 * to <result> (the caller waits for that file) and its errors to <result>.err.
 */
export const SIGN_SCRIPT = `#!/bin/bash
KC=$1; SHA1=$2; ID=$3; FILE=$4; OUT=$5; RT=$6
code=70
ADDED=0
list() { /usr/bin/security list-keychains -d user | sed -e 's/^[[:space:]]*"//' -e 's/"$//'; }
finish() {
  if [ "$ADDED" = 1 ]; then
    NOW=(); while IFS= read -r k; do [ "$k" != "$KC" ] && NOW+=("$k"); done < <(list)
    /usr/bin/security list-keychains -d user -s \${NOW[@]+"\${NOW[@]}"} 2>>"$OUT.err" || code=71
  fi
  echo "$code" > "$OUT.tmp" && mv "$OUT.tmp" "$OUT"
}
trap finish EXIT
IFS= read -r PW || { echo "no password on stdin" >>"$OUT.err"; exit; }
printf 'unlock-keychain -p %s "%s"\\n' "$PW" "$KC" | /usr/bin/security -i >/dev/null 2>>"$OUT.err"
grep -q 'returned -' "$OUT.err" && exit
BEFORE=(); while IFS= read -r k; do BEFORE+=("$k"); done < <(list)
case "$(printf '%s\\n' \${BEFORE[@]+"\${BEFORE[@]}"})" in *"$KC"*) ;; *)
  ADDED=1
  /usr/bin/security list-keychains -d user -s \${BEFORE[@]+"\${BEFORE[@]}"} "$KC" 2>>"$OUT.err" || exit
esac
/usr/bin/codesign --force \${RT:+--options runtime} --keychain "$KC" --sign "$SHA1" --identifier "$ID" "$FILE" 2>>"$OUT.err"
code=$?
`;

const xml = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

/** The agent's plist: Aqua only, runs once at load, stdin from the password file, output to the run folder. */
export function signAgentPlist(label: string, args: string[], stdinFile: string, logFile: string): string {
  const strings = args.map((a) => `<string>${xml(a)}</string>`).join("");
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>Label</key><string>${xml(label)}</string>
  <key>ProgramArguments</key><array>${strings}</array>
  <key>LimitLoadToSessionType</key><string>Aqua</string>
  <key>RunAtLoad</key><true/>
  <key>ProcessType</key><string>Interactive</string>
  <key>EnvironmentVariables</key><dict><key>PATH</key><string>${AGENT_PATH}</string></dict>
  <key>StandardInPath</key><string>${xml(stdinFile)}</string>
  <key>StandardOutPath</key><string>${xml(logFile)}</string>
  <key>StandardErrorPath</key><string>${xml(logFile)}</string>
</dict></plist>
`;
}

/** What the agent signer needs from outside: the process runner (launchctl), the clock and the gui domain. */
export interface AgentIo {
  run: (cmd: string[], stdin?: string) => Promise<Ran>;
  sleep?: (ms: number) => Promise<void>;
  domain?: string;
  timeoutMs?: number;
}

const firstLine = (s: string) => s.trim().split("\n")[0] ?? "";
/** The agent's error lines on one line, with the password scrubbed; enough for the caller to tell what broke. */
const errText = (s: string, password: string) => scrub(s, password).trim().split("\n").filter(Boolean).slice(0, ERR_LINES).join("; ");
const ERR_LINES = 4;
const defaultDomain = () => `gui/${process.getuid?.() ?? 0}`;
/** launchctl bootout exit codes for "not loaded": it already exited and launchd dropped it. */
const NOT_LOADED = new Set([0, 3, 113]);

/** `<prefix><pid>-<hex>`: the pid of the process that started the agent, or null for another name. */
export function agentOwner(name: string): number | null {
  const m = new RegExp(`^${SIGN_AGENT_PREFIX.replace(/\./g, "\\.")}(\\d+)-[0-9a-f]+$`).exec(name);
  return m ? Number(m[1]) : null;
}

/**
 * Boots out and removes the agents and run folders a killed signing left behind (their owner pid is gone): a run
 * folder holds the keychain password. Never throws; what it cannot clean is reported on stderr.
 */
export async function cleanStaleAgents(workDir: string, io: Pick<AgentIo, "run" | "domain">, alive: (pid: number) => boolean = pidAlive): Promise<string[]> {
  const domain = io.domain ?? defaultDomain();
  const names = existsSync(workDir) ? readdirSync(workDir) : [];
  const stale = names.filter((n) => { const pid = agentOwner(n); return pid !== null && !alive(pid); });
  for (const label of stale) {
    const out = await io.run([LAUNCHCTL, "bootout", `${domain}/${label}`]);
    if (!NOT_LOADED.has(out.code)) process.stderr.write(`could not boot out the stale signing agent ${label}: exit ${out.code}: ${firstLine(out.err)}\n`);
    rmSync(join(workDir, label), { recursive: true, force: true });
  }
  return stale;
}

/** Signs `file` with the identity `sha1` in `keychain` through a one-shot gui-domain agent; throws when it cannot. */
export async function signViaAgent(file: string, id: { sha1: string; keychain: string; identifier: string; runtime?: true }, password: string, workDir: string, io: AgentIo): Promise<void> {
  const domain = io.domain ?? defaultDomain();
  await cleanStaleAgents(workDir, io);
  const label = `${SIGN_AGENT_PREFIX}${process.pid}-${randomBytes(4).toString("hex")}`;
  const dir = join(workDir, label);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const [script, stdin, plist, result, log] = ["sign.sh", "stdin", `${label}.plist`, "result", "agent.log"].map((f) => join(dir, f)) as [string, string, string, string, string];
  let loaded = false;
  try {
    writeFileSync(script, SIGN_SCRIPT, { mode: 0o700 });
    writeFileSync(stdin, `${password}\n`, { mode: 0o600 });
    writeFileSync(plist, signAgentPlist(label, ["/bin/bash", script, id.keychain, id.sha1, id.identifier, file, result, ...(id.runtime ? ["runtime"] : [])], stdin, log), { mode: 0o600 });
    const boot = await io.run([LAUNCHCTL, "bootstrap", domain, plist]);
    if (boot.code !== 0) throw new Error(`no gui login session to sign in (launchctl bootstrap ${domain}: exit ${boot.code}: ${firstLine(boot.err)})`);
    loaded = true;
    const sleep = io.sleep ?? ((ms: number) => Bun.sleep(ms));
    const deadline = Date.now() + (io.timeoutMs ?? SIGN_AGENT_TIMEOUT_MS);
    while (!existsSync(result) && Date.now() < deadline) await sleep(POLL_MS);
    if (!existsSync(result)) throw new Error(`the signing agent ${label} did not finish within ${io.timeoutMs ?? SIGN_AGENT_TIMEOUT_MS} ms`);
    const code = readFileSync(result, "utf8").trim();
    if (code !== "0") {
      const err = existsSync(`${result}.err`) ? errText(readFileSync(`${result}.err`, "utf8"), password) : "";
      throw new Error(`codesign in the signing agent: exit ${code}${err ? `: ${err}` : ""}`);
    }
  } finally {
    if (loaded) {
      const out = await io.run([LAUNCHCTL, "bootout", `${domain}/${label}`]);
      if (!NOT_LOADED.has(out.code)) process.stderr.write(`could not boot out the signing agent ${label}: exit ${out.code}: ${firstLine(out.err)}\n`);
    }
    rmSync(dir, { recursive: true, force: true }); // the password file goes with it
  }
}
