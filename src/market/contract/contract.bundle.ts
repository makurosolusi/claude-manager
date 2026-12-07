/** Path, set and content rules for Agent Skill bundle files. Imports only from this folder (copied into claude-manager). */
import { ContractError } from "./contract.check.ts";
import {
  BUNDLE_DIRS, BUNDLE_EXTENSIONS, BUNDLE_MODES, MAX_AGENT_FILE_BYTES, MAX_BUNDLE_BYTES, MAX_BUNDLE_FILES, type BundleFile,
} from "./contract.types.ts";

const MAX_PATH_LENGTH = 200;
const MAX_PATH_DEPTH = 4;
const SEGMENT = /^[A-Za-z0-9._-]+$/;
const LICENSE_NAMES = ["LICENSE", "LICENSE.md", "LICENSE.txt"];
const WINDOWS_RESERVED = /^(CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])$/i;

/** Copy of `files` ordered by path (code-unit order, locale independent). */
export const sortFiles = (files: readonly BundleFile[]): BundleFile[] =>
  [...files].sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));

/** Throws a ContractError unless `path` is a safe, allowed bundle path. */
export function assertBundlePath(path: string, at = "path"): void {
  const bad = (why: string) => { throw new ContractError(at, `${why}: ${JSON.stringify(path)}`); };
  if (typeof path !== "string" || !path || path.length > MAX_PATH_LENGTH) bad(`expected 1..${MAX_PATH_LENGTH} characters`);
  const segs = path.split("/");
  if (segs.length > MAX_PATH_DEPTH) bad(`deeper than ${MAX_PATH_DEPTH} levels`);
  for (const s of segs) {
    if (!SEGMENT.test(s)) bad("segments are [A-Za-z0-9._-]+ (no backslash, absolute or empty parts)");
    if (s.startsWith(".")) bad("segment starts with a dot");
    if (s.endsWith(".")) bad("segment ends with a dot");
    if (WINDOWS_RESERVED.test(s.split(".")[0]!)) bad("Windows reserved name");
  }
  const [top] = segs;
  const isLicense = segs.length === 1 && LICENSE_NAMES.includes(top!); // not LICENSE.sh: a script must live under scripts/
  const topOk = isLicense || (segs.length === 1 && top === "SKILL.md") || (segs.length > 1 && (BUNDLE_DIRS as readonly string[]).includes(top!));
  if (!topOk) bad("top level must be SKILL.md, LICENSE, LICENSE.md, LICENSE.txt, scripts/, references/ or assets/");
  const last = segs[segs.length - 1]!;
  const dot = last.lastIndexOf(".");
  if (isLicense && dot < 0) return; // bare LICENSE
  if (!(BUNDLE_EXTENSIONS as readonly string[]).includes(dot < 0 ? "" : last.slice(dot).toLowerCase())) bad("extension not allowed");
}

/** Throws a ContractError unless `files` is a valid bundle: caps, unique paths (case-insensitive), modes, SKILL.md. */
export function assertBundle(files: readonly BundleFile[], at = "files"): void {
  if (files.length > MAX_BUNDLE_FILES) throw new ContractError(at, `at most ${MAX_BUNDLE_FILES} files`);
  const seen = new Set<string>();
  let total = 0;
  files.forEach((f, i) => {
    const p = `${at}[${i}]`;
    assertBundlePath(f.path, `${p}.path`);
    const key = f.path.toLowerCase();
    if (seen.has(key)) throw new ContractError(`${p}.path`, `duplicate path (ignoring case): ${f.path}`);
    seen.add(key);
    if (!Number.isInteger(f.size) || f.size < 0 || f.size > MAX_AGENT_FILE_BYTES) throw new ContractError(`${p}.size`, `expected 0..${MAX_AGENT_FILE_BYTES}`);
    if (!(BUNDLE_MODES as readonly string[]).includes(f.mode)) throw new ContractError(`${p}.mode`, `expected one of ${BUNDLE_MODES.join(", ")}`);
    total += f.size;
  });
  if (total > MAX_BUNDLE_BYTES) throw new ContractError(at, `total size over ${MAX_BUNDLE_BYTES} bytes`);
  if (!files.some((f) => f.path === "SKILL.md")) throw new ContractError(at, "SKILL.md is required");
}

/** Throws a ContractError unless `bytes` is valid UTF-8 without NUL bytes. */
export function assertTextContent(bytes: Uint8Array, at = "content"): void {
  if (bytes.includes(0)) throw new ContractError(at, "contains a NUL byte");
  try {
    new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    throw new ContractError(at, "not valid UTF-8");
  }
}
