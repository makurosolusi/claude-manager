import { randomBytes } from "node:crypto";
import { closeSync, existsSync, mkdirSync, openSync, readdirSync, readSync, rmSync, writeFileSync } from "node:fs";
import { userInfo } from "node:os";
import { join } from "node:path";
import { appDir } from "../app.paths.ts";
import { plainFile } from "../secrets/secrets.backend.ts";
import { type Ran, runTool, scrub } from "../secrets/secrets.run.ts";
import { SIGN_KEYCHAIN_SECRET } from "../secrets/secrets.names.ts";
import { type AgentIo, SIGN_AGENT_TIMEOUT_MS, signViaAgent } from "./sign.agent.ts";
import { storeSecret } from "../secrets/secrets.store.ts";
import { withFileLock } from "../storage/file.lock.ts";
import { pidAlive } from "../storage/file.lock.owner.ts";
import { readJson, writeJson } from "../storage/json.file.ts";

// macOS privacy (TCC) remembers a program by its designated requirement. Ad hoc, that is the code hash, so every update
// is a new program and its grants (Full Disk Access) are lost. Signed with one per-machine self-signed identity it is
// `identifier "com.makuro.claude-manager" and certificate leaf = H"…"`, the same for every version on this Mac.
// The identity lives in a dedicated keychain under the app dir (never the login keychain), unlocked with a password kept
// in the secret store. codesign runs in the gui session through a one-shot agent (sign.agent.ts), so an `update` over
// ssh signs without any prompt while someone is logged in; with nobody logged in it signs ad hoc. See docs/signing.md.

/** The code identifier every macOS build carries, ad hoc or locally signed. */
export const CODE_SIGN_ID = "com.makuro.claude-manager";
export { SIGN_KEYCHAIN_SECRET };
const CERT_NAME = "Local code signing for claude-manager"; // not "claude-manager <word>": the hint checks read that as a command
const CERT_DAYS = 3650 * 3;
const SIGN_TIMEOUT_MS = 60_000;
/** Longest the whole local signing may take (lock wait, identity, agent); past it the binary is signed ad hoc. */
export const SIGN_DEADLINE_MS = 90_000;
/** The lock is held at most SIGN_DEADLINE_MS plus one tool timeout; older and its owner is gone or stuck. */
const LOCK_STALE_MS = SIGN_DEADLINE_MS + SIGN_TIMEOUT_MS;
/** Agent errors that mean the recorded identity or its keychain is unusable: missing item, wrong password, bad keychain. */
const IDENTITY_BROKEN = /could not be found in the keychain|no identity found|returned -2529[345]\b|returned -25300\b/i;
/** Of those, the ones that mean the keychain file itself is bad (wrong password, missing or invalid keychain). */
const KEYCHAIN_BROKEN = /returned -2529[345]\b/;
// LibreSSL in the base system: its PKCS#12 defaults are the ones `security import` reads (OpenSSL 3 would need -legacy).
const OPENSSL = "/usr/bin/openssl";
// Full paths: the service's PATH has folders anyone may write to.
const CODESIGN = "/usr/bin/codesign";
const SECURITY = "/usr/bin/security";
const MACHO_MAGICS = new Set([0xcffaedfe, 0xcefaedfe, 0xfeedfacf, 0xfeedface, 0xcafebabe]);

export const signDir = () => join(appDir(), "signing");
export const signKeychainPath = () => join(signDir(), "local-signing.keychain-db");
const identityPath = () => join(signDir(), "identity.json");

/** The local identity: the certificate's SHA-1 (what codesign takes) and the keychain holding it. */
export interface LocalIdentity { sha1: string; keychain: string; created: string }

/**
 * Test seams: the process runner (`timeoutMs`: what is left of the signing deadline), the secret store, the agent's clock
 * and domain, where the one warning line goes, the pid check for stale runs and the overall deadline.
 */
export interface SignIo {
  run: (cmd: string[], stdin?: string, timeoutMs?: number) => Promise<Ran>;
  agent?: Omit<AgentIo, "run">;
  readSecret: (name: string) => Promise<string | null>;
  storeSecret: (name: string, value: string) => Promise<void>;
  warn: (msg: string) => void;
  alive?: (pid: number) => boolean;
  deadlineMs?: number;
}

export const defaultSignIo = (): SignIo => ({
  run: (cmd, stdin = "", timeoutMs = SIGN_TIMEOUT_MS) => runTool(cmd, stdin, Math.min(timeoutMs, SIGN_TIMEOUT_MS)),
  // The file store, not the login keychain: that one is locked over ssh, and a headless update must still sign.
  readSecret: (name) => plainFile.read(name),
  storeSecret: (name, value) => storeSecret(name, value, { backend: plainFile, note: "password of the local code-signing keychain (docs/signing.md)" }),
  warn: (msg) => process.stderr.write(`${msg}\n`),
});

/** `codesign` arguments for an ad hoc signature with the stable identifier (the local identity signs in sign.agent.ts). */
export function codesignArgs(file: string): string[] {
  return [CODESIGN, "--force", "--sign", "-", "--identifier", CODE_SIGN_ID, file];
}

/** Env switch: `off` means never sign for real (set for every test process by test/test.preload.ts). */
export const LOCAL_SIGN_ENV = "CM_LOCAL_SIGN";

/**
 * True when real local signing must not run: CM_LOCAL_SIGN=off, or HOME is not the user's real home. A foreign HOME
 * (a temp dir) would otherwise leave its keychain in the real user keychain search list.
 */
export function localSignDisabled(env: Record<string, string | undefined> = process.env, realHome: string = userInfo().homedir): boolean {
  return env[LOCAL_SIGN_ENV] === "off" || env.HOME !== realHome;
}

/** True for a Mach-O file (thin or universal); anything else (a script stand-in, a Linux build) is never signed. */
export function isMachO(file: string): boolean {
  const fd = openSync(file, "r");
  try {
    const head = Buffer.alloc(4);
    return readSync(fd, head, 0, 4, 0) === 4 && MACHO_MAGICS.has(head.readUInt32BE(0));
  } finally {
    closeSync(fd);
  }
}

const quoted = (s: string) => {
  if (/["\n]/.test(s)) throw new Error(`path ${JSON.stringify(s)} cannot be passed to security -i`);
  return `"${s}"`;
};

/** Milliseconds left before `until`; throws once it has passed, so a slow step ends in the ad hoc fallback. */
function left(until: number, what: string): number {
  const ms = until - Date.now();
  if (ms <= 0) throw new Error(`${what}: past the ${SIGN_DEADLINE_MS / 1000} s signing deadline`);
  return ms;
}

/** Runs one step within the deadline; `secret` is scrubbed from any error text. */
async function must(io: SignIo, what: string, cmd: string[], opts: { until: number; stdin?: string; secret?: string }): Promise<Ran> {
  const r = await io.run(cmd, opts.stdin, left(opts.until, what));
  // `security -i` exits 0 after a failed line; its "returned -NNN" on stderr is the failure.
  if (r.code === 0 && !/returned -\d+/.test(r.err)) return r;
  const err = (opts.secret ? scrub(r.err, opts.secret) : r.err).trim().split("\n").filter(Boolean).slice(-2).join("; ");
  throw new Error(`${what}: exit ${r.code}${err ? `: ${err}` : ""}`);
}

/** The user keychain search list, as `security list-keychains -d user` prints it. */
async function searchList(io: SignIo, until: number): Promise<string[]> {
  const r = await must(io, "read the keychain search list", [SECURITY, "list-keychains", "-d", "user"], { until });
  return [...r.out.matchAll(/"([^"]+)"/g)].map((m) => m[1]!);
}

/** Removes `new-<pid>` work folders of killed runs: they can hold an unencrypted private key. */
function cleanStaleWork(dir: string, alive: (pid: number) => boolean): void {
  if (!existsSync(dir)) return;
  for (const name of readdirSync(dir)) {
    const pid = /^new-(\d+)$/.exec(name)?.[1];
    if (pid && !alive(Number(pid))) rmSync(join(dir, name), { recursive: true, force: true });
  }
}

/** Fails unless `file` carries `identifier` and passes `codesign --verify --strict`. */
export async function verifySigned(file: string, io: Pick<SignIo, "run">, identifier: string = CODE_SIGN_ID): Promise<void> {
  const d = await io.run([CODESIGN, "-dv", file]);
  if (d.code !== 0 || !d.err.split("\n").includes(`Identifier=${identifier}`)) throw new Error(`${file} is not signed as ${identifier}`);
  const v = await io.run([CODESIGN, "--verify", "--strict", file]);
  if (v.code !== 0) throw new Error(`codesign --verify ${file}: ${v.err.trim()}`);
}

/** The recorded local identity, or null before the first local signature. */
export const localIdentity = async (): Promise<LocalIdentity | null> => (await readJson<LocalIdentity>(identityPath())) ?? null;

/** Makes the self-signed identity and its keychain once; later calls return the recorded one while its keychain and password exist. */
export async function ensureIdentity(io: SignIo, until: number = Date.now() + SIGN_DEADLINE_MS): Promise<LocalIdentity> {
  const dir = signDir();
  cleanStaleWork(dir, io.alive ?? pidAlive);
  const known = await localIdentity();
  if (known && existsSync(known.keychain) && (await io.readSecret(SIGN_KEYCHAIN_SECRET))) return known;
  const kc = signKeychainPath();
  const work = join(dir, `new-${process.pid}`);
  mkdirSync(work, { recursive: true, mode: 0o700 });
  try {
    rmSync(kc, { force: true });
    const password = randomBytes(24).toString("hex");
    await io.storeSecret(SIGN_KEYCHAIN_SECRET, password);
    const cnf = join(work, "cert.cnf");
    writeFileSync(cnf, `[req]\ndistinguished_name=dn\nprompt=no\nx509_extensions=ext\n[dn]\nCN=${CERT_NAME}\n[ext]\nbasicConstraints=critical,CA:false\nkeyUsage=critical,digitalSignature\nextendedKeyUsage=critical,codeSigning\n`, { mode: 0o600 });
    const [key, cert, p12] = ["key.pem", "cert.pem", "id.p12"].map((f) => join(work, f)) as [string, string, string];
    await must(io, "create the signing certificate", [OPENSSL, "req", "-x509", "-newkey", "rsa:2048", "-nodes", "-keyout", key, "-out", cert, "-days", String(CERT_DAYS), "-config", cnf], { until });
    // The p12 password is the keychain's, read from stdin; never on a command line.
    await must(io, "package the signing identity", [OPENSSL, "pkcs12", "-export", "-inkey", key, "-in", cert, "-out", p12, "-name", CERT_NAME, "-passout", "stdin"], { until, stdin: `${password}\n`, secret: password });
    const fp = await must(io, "read the certificate fingerprint", [OPENSSL, "x509", "-in", cert, "-noout", "-fingerprint", "-sha1"], { until });
    const sha1 = /=([0-9A-F:]+)/i.exec(fp.out)?.[1]?.replace(/:/g, "").toUpperCase();
    if (!sha1 || sha1.length !== 40) throw new Error(`unexpected fingerprint output ${JSON.stringify(fp.out.trim())}`);
    // create-keychain may add the new keychain to the user's search list; the list is put back as it was.
    const before = await searchList(io, until);
    await must(io, "create the signing keychain", [SECURITY, "-i"], { until, secret: password, stdin: [
      `create-keychain -p ${password} ${quoted(kc)}`,
      `set-keychain-settings ${quoted(kc)}`, // no auto-lock timeout
      `unlock-keychain -p ${password} ${quoted(kc)}`,
      `import ${quoted(p12)} -k ${quoted(kc)} -P ${password} -T /usr/bin/codesign`,
      // lets codesign use the key without asking (no GUI on a headless Mac)
      `set-key-partition-list -S apple-tool:,apple:,codesign: -s -k ${password} ${quoted(kc)}`,
    ].join("\n") + "\n" });
    const after = await searchList(io, until);
    if (after.join("\n") !== before.join("\n")) await must(io, "restore the keychain search list", [SECURITY, "list-keychains", "-d", "user", "-s", ...before], { until });
    const identity: LocalIdentity = { sha1, keychain: kc, created: new Date().toISOString() };
    await writeJson(identityPath(), identity);
    return identity;
  } finally {
    rmSync(work, { recursive: true, force: true }); // the private key exists only inside the keychain
  }
}

/**
 * Signs with the local identity, through a one-shot agent in the gui session (src/install/sign.agent.ts). When the agent
 * reports the identity or keychain unusable, the record (and a bad keychain) is dropped so the next run makes a new one.
 */
async function signWithIdentity(file: string, id: LocalIdentity, io: SignIo, until: number, as: SignAs): Promise<void> {
  const password = await io.readSecret(SIGN_KEYCHAIN_SECRET);
  if (!password) throw new Error(`secret ${SIGN_KEYCHAIN_SECRET} is missing`);
  const timeoutMs = Math.min(io.agent?.timeoutMs ?? SIGN_AGENT_TIMEOUT_MS, left(until, "start the signing agent"));
  try {
    await signViaAgent(file, { ...id, ...as }, password, signDir(), { run: io.run, ...io.agent, timeoutMs });
  } catch (err) {
    const msg = (err as Error).message;
    if (IDENTITY_BROKEN.test(msg)) {
      rmSync(identityPath(), { force: true });
      if (KEYCHAIN_BROKEN.test(msg)) rmSync(id.keychain, { force: true });
      throw new Error(`${msg} (the local identity was dropped; the next install or update makes a new one)`, { cause: err });
    }
    throw err;
  }
}

/** What a signature carries; `runtime` adds the hardened runtime. */
type SignAs = { identifier: string; runtime?: true };

/** Makes or reuses the identity and signs with it, holding the signing lock so a concurrent install or update waits. */
async function signLocked(file: string, io: SignIo, until: number, as: SignAs = { identifier: CODE_SIGN_ID }): Promise<void> {
  const lock = join(signDir(), "sign.lock");
  await withFileLock(lock, async () => signWithIdentity(file, await ensureIdentity(io, until), io, until, as), { timeoutMs: left(until, "wait for the signing lock"), staleMs: LOCK_STALE_MS });
}

/**
 * Signs a freshly installed macOS binary with the local identity and CODE_SIGN_ID. Never blocks an install: on any
 * failure it warns once and signs ad hoc with the same identifier; if that fails too it warns and leaves the file as is.
 * Returns how it ended up signed; "skipped" off macOS or for a non-Mach-O file.
 */
export async function signLocal(file: string, io?: SignIo, platform: string = process.platform): Promise<"local" | "adhoc" | "unsigned" | "skipped"> {
  if (platform !== "darwin" || !isMachO(file)) return "skipped";
  // Real signing (security, launchctl) only with the real runner; an injected runner is a test fake and always runs.
  if (!io && localSignDisabled()) return "skipped";
  io ??= defaultSignIo();
  try {
    await signLocked(file, io, Date.now() + (io.deadlineMs ?? SIGN_DEADLINE_MS));
    await verifySigned(file, io);
    return "local";
  } catch (err) {
    try {
      await must(io, `sign ${file} ad hoc`, codesignArgs(file), { until: Date.now() + SIGN_TIMEOUT_MS });
      await verifySigned(file, io);
      io.warn(`local code signing failed (${(err as Error).message}); signed ad hoc as ${CODE_SIGN_ID}, so macOS privacy grants may not survive the next update`);
      return "adhoc";
    } catch (adhocErr) {
      io.warn(`code signing failed (${(err as Error).message}; ad hoc: ${(adhocErr as Error).message}); installed with the release's own signature`);
      return "unsigned";
    }
  }
}

/**
 * Signs an app bundle with the local identity and the hardened runtime. Unlike `signLocal` it throws on any failure and
 * never signs ad hoc: macOS would forget the app's permissions at its next update.
 */
export async function signBundle(app: string, identifier: string, io?: SignIo): Promise<void> {
  try {
    if (!io && localSignDisabled()) throw new Error(`local signing is off (${LOCAL_SIGN_ENV}=off, or HOME is not the user's own)`);
    const signIo = io ?? defaultSignIo();
    await signLocked(app, signIo, Date.now() + (signIo.deadlineMs ?? SIGN_DEADLINE_MS), { identifier, runtime: true });
    await verifySigned(app, signIo, identifier);
  } catch (err) {
    throw new Error(`could not sign ${app} as ${identifier}: ${(err as Error).message}`, { cause: err });
  }
}
