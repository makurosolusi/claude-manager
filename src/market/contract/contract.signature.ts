/** Canonical bytes, sha256 and Ed25519 sign/verify for version manifests and key rotations (Web Crypto, built into Bun). */
import { sortFiles } from "./contract.bundle.ts";
import { SIGNING_ALG, type BundleFile, type IndexResponse, type SignedManifest, type SigningKey, type VersionManifest } from "./contract.types.ts";

const utf8 = (s: string) => new TextEncoder().encode(s);
const fromB64 = (s: string) => Uint8Array.from(Buffer.from(s, "base64"));
const toB64 = (b: ArrayBuffer) => Buffer.from(b).toString("base64");

/** Hex sha256 of `bytes` (agent.md as served). */
export const sha256Hex = (bytes: Uint8Array | string) => new Bun.CryptoHasher("sha256").update(bytes).digest("hex");

/**
 * The exact bytes a manifest signature covers: compact JSON, keys in this order, UTF-8.
 * `files` is appended last, sorted by path, only when non-empty. Built field by field so extra fields (including `signature`) never leak in.
 */
export function canonicalManifestBytes(m: VersionManifest): Uint8Array<ArrayBuffer> {
  const { id, version, sha256, size, tools, createdAt, keyId } = m;
  const files = m.files?.length ? { files: sortFiles(m.files).map(({ path, size, sha256, mode }) => ({ path, size, sha256, mode })) } : {};
  return utf8(JSON.stringify({ id, version, sha256, size, tools, createdAt, keyId, ...files }));
}

/** The bytes the old key signs to vouch for a rotated key. */
export function canonicalRotationBytes(k: Pick<SigningKey, "keyId" | "alg" | "publicKey" | "validFrom">): Uint8Array<ArrayBuffer> {
  const { keyId, alg, publicKey, validFrom } = k;
  return utf8(JSON.stringify({ keyId, alg, publicKey, validFrom }));
}

/**
 * The exact bytes an index signature covers: compact JSON `{etag, changed[], revoked[]}`, fixed key order at every level,
 * UTF-8. `signature` and `keyId` are never part of it.
 */
export function canonicalIndexBytes(ix: IndexResponse): Uint8Array<ArrayBuffer> {
  const { etag, changed, revoked } = ix;
  return utf8(JSON.stringify({
    etag,
    changed: changed.map(({ id, latestVersion, updatedAt }) => ({ id, latestVersion, updatedAt })),
    revoked: revoked.map(({ id, version, reason, at }) => ({ id, version, reason, at })),
  }));
}

export const importPublicKey = (publicKeyB64: string) =>
  crypto.subtle.importKey("raw", fromB64(publicKeyB64), SIGNING_ALG, true, ["verify"]);

/** Base64 raw public key of a private key (for building a SigningKey entry). */
export async function exportPublicKey(privateKey: CryptoKey): Promise<string> {
  const jwk = await crypto.subtle.exportKey("jwk", privateKey);
  if (!jwk.x) throw new Error(`exportPublicKey: key is not an exportable ${SIGNING_ALG} key`);
  return Buffer.from(jwk.x, "base64url").toString("base64");
}

export async function signManifest(m: VersionManifest, privateKey: CryptoKey): Promise<SignedManifest> {
  const { id, version, sha256, size, tools, createdAt, keyId } = m;
  const signature = toB64(await crypto.subtle.sign(SIGNING_ALG, privateKey, canonicalManifestBytes(m)));
  return { id, version, sha256, size, tools, createdAt, keyId, ...(m.files?.length ? { files: sortFiles(m.files) } : {}), signature };
}

/** True when `m.signature` is valid for `m` under `publicKeyB64`. The caller picks the key by `m.keyId`. */
export async function verifyManifestSignature(m: SignedManifest, publicKeyB64: string): Promise<boolean> {
  const key = await importPublicKey(publicKeyB64);
  return crypto.subtle.verify(SIGNING_ALG, key, fromB64(m.signature), canonicalManifestBytes(m));
}

export async function signKeyRotation(
  newKey: Pick<SigningKey, "keyId" | "alg" | "publicKey" | "validFrom">,
  oldPrivateKey: CryptoKey,
): Promise<string> {
  return toB64(await crypto.subtle.sign(SIGNING_ALG, oldPrivateKey, canonicalRotationBytes(newKey)));
}

/** True when `newKey` names `oldKey` as `rotatedFrom` and carries a valid `rotationSig` from it. */
export async function verifyKeyRotation(newKey: SigningKey, oldKey: SigningKey): Promise<boolean> {
  if (newKey.rotatedFrom !== oldKey.keyId || !newKey.rotationSig) return false;
  const key = await importPublicKey(oldKey.publicKey);
  return crypto.subtle.verify(SIGNING_ALG, key, fromB64(newKey.rotationSig), canonicalRotationBytes(newKey));
}

/** Checks downloaded agent.md bytes against the manifest: size first, then sha256. */
export function checkAgentFile(m: VersionManifest, bytes: Uint8Array): { ok: true } | { ok: false; reason: "size" | "sha256" } {
  if (bytes.byteLength !== m.size) return { ok: false, reason: "size" };
  if (sha256Hex(bytes) !== m.sha256) return { ok: false, reason: "sha256" };
  return { ok: true };
}

/** Checks downloaded bundle file bytes against its manifest entry: size first, then sha256. */
export function checkBundleFile(e: BundleFile, bytes: Uint8Array): { ok: true } | { ok: false; reason: "size" | "sha256" } {
  if (bytes.byteLength !== e.size) return { ok: false, reason: "size" };
  if (sha256Hex(bytes) !== e.sha256) return { ok: false, reason: "sha256" };
  return { ok: true };
}

/** Returns `ix` with `signature` and `keyId` added. */
export async function signIndex(ix: IndexResponse, privateKey: CryptoKey, keyId: string): Promise<IndexResponse> {
  const { etag, changed, revoked } = ix;
  return { etag, changed, revoked, signature: toB64(await crypto.subtle.sign(SIGNING_ALG, privateKey, canonicalIndexBytes(ix))), keyId };
}

/** True when `ix.signature` is valid for `ix` under `publicKeyB64` (false when unsigned). The caller picks the key by `ix.keyId`. */
export async function verifyIndexSignature(ix: IndexResponse, publicKeyB64: string): Promise<boolean> {
  if (!ix.signature) return false;
  return crypto.subtle.verify(SIGNING_ALG, await importPublicKey(publicKeyB64), fromB64(ix.signature), canonicalIndexBytes(ix));
}
