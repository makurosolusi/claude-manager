import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, win32 } from "node:path";
import { windowsPowerShellEnv } from "../machine/powershell.env.ts";
import { hostDir } from "./host.paths.ts";

// The Windows host pipe's shared secret (host.pipe.ts). Any local user can create a pipe name first, so both ends prove
// they know this key before any request: the host writes a fresh random one at each start, in the state dir under the
// owner's profile, and refuses to start when that file is readable by anyone but the owner, SYSTEM and Administrators.

/** Bytes of key material. */
export const HOST_KEY_BYTES = 32;
/** What a client or the host says when the other end can't prove it knows the key. */
export const IDENTITY_FAILED = "host identity check failed: another program may own the pipe";

/** SIDs that may hold the key besides the owner: SYSTEM and the Administrators group. */
const TRUSTED_SIDS = new Set(["S-1-5-18", "S-1-5-32-544"]);
const ACL_TIMEOUT_MS = 15_000;
// SIDs, not names: account names are localized ("Administratoren"), SIDs are not. Only Allow entries grant access. The
// rules come from .NET (GetAccessRules with SIDs as the identity type), and any error stops the script with a non-zero exit.
const ACL_SCRIPT = "$ErrorActionPreference = 'Stop'; $a = (Get-Item -LiteralPath $env:CM_KEY_PATH).GetAccessControl('Access'); "
  + "$u = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value; "
  + "$s = @($a.GetAccessRules($true, $true, [Security.Principal.SecurityIdentifier]) | Where-Object { $_.AccessControlType -eq 'Allow' } "
  + "| ForEach-Object { $_.IdentityReference.Value }); "
  + "ConvertTo-Json -Compress -InputObject @{ user = $u; sids = ($s -join ',') }"; // a joined string: Windows PowerShell 5.1 wraps arrays as {value, Count}

/** The key file of the host on pipe `pipePath`, one per pipe name so test hosts in one state dir don't share it. */
export const hostKeyPath = (pipePath: string, dir: string = hostDir()): string => join(dir, `${win32.basename(pipePath)}.key`);

/** Writes a fresh random key to `path` atomically (tmp + rename) and returns it. */
export function writeHostKey(path: string): Buffer {
  const key = randomBytes(HOST_KEY_BYTES);
  const tmp = `${path}.${process.pid}.tmp`;
  try {
    mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
    writeFileSync(tmp, key.toString("hex"), { mode: 0o600 });
    renameSync(tmp, path);
  } catch (err) {
    rmSync(tmp, { force: true });
    throw new Error(`write host key ${path}: ${(err as Error).message}`, { cause: err });
  }
  return key;
}

/** The key at `path`, or null when there is none (no host has started there). */
export function readHostKey(path: string): Buffer | null {
  let text: string;
  try {
    text = readFileSync(path, "utf8").trim();
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw new Error(`read host key ${path}: ${(err as Error).message}`, { cause: err });
  }
  if (!/^[0-9a-f]{64}$/.test(text)) throw new Error(`read host key ${path}: not a ${HOST_KEY_BYTES}-byte hex key`);
  return Buffer.from(text, "hex");
}

/** Why an ACL whose Allow entries name `sids` exposes the key, or null when only `userSid`, SYSTEM and Administrators hold it. */
export function aclProblem(sids: readonly string[], userSid: string): string | null {
  const others = [...new Set(sids.filter((s) => s !== userSid && !TRUSTED_SIDS.has(s)))];
  return others.length ? `it is also readable by ${others.join(", ")}` : null;
}

/** Runs argv with `env`; injectable so tests run anywhere. */
export type AclRun = (argv: string[], env: Record<string, string>) => { exitCode: number | null; stdout: string; stderr: string };
const runSync: AclRun = (argv, env) => {
  const r = Bun.spawnSync(argv, { env: { ...windowsPowerShellEnv(), ...env }, stdin: "ignore", stdout: "pipe", stderr: "pipe", windowsHide: true, timeout: ACL_TIMEOUT_MS });
  return { exitCode: r.exitCode, stdout: r.stdout.toString(), stderr: r.stderr.toString() };
};

/** Throws unless the key file's ACL grants access only to the owner, SYSTEM and Administrators (read with Get-Acl). */
export function checkKeyAcl(path: string, run: AclRun = runSync): void {
  const r = run(["powershell.exe", "-NoProfile", "-NonInteractive", "-Command", ACL_SCRIPT], { CM_KEY_PATH: path });
  if (r.exitCode !== 0) throw new Error(`check host key ${path}: Get-Acl exited ${r.exitCode}: ${r.stderr.trim().slice(0, 300)}`);
  let acl: { user?: unknown; sids?: unknown };
  try {
    acl = JSON.parse(r.stdout) as typeof acl;
  } catch (err) {
    throw new Error(`check host key ${path}: Get-Acl output is not JSON: ${(err as Error).message}`, { cause: err });
  }
  const sids = typeof acl.sids === "string" ? acl.sids.split(",").filter(Boolean) : [];
  if (typeof acl.user !== "string" || !sids.length) throw new Error(`check host key ${path}: Get-Acl gave no owner or entries (${r.stdout.trim().slice(0, 300)})`);
  const problem = aclProblem(sids, acl.user);
  if (problem) throw new Error(`host key ${path}: ${problem}; keep the state folder private to you (CLAUDE_MANAGER_HOME) and start again`);
}

/** HMAC-SHA256(key, label + nonce): `label` is "server" or "client", so one side's answer never serves for the other. */
export const proof = (key: Buffer, label: "server" | "client", nonce: string): Buffer => createHmac("sha256", key).update(label + nonce).digest();

/** True when the hex `answer` is the expected proof, compared in constant time. */
export function proofMatches(key: Buffer, label: "server" | "client", nonce: string, answer: string): boolean {
  const want = proof(key, label, nonce);
  const got = /^[0-9a-f]{64}$/.test(answer) ? Buffer.from(answer, "hex") : Buffer.alloc(0);
  return got.length === want.length && timingSafeEqual(got, want);
}

/** A fresh nonce, hex. */
export const nonce = (): string => randomBytes(32).toString("hex");
