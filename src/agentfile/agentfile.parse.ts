import pkg from "../../package.json" with { type: "json" };
import { frontmatterMap } from "../agents/agent.frontmatter.ts";
import { CliError } from "../cli.error.ts";
import { assertBundle, assertTextContent } from "../market/contract/contract.bundle.ts";
import { arr, ContractError, httpUrl, int, isoDate, KEBAB, obj, type Obj, semver, sha256, str } from "../market/contract/contract.check.ts";
import { sha256Hex } from "../market/contract/contract.signature.ts";
import { MAX_AGENT_FILE_BYTES, type SignedManifest } from "../market/contract/contract.types.ts";
import { parseSignedManifest } from "../market/contract/contract.validate.ts";
import type { PublishFile } from "../market/market.publish.files.ts";
import { MarketError } from "../market/market.types.ts";
import { checkSkillName, checkSkillRules } from "../market/market.verify.ts";

// A shared agent as one UTF-8 JSON file (`<name>.agent`, design: SCH/06-agent-file-design.md). It is recognised by its
// content, never by its name. Parsing checks the envelope, sizes, checksums and the same bundle and skill rules as the
// market; the market signature (when present) is checked at install, against the receiver's pinned key.

/** Agent files are refused above this size, before reading where the caller can. */
export const AGENT_FILE_MAX_BYTES = 4 * 1024 * 1024;
export const AGENT_FILE_FORMAT = "claude-manager/agent";
export const AGENT_FILE_VERSION = 1;
/** First claude-manager release that reads formatVersion 1; written into every export for the "needs ≥" message of older clients. */
export const AGENT_FILE_MIN_CLIENT = "3.16.0";
const NAME_MAX = 64;
const KEYS = ["format", "formatVersion", "minClientVersion", "exportedAt", "name", "agent", "files", "market"];
const FILE_KEYS = ["path", "size", "sha256", "mode", "content"];

export interface AgentFile {
  format: typeof AGENT_FILE_FORMAT;
  formatVersion: typeof AGENT_FILE_VERSION;
  minClientVersion: string;
  /** ISO time of the export: the version of an unsigned file. Not signed, so only informational on a signed one. */
  exportedAt: string;
  /** The agent's name at the sender. Not signed. */
  name: string;
  agent: { size: number; sha256: string; content: string };
  /** The bundled Agent Skill (sorted by path as exported); empty without one. */
  files: PublishFile[];
  /** Present when exported from a market version: the market's signed manifest, verbatim. */
  market?: { url: string; manifest: SignedManifest };
}

export const NOT_AGENT_FILE = "This is not a claude-manager agent file.";
export const DAMAGED = "The file is damaged or incomplete. Ask the sender to send it again.";
export const TOO_BIG = `Agent files are at most ${AGENT_FILE_MAX_BYTES / 1024 / 1024} MiB.`;

const notOurs = () => new CliError(NOT_AGENT_FILE, 1, "invalid", "not-agent-file");
const damaged = (detail?: string) => new CliError(detail ? `${DAMAGED} (${detail})` : DAMAGED, 1, "invalid", "damaged");
const bytesOf = (s: string) => new TextEncoder().encode(s);

function exactKeys(o: Obj, allowed: string[], at: string): void {
  const extra = Object.keys(o).find((k) => !allowed.includes(k));
  if (extra) throw new ContractError(at, `unknown key "${extra}"`);
}

/** `content` must hash to `sha256` and have `size` bytes. */
function checkContent(e: { size: number; sha256: string; content: string }, path: string): void {
  const bytes = bytesOf(e.content);
  if (bytes.byteLength !== e.size || sha256Hex(bytes) !== e.sha256) throw damaged(`damaged: ${path} does not match its checksum`);
  try {
    assertTextContent(bytes, path);
  } catch (err) {
    throw damaged(`${path}: ${(err as Error).message}`);
  }
}

function parseFile(v: unknown, p: string): PublishFile {
  const o = obj(v, p);
  exactKeys(o, FILE_KEYS, p);
  const content = str(o.content, `${p}.content`, { min: 0, max: MAX_AGENT_FILE_BYTES });
  return { path: str(o.path, `${p}.path`), size: int(o.size, `${p}.size`), sha256: sha256(o.sha256, `${p}.sha256`), mode: o.mode as PublishFile["mode"], content };
}

const stripContent = (files: PublishFile[]) => files.map(({ path, size, sha256: sha, mode }) => ({ path, size, sha256: sha, mode }));

/**
 * Parses and checks an agent file: the envelope (exact keys, formatVersion gate), every checksum, the bundle rules (paths,
 * caps, text only) and the SKILL.md rules. A signed file's manifest must match the content; its signature is not checked here.
 * Throws a CliError the owner can act on: not ours, damaged, too big, or needs a newer client.
 */
export function parseAgentFile(text: string, clientVersion: string = pkg.version): AgentFile {
  if (bytesOf(text).byteLength > AGENT_FILE_MAX_BYTES) throw new CliError(TOO_BIG, 1, "invalid", "too-big");
  const body = text.replace(/^﻿/, "");
  let raw: unknown;
  try {
    raw = JSON.parse(body);
  } catch {
    // A cut-off export still starts like one: say damaged, not "not ours".
    throw body.trimStart().startsWith("{") && body.includes(`"${AGENT_FILE_FORMAT}"`) ? damaged() : notOurs();
  }
  if (typeof raw !== "object" || raw === null || (raw as Obj).format !== AGENT_FILE_FORMAT) throw notOurs();
  const o = raw as Obj;
  if (o.formatVersion !== AGENT_FILE_VERSION) {
    const min = typeof o.minClientVersion === "string" ? o.minClientVersion.slice(0, 64) : "a newer version";
    throw new CliError(`This agent file needs claude-manager ≥ ${min} (you have ${clientVersion}). Run claude-manager update.`, 1, "invalid", "needs-update");
  }
  let file: AgentFile;
  try {
    exactKeys(o, KEYS, "file");
    const a = obj(o.agent, "agent");
    exactKeys(a, ["size", "sha256", "content"], "agent");
    file = {
      format: AGENT_FILE_FORMAT, formatVersion: AGENT_FILE_VERSION,
      minClientVersion: semver(o.minClientVersion, "minClientVersion"), exportedAt: isoDate(o.exportedAt, "exportedAt"),
      name: str(o.name, "name", { max: NAME_MAX, pattern: KEBAB }),
      agent: { size: int(a.size, "agent.size", 1, MAX_AGENT_FILE_BYTES), sha256: sha256(a.sha256, "agent.sha256"), content: str(a.content, "agent.content", { max: MAX_AGENT_FILE_BYTES }) },
      files: arr(o.files, "files", parseFile),
    };
    if (o.market !== undefined) {
      const m = obj(o.market, "market");
      exactKeys(m, ["url", "manifest"], "market");
      file.market = { url: httpUrl(m.url, "market.url"), manifest: parseSignedManifest(m.manifest, "market.manifest") };
    }
    if (file.files.length) assertBundle(file.files);
  } catch (err) {
    if (err instanceof ContractError) throw damaged(err.message);
    throw err;
  }
  checkContent(file.agent, "agent.md");
  for (const f of file.files) checkContent(f, f.path);
  const m = file.market?.manifest;
  if (m && (m.sha256 !== file.agent.sha256 || m.size !== file.agent.size || !Bun.deepEquals(m.files ?? [], stripContent(file.files))))
    throw damaged("the content does not match its signed manifest");
  checkSkill(file, m ?? { id: `agent-file/${file.name}`, version: file.exportedAt });
  return file;
}

/** SKILL.md rules of the market; a bundled agent, signed or not, must name itself in its front matter (the install maps its `skills` entry by that name, and an unsigned or unverified file has no market id to fall back on). */
function checkSkill(file: AgentFile, label: Pick<SignedManifest, "id" | "version">): void {
  const skill = file.files.find((f) => f.path === "SKILL.md");
  if (!skill) return;
  if (!frontmatterMap(file.agent.content).name?.trim()) throw damaged("agent.md has no name in its front matter");
  try {
    checkSkillRules(label, bytesOf(skill.content));
    checkSkillName(label, file.agent.content, bytesOf(skill.content));
  } catch (err) {
    if (err instanceof MarketError) throw new CliError(err.message, 1, "invalid", "bad-bundle");
    throw err;
  }
}
