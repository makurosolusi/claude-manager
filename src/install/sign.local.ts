import { randomBytes } from "node:crypto";
import { closeSync, existsSync, mkdirSync, openSync, readSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { appDir } from "../app.paths.ts";
import { plainFile } from "../secrets/secrets.backend.ts";
import { type Ran, runTool } from "../secrets/secrets.run.ts";
import { storeSecret } from "../secrets/secrets.store.ts";
import { readJson, writeJson } from "../storage/json.file.ts";

// macOS privacy (TCC) remembers a program by its designated requirement. Ad hoc, that is the code hash, so every update
// is a new program and its grants (Full Disk Access) are lost. Signed with one per-machine self-signed identity it is
// `identifier "com.makuro.claude-manager" and certificate leaf = H"…"`, the same for every version on this Mac.
// The identity lives in a dedicated keychain under the app dir (never the login keychain), unlocked with a password kept
// in the secret store, so a headless `update` over ssh can sign without any prompt. See docs/signing.md.

/** The code identifier every macOS build carries, ad hoc or locally signed. */
export const CODE_SIGN_ID = "com.makuro.claude-manager";
/** The secret-store name of the dedicated signing keychain's password. */
export const SIGN_KEYCHAIN_SECRET = "claude-manager-signing-keychain";
const CERT_NAME = "claude-manager local code signing";
const CERT_DAYS = 3650 * 3;
const SIGN_TIMEOUT_MS = 60_000;
// LibreSSL in the base system: its PKCS#12 defaults are the ones `security import` reads (OpenSSL 3 would need -legacy).
const OPENSSL = "/usr/bin/openssl";
const MACHO_MAGICS = new Set([0xcffaedfe, 0xcefaedfe, 0xfeedfacf, 0xfeedface, 0xcafebabe]);

export const signDir = () => join(appDir(), "signing");
export const signKeychainPath = () => join(signDir(), "local-signing.keychain-db");
const identityPath = () => join(signDir(), "identity.json");

/** The local identity: the certificate's SHA-1 (what codesign takes) and the keychain holding it. */
export interface LocalIdentity { sha1: string; keychain: string; created: string }

/** Test seams: the process runner, the secret store and where the one warning line goes. */
export interface SignIo {
  run: (cmd: string[], stdin?: string) => Promise<Ran>;
  readSecret: (name: string) => Promise<string | null>;
  storeSecret: (name: string, value: string) => Promise<void>;
  warn: (msg: string) => void;
}

export const defaultSignIo = (): SignIo => ({
  run: (cmd, stdin = "") => runTool(cmd, stdin, SIGN_TIMEOUT_MS),
  // The file store, not the login keychain: that one is locked over ssh, and a headless update must still sign.
  readSecret: (name) => plainFile.read(name),
  storeSecret: (name, value) => storeSecret(name, value, { backend: plainFile, note: "password of the local code-signing keychain (docs/signing.md)" }),
  warn: (msg) => process.stderr.write(`${msg}\n`),
});

/** `codesign` arguments: the local identity when given, else ad hoc; the identifier is the stable one either way. */
export function codesignArgs(file: string, identity?: Pick<LocalIdentity, "sha1" | "keychain">): string[] {
  const sign = identity ? ["--keychain", identity.keychain, "--sign", identity.sha1] : ["--sign", "-"];
  return ["codesign", "--force", ...sign, "--identifier", CODE_SIGN_ID, file];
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

async function must(io: SignIo, what: string, cmd: string[], stdin?: string): Promise<Ran> {
  const r = await io.run(cmd, stdin);
  // `security -i` exits 0 after a failed line; its "returned -NNN" on stderr is the failure.
  if (r.code !== 0 || /returned -\d+/.test(r.err)) throw new Error(`${what}: exit ${r.code}${r.err.trim() ? `: ${r.err.trim().split("\n")[0]}` : ""}`);
  return r;
}

/** Fails unless `file` carries CODE_SIGN_ID and passes `codesign --verify --strict`. */
export async function verifySigned(file: string, io: Pick<SignIo, "run">): Promise<void> {
  const d = await io.run(["codesign", "-dv", file]);
  if (d.code !== 0 || !d.err.split("\n").includes(`Identifier=${CODE_SIGN_ID}`)) throw new Error(`${file} is not signed as ${CODE_SIGN_ID}`);
  const v = await io.run(["codesign", "--verify", "--strict", file]);
  if (v.code !== 0) throw new Error(`codesign --verify ${file}: ${v.err.trim()}`);
}

/** Makes the self-signed identity and its keychain once; later calls return the recorded one while its keychain and password exist. */
export async function ensureIdentity(io: SignIo): Promise<LocalIdentity> {
  const known = await readJson<LocalIdentity>(identityPath());
  if (known && existsSync(known.keychain) && (await io.readSecret(SIGN_KEYCHAIN_SECRET))) return known;
  const dir = signDir();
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
    await must(io, "create the signing certificate", [OPENSSL, "req", "-x509", "-newkey", "rsa:2048", "-nodes", "-keyout", key, "-out", cert, "-days", String(CERT_DAYS), "-config", cnf]);
    // The p12 password is the keychain's, read from stdin; never on a command line.
    await must(io, "package the signing identity", [OPENSSL, "pkcs12", "-export", "-inkey", key, "-in", cert, "-out", p12, "-name", CERT_NAME, "-passout", "stdin"], `${password}\n`);
    const fp = await must(io, "read the certificate fingerprint", [OPENSSL, "x509", "-in", cert, "-noout", "-fingerprint", "-sha1"]);
    const sha1 = /=([0-9A-F:]+)/i.exec(fp.out)?.[1]?.replace(/:/g, "").toUpperCase();
    if (!sha1 || sha1.length !== 40) throw new Error(`unexpected fingerprint output ${JSON.stringify(fp.out.trim())}`);
    await must(io, "create the signing keychain", ["security", "-i"], [
      `create-keychain -p ${password} ${quoted(kc)}`,
      `set-keychain-settings ${quoted(kc)}`, // no auto-lock timeout
      `unlock-keychain -p ${password} ${quoted(kc)}`,
      `import ${quoted(p12)} -k ${quoted(kc)} -P ${password} -T /usr/bin/codesign`,
      // lets codesign use the key without asking (no GUI on a headless Mac)
      `set-key-partition-list -S apple-tool:,apple:,codesign: -s -k ${password} ${quoted(kc)}`,
    ].join("\n") + "\n");
    const identity: LocalIdentity = { sha1, keychain: kc, created: new Date().toISOString() };
    await writeJson(identityPath(), identity);
    return identity;
  } finally {
    rmSync(work, { recursive: true, force: true }); // the private key exists only inside the keychain
  }
}

const listKeychains = async (io: SignIo) =>
  [...(await must(io, "list keychains", ["security", "list-keychains", "-d", "user"])).out.matchAll(/"([^"]+)"/g)].map((m) => m[1]!);

/** Signs with the local identity. codesign finds an identity only in a keychain on the search list, so ours is on it for this call only. */
async function signWithIdentity(file: string, id: LocalIdentity, io: SignIo): Promise<void> {
  const password = await io.readSecret(SIGN_KEYCHAIN_SECRET);
  if (!password) throw new Error(`secret ${SIGN_KEYCHAIN_SECRET} is missing`);
  await must(io, "unlock the signing keychain", ["security", "-i"], `unlock-keychain -p ${password} ${quoted(id.keychain)}\n`);
  const before = await listKeychains(io);
  const added = !before.includes(id.keychain);
  if (added) await must(io, "add the signing keychain to the search list", ["security", "list-keychains", "-d", "user", "-s", ...before, id.keychain]);
  try {
    await must(io, `sign ${file}`, codesignArgs(file, id));
  } finally {
    if (added) {
      const now = (await listKeychains(io)).filter((k) => k !== id.keychain);
      await must(io, "restore the keychain search list", ["security", "list-keychains", "-d", "user", "-s", ...now]);
    }
  }
}

/**
 * Signs a freshly installed macOS binary with the local identity and CODE_SIGN_ID. Never blocks an install: on any
 * failure it warns once and signs ad hoc with the same identifier; if that fails too it warns and leaves the file as is.
 * Returns how it ended up signed; "skipped" off macOS or for a non-Mach-O file.
 */
export async function signLocal(file: string, io: SignIo = defaultSignIo(), platform: string = process.platform): Promise<"local" | "adhoc" | "unsigned" | "skipped"> {
  if (platform !== "darwin" || !isMachO(file)) return "skipped";
  try {
    await signWithIdentity(file, await ensureIdentity(io), io);
    await verifySigned(file, io);
    return "local";
  } catch (err) {
    try {
      await must(io, `sign ${file} ad hoc`, codesignArgs(file));
      await verifySigned(file, io);
      io.warn(`local code signing failed (${(err as Error).message}); signed ad hoc as ${CODE_SIGN_ID}, so macOS privacy grants may not survive the next update`);
      return "adhoc";
    } catch (adhocErr) {
      io.warn(`code signing failed (${(err as Error).message}; ad hoc: ${(adhocErr as Error).message}); installed with the release's own signature`);
      return "unsigned";
    }
  }
}
