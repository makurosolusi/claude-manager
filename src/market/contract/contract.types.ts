/**
 * Wire contract between agent-market and its clients (claude-manager). Copied verbatim into claude-manager:
 * keep this folder free of imports outside itself. Prose version: docs/contract.md.
 */

/** `/v1` and `.well-known` `apiVersion`. Bumped only for a breaking change, which also moves the path to `/v2`. */
export const API_VERSION = 1;
/** `market.json` `schema` value. */
export const MARKET_JSON_SCHEMA = 1;
/** Largest agent.md the market accepts and clients download. */
export const MAX_AGENT_FILE_BYTES = 256 * 1024;
/** Agent Skill bundle caps and allowed shapes (see docs/contract.md "Package format"). */
export const MAX_BUNDLE_FILES = 32;
export const MAX_BUNDLE_BYTES = 1024 * 1024;
export const BUNDLE_EXTENSIONS = [
  ".md", ".txt", ".json", ".yaml", ".yml", ".mjs", ".js", ".cjs", ".ts", ".py", ".sh", ".ps1", ".css", ".html", ".svg",
] as const;
/** Top-level folders of a bundle; the files are `SKILL.md` and `LICENSE*`. */
export const BUNDLE_DIRS = ["scripts", "references", "assets"] as const;
export const BUNDLE_MODES = ["0644", "0755"] as const;

/** One file of a bundle. `path` is relative to the skill folder; content is UTF-8 text. */
export interface BundleFile {
  path: string;
  size: number;
  /** Hex sha256 of the file bytes. */
  sha256: string;
  mode: (typeof BUNDLE_MODES)[number];
}

/** `GET /v1/agents` page size: default and cap. */
export const LIST_LIMIT_DEFAULT = 24;
export const LIST_LIMIT_MAX = 50;
/** Signature algorithm of every market signing key (Web Crypto name). */
export const SIGNING_ALG = "Ed25519";
/** Curated icon colours (paired with a lucide icon id). */
export const ICON_COLORS = [
  "slate", "red", "orange", "amber", "lime", "green", "teal", "cyan", "blue", "indigo", "violet", "pink",
] as const;
export type IconColor = (typeof ICON_COLORS)[number];

/** Bot faces a `bot` icon may name: the bot kit's BOT_IDS (src/web/bots, synced from the dashboard repo). Additive in /v1. */
export const BOT_ICON_IDS = [
  "manager", "architect", "researcher", "coder", "reviewer", "writer", "steward", "releaser", "tester", "debugger", "seo", "toolsmith", "critic",
  "sprout", "blaze", "nova", "bolt", "radio", "king", "angel", "imp", "rookie", "cozy",
  "knight", "aviator", "chef", "wizard", "kitty", "bunny", "whirly", "cyclops", "punk", "bow",
] as const;
export type BotIconId = (typeof BOT_ICON_IDS)[number];

export type AgentIcon =
  | { kind: "curated"; name: string; color: IconColor }
  | { kind: "png"; sha256: string }
  | { kind: "bot"; name: BotIconId; color: IconColor };

/** What the agent needs to run. `tools` must equal the agent.md frontmatter `tools`. */
export interface AgentRequires {
  tools: string[];
  mcpServers: string[];
  models: string[];
  /** Semver range of Claude Code, e.g. ">=2.1.0". */
  claudeCode?: string;
}

/** `market.json`: the author's sidecar next to agent.md in a package. Never read by Claude Code. */
export interface MarketJson {
  schema: 1;
  kind: "agent";
  /** v1 lists worker agents only (D11). */
  type: "worker";
  /** "author/slug". */
  id: string;
  version: string;
  title: string;
  summary: string;
  author: { handle: string; url?: string };
  /** SPDX expression; "NONE"/"NOASSERTION" refused. */
  license: string;
  category: string;
  tags: string[];
  persona?: string;
  icon: AgentIcon;
  requires: AgentRequires;
  changelog?: string;
  homepage?: string;
  repository?: string;
  /** Hex sha256 of agent.md. Computed by the market; an author-supplied value is ignored. */
  sha256?: string;
}

/** The signed part of a version. Canonical bytes: see `canonicalManifestBytes`. */
export interface VersionManifest {
  id: string;
  version: string;
  /** Hex sha256 of the agent.md bytes. */
  sha256: string;
  size: number;
  /** Frontmatter `tools`, in frontmatter order. */
  tools: string[];
  createdAt: string;
  keyId: string;
  /** Agent Skill files. Signed only when non-empty, so manifests without one keep their old signature. */
  files?: BundleFile[];
}

/** `GET /v1/agents/{author}/{slug}/versions/{v}`. */
export interface SignedManifest extends VersionManifest {
  /** Base64 Ed25519 signature over the canonical manifest bytes. */
  signature: string;
}

export interface SigningKey {
  keyId: string;
  alg: typeof SIGNING_ALG;
  /** Base64 of the raw 32-byte Ed25519 public key. */
  publicKey: string;
  validFrom: string;
  /** Set on a rotated key: the previous key, which signed this one (`rotationSig`). */
  rotatedFrom?: string;
  /** Base64 signature by `rotatedFrom` over `canonicalRotationBytes(this key)`. */
  rotationSig?: string;
}

/** `GET /.well-known/agent-market.json`. */
export interface WellKnown {
  apiVersion: typeof API_VERSION;
  name: string;
  url: string;
  signingKeys: SigningKey[];
  minClientVersion: string;
  revokedUrl: string;
}

/** One card in `GET /v1/agents`. */
export interface AgentSummary {
  id: string;
  author: { handle: string; verified: boolean };
  title: string;
  summary: string;
  category: string;
  type: "worker";
  tags: string[];
  icon: AgentIcon;
  license: string;
  latestVersion: string;
  /** Tools of the latest version. */
  tools: string[];
  /** True when the latest version carries script files that run on the user's machine. */
  hasCode?: boolean;
  /** Files of the latest version. */
  files?: BundleFile[];
  downloads: number;
  rating: { average: number | null; count: number };
  createdAt: string;
  updatedAt: string;
}

/** `GET /v1/agents?q=&category=&type=&tag=&sort=&cursor=&limit=`. `nextCursor` null on the last page. */
export interface AgentListResponse {
  items: AgentSummary[];
  nextCursor: string | null;
}

export interface VersionEntry {
  version: string;
  sha256: string;
  size: number;
  tools: string[];
  changelog: string;
  files?: BundleFile[];
  createdAt: string;
  yanked: { at: string; reason: string } | null;
}

/** `GET /v1/agents/{author}/{slug}`: versions newest first, at most 20, `versionsCursor` for more. */
export interface AgentDetail extends AgentSummary {
  persona?: string;
  homepage?: string;
  repository?: string;
  requires: AgentRequires;
  versions: VersionEntry[];
  versionsCursor: string | null;
  /** Only in the owner's or an admin's view of an archived bot (everyone else gets 410 `archived`). */
  archivedAt?: string;
}

/** `GET /v1/index?since=<etag>`: what changed since `since` (everything when omitted) plus every revocation. */
export interface IndexResponse {
  etag: string;
  changed: { id: string; latestVersion: string; updatedAt: string }[];
  /** `version` null = the whole agent is revoked. */
  revoked: { id: string; version: string | null; reason: string; at: string }[];
  /** Base64 Ed25519 signature over `canonicalIndexBytes` (every field except `signature` and `keyId`). Always served; optional only so older copies still parse. */
  signature?: string;
  /** Market key that made `signature`. Present with `signature`. */
  keyId?: string;
}

/** Body of every 4xx/5xx JSON response. */
export interface ErrorResponse {
  error: { code: string; message: string; field?: string };
}
