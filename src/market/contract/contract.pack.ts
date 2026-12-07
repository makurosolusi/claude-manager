/** Division packs: a signed roster of agents pinned by version, hired in one step. Own canonical bytes (`kind:"pack"`) so an agent signature never verifies as a pack. */
import { importPublicKey } from "./contract.signature.ts";
import { SIGNING_ALG, type AgentIcon } from "./contract.types.ts";

export const PACK_MEMBERS_MAX = 15;
export const PACK_NAME_MAX = 60;
export const PACK_PURPOSE_MAX = 200;
export const PACK_RULES_MAX = 1000;
export const PACK_ROSTER_MAX = 50;
export const ROSTER_NAME_MAX = 64;
export const ROSTER_ROLE_MAX = 200;
export const ROSTER_SOURCES = ["packaged", "bundled", "claude-code"] as const;
export type RosterSource = (typeof ROSTER_SOURCES)[number];

/** One seat in a division's full team. `packaged` seats are in `members` (listingId, version); `bundled` ones ship with claude-manager (`version` = the claude-manager version that published it); `claude-code` ones are Claude Code built-ins. Not covered by the signature. */
export interface RosterEntry { name: string; source: RosterSource; listingId?: string; version?: string; role?: string }

export interface PackMember { id: string; version: string; sha256: string }

export interface PackManifest {
  /** "author/slug". */
  id: string;
  version: string;
  division: { name: string; purpose: string; rules: string };
  /** 1..PACK_MEMBERS_MAX, unique ids, each pinned to a published version. */
  members: PackMember[];
  createdAt: string;
  keyId: string;
}

export interface SignedPackManifest extends PackManifest {
  /** The full team of this version, when the author gave one. Unsigned: `members` stay the pinned, verified part. */
  roster?: RosterEntry[];
  /** Base64 Ed25519 signature over `canonicalPackBytes`. */
  signature: string;
}

/** One card in `GET /v1/packs`. */
export interface PackSummary {
  id: string;
  author: { handle: string; verified: boolean };
  name: string;
  purpose: string;
  category: string;
  tags: string[];
  latestVersion: string;
  /** Seats in the full team: the roster when there is one (plus any member it leaves out), else the packaged members. */
  members: number;
  /** Union of the members' tools. */
  tools: string[];
  downloads: number;
  createdAt: string;
  updatedAt: string;
}

/** A roster entry as the market shows it; `withdrawn` hides the pack until a new version. */
export interface PackMemberView {
  id: string;
  version: string;
  title: string;
  author: string;
  icon: AgentIcon;
  tools: string[];
  rating: { average: number | null; count: number };
  status: "ok" | "archived" | "withdrawn";
}

/** `GET /v1/packs/{author}/{slug}`. */
export interface PackDetail extends PackSummary {
  rules: string;
  /** The full team in order; absent on versions published without one (then `memberList` is the whole team). */
  roster?: RosterEntry[];
  memberList: PackMemberView[];
  versions: { version: string; createdAt: string; changelog: string }[];
}

export interface PackListResponse { items: PackSummary[]; nextCursor: string | null }

/** The exact bytes a pack signature covers: compact JSON, fixed key order, UTF-8. Extra fields (incl. `signature`) never leak in. */
export function canonicalPackBytes(m: PackManifest): Uint8Array<ArrayBuffer> {
  const { id, version, division, members, createdAt, keyId } = m;
  return new TextEncoder().encode(JSON.stringify({
    kind: "pack", id, version,
    division: { name: division.name, purpose: division.purpose, rules: division.rules },
    members: members.map(({ id, version, sha256 }) => ({ id, version, sha256 })),
    createdAt, keyId,
  }));
}

export async function signPackManifest(m: PackManifest, privateKey: CryptoKey): Promise<SignedPackManifest> {
  const { id, version, division, members, createdAt, keyId } = m;
  const signature = Buffer.from(await crypto.subtle.sign(SIGNING_ALG, privateKey, canonicalPackBytes(m))).toString("base64");
  return { id, version, division, members, createdAt, keyId, signature };
}

/** True when `m.signature` is valid for `m` under `publicKeyB64`. The caller picks the key by `m.keyId`. */
export async function verifyPackSignature(m: SignedPackManifest, publicKeyB64: string): Promise<boolean> {
  const sig = Uint8Array.from(Buffer.from(m.signature, "base64"));
  return crypto.subtle.verify(SIGNING_ALG, await importPublicKey(publicKeyB64), sig, canonicalPackBytes(m));
}
