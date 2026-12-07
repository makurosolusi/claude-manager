import { assertBundle, assertTextContent } from "./contract/contract.bundle.ts";
import { checkAgentFile, checkBundleFile, verifyIndexSignature, verifyKeyRotation, verifyManifestSignature } from "./contract/contract.signature.ts";
import type { BundleFile, IndexResponse, SignedManifest, SigningKey, WellKnown } from "./contract/contract.types.ts";
import { frontmatterMap } from "../agents/agent.frontmatter.ts";
import { compareVersions } from "../update/update.service.ts";
import { MarketError, type MarketEntry } from "./market.types.ts";

const MAX_ROTATION_CHAIN = 16;
/** All the bundle checks read of a manifest: the label of its error messages (an agent file passes its own). */
type ManifestLabel = Pick<SignedManifest, "id" | "version">;
const FINGERPRINT_HEX = 32;

/** Short, human-comparable fingerprint of a public key: first 128 bits of its sha256 in groups of four hex digits. */
export function fingerprint(publicKeyB64: string): string {
  const hex = new Bun.CryptoHasher("sha256").update(Buffer.from(publicKeyB64, "base64")).digest("hex");
  return (hex.slice(0, FINGERPRINT_HEX).match(/.{4}/g) ?? []).join(" ");
}

/** The key to pin on add (trust on first use): the first key without a predecessor; later keys are verified through the chain. */
export function keyToPin(wk: WellKnown): SigningKey {
  return wk.signingKeys.find((k) => !k.rotatedFrom) ?? wk.signingKeys[0]!;
}

/** Refuses a market that needs a newer client than this one. */
export function assertClientSupported(wk: WellKnown, clientVersion: string): void {
  if (compareVersions(clientVersion, wk.minClientVersion) < 0)
    throw new MarketError("unsupported", `${wk.name} needs claude-manager ${wk.minClientVersion} or newer (this is ${clientVersion})`);
}

const KEY_CHANGED = (host: string, keyId: string) =>
  `${host}: unknown signing key "${keyId}": market key changed; re-add the market to trust the new key`;

/**
 * The public key (base64) to verify with for `keyId`: the pinned key itself, or a key the well-known lists whose
 * `rotatedFrom` chain leads to the pinned key with every `rotationSig` valid. Anything else is refused.
 */
export async function resolveKey(market: MarketEntry, wk: WellKnown, keyId: string): Promise<string> {
  if (keyId === market.keyId) return market.publicKey; // never the well-known's copy: the pin is what the owner confirmed
  const byId = new Map(wk.signingKeys.map((k) => [k.keyId, k]));
  const pinned: SigningKey = { keyId: market.keyId, alg: "Ed25519", publicKey: market.publicKey, validFrom: market.addedAt };
  const target = byId.get(keyId);
  let cur = target;
  for (let hop = 0; cur && hop < MAX_ROTATION_CHAIN; hop++) {
    const parent = cur.rotatedFrom === market.keyId ? pinned : cur.rotatedFrom ? byId.get(cur.rotatedFrom) : undefined;
    if (!parent || !(await verifyKeyRotation(cur, parent))) break; // every link must be signed by the key before it
    if (parent === pinned) return target!.publicKey;
    cur = parent;
  }
  throw new MarketError("key-unknown", KEY_CHANGED(new URL(market.url).host, keyId));
}

/** Frontmatter `tools` of an agent.md as a list: comma separated, commas inside `( )` kept. Undefined when the field is missing. */
export function frontmatterTools(text: string): string[] | undefined {
  const raw = frontmatterMap(text).tools;
  if (!raw) return undefined;
  const out: string[] = [];
  let depth = 0;
  let item = "";
  for (const ch of raw) {
    if (ch === "(") depth++;
    if (ch === ")") depth = Math.max(0, depth - 1);
    if (ch === "," && depth === 0) { out.push(item.trim()); item = ""; } else item += ch;
  }
  out.push(item.trim());
  return out.filter(Boolean);
}

/**
 * Verifies a downloaded version: size, sha256, manifest signature, then that the file's frontmatter `tools` equals the
 * manifest's (declared = enforced). Throws a MarketError and the caller writes nothing; resolves with the file text.
 */
export async function verifyVersion(market: MarketEntry, wk: WellKnown, manifest: SignedManifest, bytes: Uint8Array): Promise<string> {
  const host = new URL(market.url).host;
  const label = `${host}: ${manifest.id}@${manifest.version}`;
  const file = checkAgentFile(manifest, bytes);
  if (!file.ok) throw new MarketError(file.reason, `${label}: downloaded file ${file.reason === "size" ? "size" : "sha256"} does not match the manifest`);
  const key = await resolveKey(market, wk, manifest.keyId);
  if (!(await verifyManifestSignature(manifest, key))) throw new MarketError("bad-signature", `${label}: manifest signature is not valid`);
  const text = new TextDecoder().decode(bytes);
  const tools = frontmatterTools(text);
  if (!tools || tools.join("\n") !== manifest.tools.join("\n"))
    throw new MarketError("tools-mismatch", `${label}: the file's tools (${tools?.join(", ") ?? "none"}) differ from the manifest (${manifest.tools.join(", ")})`);
  return text;
}

/** Verifies the index signature with the pinned key or a chained rotation; an unsigned index fails, so a mirror cannot hide a revocation. */
export async function verifyIndex(market: MarketEntry, wk: WellKnown, ix: IndexResponse): Promise<void> {
  const host = new URL(market.url).host;
  if (!ix.signature || !ix.keyId) throw new MarketError("index-unsigned", `${host}: the index is not signed, so its revocations cannot be trusted`);
  const key = await resolveKey(market, wk, ix.keyId);
  if (!(await verifyIndexSignature(ix, key))) throw new MarketError("bad-index-signature", `${host}: the index signature is not valid`);
}

/** The revocation covering `id`@`version` (a whole-agent entry has `version: null`), if any. */
export function revocationFor(revoked: IndexResponse["revoked"], id: string, version: string): IndexResponse["revoked"][number] | undefined {
  return revoked.find((r) => r.id === id && (r.version === null || r.version === version));
}

/** Throws "revoked" when `id`@`version` is in the (verified) revoked list. */
export function assertNotRevoked(revoked: IndexResponse["revoked"], id: string, version: string): void {
  const hit = revocationFor(revoked, id, version);
  if (hit) throw new MarketError("revoked", `${id}@${version} was revoked on ${hit.at}: ${hit.reason}`);
}

/** The agent's own name: front-matter `name`, else the slug of its id. A bundled skill must carry this name. */
export function upstreamName(text: string, id: string): string {
  return frontmatterMap(text).name?.trim() || id.split("/")[1]!;
}

/** Refuses a file list that breaks the bundle rules (paths, caps, modes, SKILL.md); run before any file is fetched. No files = no bundle. */
export function checkBundleEntries(manifest: SignedManifest): void {
  if (!manifest.files?.length) return;
  try {
    assertBundle(manifest.files ?? []);
  } catch (err) {
    throw new MarketError("bad-bundle", `${manifest.id}@${manifest.version}: ${(err as Error).message}`, { cause: err });
  }
}

/** Checks the bytes of one bundle file against its manifest entry (size, sha256, UTF-8 text); nothing is cached before this passes. */
export function checkBundleBytes(manifest: ManifestLabel, entry: BundleFile, bytes: Uint8Array): void {
  const label = `${manifest.id}@${manifest.version}: ${entry.path}`;
  const r = checkBundleFile(entry, bytes);
  if (!r.ok) throw new MarketError(r.reason, `${label}: downloaded file ${r.reason === "size" ? "size" : "sha256"} does not match the manifest`);
  try {
    assertTextContent(bytes, entry.path);
  } catch (err) {
    throw new MarketError("bad-bundle", `${label}: ${(err as Error).message}`, { cause: err });
  }
}

/** SKILL.md must be named like the agent, and the agent's `skills` must list it (the skill is preloaded into the agent). */
export function checkSkillName(manifest: ManifestLabel, agentText: string, skillBytes: Uint8Array): void {
  const label = `${manifest.id}@${manifest.version}`;
  const name = upstreamName(agentText, manifest.id);
  const skill = frontmatterMap(new TextDecoder().decode(skillBytes)).name?.trim();
  if (skill !== name) throw new MarketError("bad-bundle", `${label}: SKILL.md is named "${skill ?? ""}" but the agent is "${name}"`);
  const skills = (frontmatterMap(agentText).skills ?? "").split(",").map((s) => s.trim());
  if (!skills.includes(name)) throw new MarketError("bad-bundle", `${label}: the agent's skills (${skills.filter(Boolean).join(", ") || "none"}) do not include "${name}"`);
}

/** Front-matter keys that give a skill rights beyond the agent's own tools or run code on load (normalised: lowercase, `_` as `-`). */
const FORBIDDEN_SKILL_KEYS = ["allowed-tools", "hooks", "context", "agent"];

/**
 * Client-side rules for the bundled SKILL.md (the market checks them too): no front matter that grants tools, hooks, a forked
 * context or an agent; no `disable-model-invocation: true`; no duplicate keys (`name:` twice); no inline shell (a bang before a backtick, or a fence of 3+ backticks followed by a bang).
 */
export function checkSkillRules(manifest: ManifestLabel, skillBytes: Uint8Array): void {
  const label = `${manifest.id}@${manifest.version}: SKILL.md`;
  const text = new TextDecoder().decode(skillBytes);
  const lines = text.replace(/^﻿/, "").split(/\r?\n/);
  const end = lines[0]?.trim() === "---" ? lines.findIndex((l, i) => i > 0 && l.trim() === "---") : -1;
  const seen = new Set<string>();
  for (const line of end < 0 ? [] : lines.slice(1, end)) {
    const m = /^([A-Za-z][\w-]*):\s*(.*)$/.exec(line);
    if (!m) continue;
    const key = m[1]!.toLowerCase().replaceAll("_", "-");
    const value = m[2]!.trim().replace(/^["']|["']$/g, "").toLowerCase();
    if (FORBIDDEN_SKILL_KEYS.includes(key) || (key === "disable-model-invocation" && /^(true|yes|on)$/.test(value)))
      throw new MarketError("bad-bundle", `${label}: front matter "${m[1]}" is not allowed in a market skill`);
    if (seen.has(key)) throw new MarketError("bad-bundle", `${label}: front matter key "${m[1]}" appears twice`);
    seen.add(key);
  }
  if (text.includes("!" + "`") || /`{3,}!/.test(text)) throw new MarketError("bad-bundle", `${label}: inline shell commands are not allowed in a market skill`);
}
