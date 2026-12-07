/**
 * Runtime parsers for every contract shape. Each returns a fresh object holding only the known fields, so unknown
 * fields a newer market adds are dropped (additive changes stay compatible) and nothing passes through unchecked.
 */
import {
  agentId, arr, base64, bool, ContractError, handle, httpUrl, int, isoDate, KEBAB, KEY_ID, license, nullable, obj,
  oneOf, optStr, semver, sha256, str, tool, type Obj,
} from "./contract.check.ts";
import { assertBundle, assertBundlePath, sortFiles } from "./contract.bundle.ts";
import {
  API_VERSION, BOT_ICON_IDS, BUNDLE_MODES, MAX_BUNDLE_FILES, ICON_COLORS, MARKET_JSON_SCHEMA, MAX_AGENT_FILE_BYTES, SIGNING_ALG, type AgentDetail, type AgentIcon,
  type AgentListResponse, type AgentRequires, type AgentSummary, type BundleFile, type ErrorResponse, type IndexResponse,
  type MarketJson, type SignedManifest, type SigningKey, type VersionEntry, type VersionManifest, type WellKnown,
} from "./contract.types.ts";

const ED25519_PUBLIC_KEY_BYTES = 32;
const ED25519_SIGNATURE_BYTES = 64;
const tag = (v: unknown, p: string) => str(v, p, { max: 32, pattern: KEBAB });
const keyId = (v: unknown, p: string) => str(v, p, { pattern: KEY_ID });
const text = (max: number) => (v: unknown, p: string) => str(v, p, { max });
const tools = (v: unknown, p: string) => arr(v, p, tool, 1, 64);

function parseBundleFile(v: unknown, p: string): BundleFile {
  const o = obj(v, p);
  const path = str(o.path, `${p}.path`, { max: 200 });
  assertBundlePath(path, `${p}.path`);
  return { path, size: int(o.size, `${p}.size`, 0, MAX_AGENT_FILE_BYTES), sha256: sha256(o.sha256, `${p}.sha256`), mode: oneOf(o.mode, `${p}.mode`, BUNDLE_MODES) };
}

/** Optional `files`: absent or empty gives `{}`; otherwise a validated bundle sorted by path. */
function parseFiles(v: unknown, p: string): { files?: BundleFile[] } {
  if (v === undefined) return {};
  const files = arr(v, p, parseBundleFile, 0, MAX_BUNDLE_FILES);
  if (!files.length) return {};
  assertBundle(files, p);
  return { files: sortFiles(files) };
}

export function parseIcon(v: unknown, p: string): AgentIcon {
  const o = obj(v, p);
  const kind = oneOf(o.kind, `${p}.kind`, ["curated", "png", "bot"] as const);
  if (kind === "png") return { kind, sha256: sha256(o.sha256, `${p}.sha256`) };
  if (kind === "bot") return { kind, name: oneOf(o.name, `${p}.name`, BOT_ICON_IDS), color: oneOf(o.color, `${p}.color`, ICON_COLORS) };
  return {
    kind,
    name: str(o.name, `${p}.name`, { max: 64, pattern: KEBAB }),
    color: oneOf(o.color, `${p}.color`, ICON_COLORS),
  };
}

export function parseRequires(v: unknown, p: string): AgentRequires {
  const o = obj(v, p);
  return {
    tools: tools(o.tools, `${p}.tools`),
    mcpServers: arr(o.mcpServers, `${p}.mcpServers`, text(128), 0, 32),
    models: arr(o.models, `${p}.models`, text(128), 0, 32),
    claudeCode: optStr(o.claudeCode, `${p}.claudeCode`, { max: 64, pattern: /^[<>=^~ ]*\d+\.\d+\.\d+[\w.+ <>=-]*$/ }),
  };
}

/** `market.json` sidecar. The id's author must be `author.handle`. */
export function parseMarketJson(v: unknown, p = "market.json"): MarketJson {
  const o = obj(v, p);
  const a = obj(o.author, `${p}.author`);
  const id = agentId(o.id, `${p}.id`);
  const author = { handle: handle(a.handle, `${p}.author.handle`), url: a.url === undefined ? undefined : httpUrl(a.url, `${p}.author.url`) };
  if (!id.startsWith(`${author.handle}/`)) throw new ContractError(`${p}.id`, "author part must equal author.handle");
  return {
    schema: oneOf(o.schema, `${p}.schema`, [MARKET_JSON_SCHEMA] as const),
    kind: oneOf(o.kind, `${p}.kind`, ["agent"] as const),
    type: oneOf(o.type, `${p}.type`, ["worker"] as const),
    id,
    version: semver(o.version, `${p}.version`),
    title: str(o.title, `${p}.title`, { max: 80 }),
    summary: str(o.summary, `${p}.summary`, { max: 280 }),
    author,
    license: license(o.license, `${p}.license`),
    category: tag(o.category, `${p}.category`),
    tags: arr(o.tags, `${p}.tags`, tag, 0, 10),
    persona: optStr(o.persona, `${p}.persona`, { max: 120 }),
    icon: parseIcon(o.icon, `${p}.icon`),
    requires: parseRequires(o.requires, `${p}.requires`),
    changelog: optStr(o.changelog, `${p}.changelog`, { max: 2000 }),
    homepage: o.homepage === undefined ? undefined : httpUrl(o.homepage, `${p}.homepage`),
    repository: o.repository === undefined ? undefined : httpUrl(o.repository, `${p}.repository`),
    sha256: o.sha256 === undefined ? undefined : sha256(o.sha256, `${p}.sha256`),
  };
}

function manifestFields(o: Obj, p: string): VersionManifest {
  return {
    id: agentId(o.id, `${p}.id`),
    version: semver(o.version, `${p}.version`),
    sha256: sha256(o.sha256, `${p}.sha256`),
    size: int(o.size, `${p}.size`, 1, MAX_AGENT_FILE_BYTES),
    tools: tools(o.tools, `${p}.tools`),
    createdAt: isoDate(o.createdAt, `${p}.createdAt`),
    keyId: keyId(o.keyId, `${p}.keyId`),
    ...parseFiles(o.files, `${p}.files`),
  };
}

/** Shape check only; `verifyManifestSignature` checks the signature itself. */
export function parseSignedManifest(v: unknown, p = "manifest"): SignedManifest {
  const o = obj(v, p);
  return { ...manifestFields(o, p), signature: base64(o.signature, `${p}.signature`, ED25519_SIGNATURE_BYTES) };
}

export function parseSigningKey(v: unknown, p: string): SigningKey {
  const o = obj(v, p);
  if ((o.rotatedFrom === undefined) !== (o.rotationSig === undefined))
    throw new ContractError(p, "rotatedFrom and rotationSig come together");
  return {
    keyId: keyId(o.keyId, `${p}.keyId`),
    alg: oneOf(o.alg, `${p}.alg`, [SIGNING_ALG] as const),
    publicKey: base64(o.publicKey, `${p}.publicKey`, ED25519_PUBLIC_KEY_BYTES),
    validFrom: isoDate(o.validFrom, `${p}.validFrom`),
    rotatedFrom: o.rotatedFrom === undefined ? undefined : keyId(o.rotatedFrom, `${p}.rotatedFrom`),
    rotationSig: o.rotationSig === undefined ? undefined : base64(o.rotationSig, `${p}.rotationSig`, ED25519_SIGNATURE_BYTES),
  };
}

/** `.well-known/agent-market.json`. Refuses any `apiVersion` but 1. */
export function parseWellKnown(v: unknown, p = "well-known"): WellKnown {
  const o = obj(v, p);
  if (o.apiVersion !== API_VERSION) throw new ContractError(`${p}.apiVersion`, `unsupported, this client speaks ${API_VERSION}`);
  return {
    apiVersion: API_VERSION,
    name: str(o.name, `${p}.name`, { max: 80 }),
    url: httpUrl(o.url, `${p}.url`),
    signingKeys: arr(o.signingKeys, `${p}.signingKeys`, parseSigningKey, 1, 16),
    minClientVersion: semver(o.minClientVersion, `${p}.minClientVersion`),
    revokedUrl: str(o.revokedUrl, `${p}.revokedUrl`, { max: 256, pattern: /^\// }),
  };
}

function summaryFields(o: Obj, p: string): AgentSummary {
  const a = obj(o.author, `${p}.author`);
  const r = obj(o.rating, `${p}.rating`);
  return {
    id: agentId(o.id, `${p}.id`),
    author: { handle: handle(a.handle, `${p}.author.handle`), verified: bool(a.verified, `${p}.author.verified`) },
    title: str(o.title, `${p}.title`, { max: 80 }),
    summary: str(o.summary, `${p}.summary`, { max: 280 }),
    category: tag(o.category, `${p}.category`),
    type: oneOf(o.type, `${p}.type`, ["worker"] as const),
    tags: arr(o.tags, `${p}.tags`, tag, 0, 10),
    icon: parseIcon(o.icon, `${p}.icon`),
    license: license(o.license, `${p}.license`),
    latestVersion: semver(o.latestVersion, `${p}.latestVersion`),
    tools: tools(o.tools, `${p}.tools`),
    ...(o.hasCode === undefined ? {} : { hasCode: bool(o.hasCode, `${p}.hasCode`) }),
    ...parseFiles(o.files, `${p}.files`),
    downloads: int(o.downloads, `${p}.downloads`),
    rating: {
      average: nullable(r.average, `${p}.rating.average`, (x, q) => {
        if (typeof x !== "number" || x < 1 || x > 5) throw new ContractError(q, "expected a number 1..5");
        return x;
      }),
      count: int(r.count, `${p}.rating.count`),
    },
    createdAt: isoDate(o.createdAt, `${p}.createdAt`),
    updatedAt: isoDate(o.updatedAt, `${p}.updatedAt`),
  };
}

const cursor = (v: unknown, p: string) => nullable(v, p, (x, q) => str(x, q, { max: 512 }));

export function parseAgentList(v: unknown, p = "agents"): AgentListResponse {
  const o = obj(v, p);
  return { items: arr(o.items, `${p}.items`, (x, q) => summaryFields(obj(x, q), q), 0, 50), nextCursor: cursor(o.nextCursor, `${p}.nextCursor`) };
}

function parseVersionEntry(v: unknown, p: string): VersionEntry {
  const o = obj(v, p);
  return {
    version: semver(o.version, `${p}.version`),
    sha256: sha256(o.sha256, `${p}.sha256`),
    size: int(o.size, `${p}.size`, 1, MAX_AGENT_FILE_BYTES),
    tools: tools(o.tools, `${p}.tools`),
    changelog: str(o.changelog, `${p}.changelog`, { min: 0, max: 2000 }),
    ...parseFiles(o.files, `${p}.files`),
    createdAt: isoDate(o.createdAt, `${p}.createdAt`),
    yanked: nullable(o.yanked, `${p}.yanked`, (x, q) => {
      const y = obj(x, q);
      return { at: isoDate(y.at, `${q}.at`), reason: str(y.reason, `${q}.reason`, { max: 500 }) };
    }),
  };
}

export function parseAgentDetail(v: unknown, p = "agent"): AgentDetail {
  const o = obj(v, p);
  return {
    ...summaryFields(o, p),
    persona: optStr(o.persona, `${p}.persona`, { max: 120 }),
    homepage: o.homepage === undefined ? undefined : httpUrl(o.homepage, `${p}.homepage`),
    repository: o.repository === undefined ? undefined : httpUrl(o.repository, `${p}.repository`),
    requires: parseRequires(o.requires, `${p}.requires`),
    versions: arr(o.versions, `${p}.versions`, parseVersionEntry, 0, 20),
    versionsCursor: cursor(o.versionsCursor, `${p}.versionsCursor`),
    archivedAt: o.archivedAt === undefined ? undefined : isoDate(o.archivedAt, `${p}.archivedAt`),
  };
}

export function parseIndex(v: unknown, p = "index"): IndexResponse {
  const o = obj(v, p);
  if ((o.signature === undefined) !== (o.keyId === undefined)) throw new ContractError(p, "signature and keyId come together");
  const sig = o.signature === undefined ? {} : { signature: base64(o.signature, `${p}.signature`, ED25519_SIGNATURE_BYTES), keyId: keyId(o.keyId, `${p}.keyId`) };
  return {
    etag: str(o.etag, `${p}.etag`, { max: 256 }),
    changed: arr(o.changed, `${p}.changed`, (x, q) => {
      const c = obj(x, q);
      return { id: agentId(c.id, `${q}.id`), latestVersion: semver(c.latestVersion, `${q}.latestVersion`), updatedAt: isoDate(c.updatedAt, `${q}.updatedAt`) };
    }, 0, 100_000),
    revoked: arr(o.revoked, `${p}.revoked`, (x, q) => {
      const r = obj(x, q);
      return {
        id: agentId(r.id, `${q}.id`),
        version: nullable(r.version, `${q}.version`, semver),
        reason: str(r.reason, `${q}.reason`, { max: 500 }),
        at: isoDate(r.at, `${q}.at`),
      };
    }, 0, 100_000),
    ...sig,
  };
}

export function parseError(v: unknown, p = "error"): ErrorResponse {
  const e = obj(obj(v, p).error, `${p}.error`);
  return {
    error: {
      code: str(e.code, `${p}.error.code`, { max: 64, pattern: /^[a-z][a-z0-9_]*$/ }),
      message: str(e.message, `${p}.error.message`, { max: 1000 }),
      field: optStr(e.field, `${p}.error.field`, { max: 128 }),
    },
  };
}
