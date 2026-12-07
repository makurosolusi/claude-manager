/** Runtime parsers for the pack shapes; same rules as contract.validate.ts (known fields only, fresh objects). */
import { agentId, arr, base64, ContractError, handle, int, isoDate, KEBAB, KEY_ID, nullable, obj, oneOf, semver, sha256, str, bool, tool } from "./contract.check.ts";
import {
  PACK_MEMBERS_MAX, PACK_NAME_MAX, PACK_ROSTER_MAX, ROSTER_NAME_MAX, ROSTER_ROLE_MAX, ROSTER_SOURCES, PACK_PURPOSE_MAX, PACK_RULES_MAX,
  type PackDetail, type PackListResponse, type PackMember, type PackMemberView, type PackSummary, type RosterEntry, type SignedPackManifest,
} from "./contract.pack.ts";
import { parseIcon } from "./contract.validate.ts";

const SIGNATURE_BYTES = 64;
const tools = (v: unknown, p: string) => arr(v, p, tool, 0, 1024);

function parseMember(v: unknown, p: string): PackMember {
  const o = obj(v, p);
  return { id: agentId(o.id, `${p}.id`), version: semver(o.version, `${p}.version`), sha256: sha256(o.sha256, `${p}.sha256`) };
}

const ROSTER_NAME = /^[A-Za-z0-9][A-Za-z0-9 ._-]*$/;

function parseRosterEntry(v: unknown, p: string): RosterEntry {
  const o = obj(v, p);
  const source = oneOf(o.source, `${p}.source`, ROSTER_SOURCES);
  const e: RosterEntry = { name: str(o.name, `${p}.name`, { max: ROSTER_NAME_MAX, pattern: ROSTER_NAME }), source };
  if (source === "packaged") e.listingId = agentId(typeof o.listingId === "string" ? o.listingId.toLowerCase() : o.listingId, `${p}.listingId`);
  if (o.version !== undefined) e.version = semver(o.version, `${p}.version`);
  if (o.role !== undefined) e.role = str(o.role, `${p}.role`, { max: ROSTER_ROLE_MAX });
  return e;
}

/** A division's full team: 0..PACK_ROSTER_MAX entries (known fields only; `listingId` only on packaged ones, lower-cased). */
export const parseRoster = (v: unknown, p = "roster"): RosterEntry[] => arr(v, p, parseRosterEntry, 0, PACK_ROSTER_MAX);

export function parseSignedPackManifest(v: unknown, p = "pack"): SignedPackManifest {
  const o = obj(v, p);
  const d = obj(o.division, `${p}.division`);
  const members = arr(o.members, `${p}.members`, parseMember, 1, PACK_MEMBERS_MAX);
  const seen = new Set<string>();
  for (const [i, m] of members.entries()) {
    if (seen.has(m.id)) throw new ContractError(`${p}.members[${i}].id`, `duplicate member ${m.id}`);
    seen.add(m.id);
  }
  return {
    id: agentId(o.id, `${p}.id`),
    version: semver(o.version, `${p}.version`),
    division: {
      name: str(d.name, `${p}.division.name`, { max: PACK_NAME_MAX }),
      purpose: str(d.purpose, `${p}.division.purpose`, { max: PACK_PURPOSE_MAX }),
      rules: str(d.rules, `${p}.division.rules`, { min: 0, max: PACK_RULES_MAX }),
    },
    members,
    createdAt: isoDate(o.createdAt, `${p}.createdAt`),
    keyId: str(o.keyId, `${p}.keyId`, { pattern: KEY_ID }),
    ...(o.roster === undefined ? {} : { roster: parseRoster(o.roster, `${p}.roster`) }),
    signature: base64(o.signature, `${p}.signature`, SIGNATURE_BYTES),
  };
}

const rating = (v: unknown, p: string) => {
  const r = obj(v, p);
  return {
    average: nullable(r.average, `${p}.average`, (x, q) => {
      if (typeof x !== "number" || x < 1 || x > 5) throw new ContractError(q, "expected a number 1..5");
      return x;
    }),
    count: int(r.count, `${p}.count`),
  };
};

function summaryFields(o: Record<string, unknown>, p: string): PackSummary {
  const a = obj(o.author, `${p}.author`);
  return {
    id: agentId(o.id, `${p}.id`),
    author: { handle: handle(a.handle, `${p}.author.handle`), verified: bool(a.verified, `${p}.author.verified`) },
    name: str(o.name, `${p}.name`, { max: PACK_NAME_MAX }),
    purpose: str(o.purpose, `${p}.purpose`, { max: PACK_PURPOSE_MAX }),
    category: str(o.category, `${p}.category`, { max: 32, pattern: KEBAB }),
    tags: arr(o.tags, `${p}.tags`, (x, q) => str(x, q, { max: 32, pattern: KEBAB }), 0, 10),
    latestVersion: semver(o.latestVersion, `${p}.latestVersion`),
    members: int(o.members, `${p}.members`, 1, PACK_ROSTER_MAX + PACK_MEMBERS_MAX),
    tools: tools(o.tools, `${p}.tools`),
    downloads: int(o.downloads, `${p}.downloads`),
    createdAt: isoDate(o.createdAt, `${p}.createdAt`),
    updatedAt: isoDate(o.updatedAt, `${p}.updatedAt`),
  };
}

export function parsePackList(v: unknown, p = "packs"): PackListResponse {
  const o = obj(v, p);
  return {
    items: arr(o.items, `${p}.items`, (x, q) => summaryFields(obj(x, q), q), 0, 50),
    nextCursor: nullable(o.nextCursor, `${p}.nextCursor`, (x, q) => str(x, q, { max: 512 })),
  };
}

function parseMemberView(v: unknown, p: string): PackMemberView {
  const o = obj(v, p);
  return {
    id: agentId(o.id, `${p}.id`),
    version: semver(o.version, `${p}.version`),
    title: str(o.title, `${p}.title`, { max: 80 }),
    author: handle(o.author, `${p}.author`),
    icon: parseIcon(o.icon, `${p}.icon`),
    tools: tools(o.tools, `${p}.tools`),
    rating: rating(o.rating, `${p}.rating`),
    status: oneOf(o.status, `${p}.status`, ["ok", "archived", "withdrawn"] as const),
  };
}

export function parsePackDetail(v: unknown, p = "pack"): PackDetail {
  const o = obj(v, p);
  return {
    ...summaryFields(o, p),
    rules: str(o.rules, `${p}.rules`, { min: 0, max: PACK_RULES_MAX }),
    ...(o.roster === undefined ? {} : { roster: parseRoster(o.roster, `${p}.roster`) }),
    memberList: arr(o.memberList, `${p}.memberList`, parseMemberView, 1, PACK_MEMBERS_MAX),
    versions: arr(o.versions, `${p}.versions`, (x, q) => {
      const e = obj(x, q);
      return { version: semver(e.version, `${q}.version`), createdAt: isoDate(e.createdAt, `${q}.createdAt`), changelog: str(e.changelog, `${q}.changelog`, { min: 0, max: 2000 }) };
    }, 0, 20),
  };
}
