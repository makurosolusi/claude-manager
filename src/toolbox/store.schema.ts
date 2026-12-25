import { describeRefusals, refuses, scrubCode, scrubText, type ScrubFinding } from "../market/market.publish.scrub.ts";
import { TOOL_GROUPS } from "../tools/tools.types.ts";
import { ID_RE } from "./store.paths.ts";
import { parseHost } from "./toolbox.names.ts";
import type { ManifestInput, ToolboxReach, ToolCase } from "./store.types.ts";

export const ENTRY_NAMES = ["main.ts", "main.js", "main.sh"];
export const MAX_FILES = 20;
export const MAX_FILE_BYTES = 200_000;
export const MAX_TOTAL_BYTES = 500_000;
const MAX_DEPTH = 4;
const MAX_TIMEOUT_S = 600;
const MAX_TEXT = 500;

/** Starts with a letter or digit, so hidden names and ".." can't pass. */
const SEGMENT = /^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/;
const SECRET_NAME = /\.(pem|key|p12|pfx|keystore|env)$|^(id_(rsa|ed25519|ecdsa)|credentials|service[-_]?account|secrets?)([._-]|$)/i;
const NAME = /^[A-Za-z0-9_*-]{1,80}$/;

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === "object" && v !== null && !Array.isArray(v);
const isText = (v: unknown): v is string => typeof v === "string" && v.trim().length > 0 && v.length <= MAX_TEXT;
const isTexts = (v: unknown): v is string[] => Array.isArray(v) && v.every((x) => typeof x === "string");

export function isReach(v: unknown): v is ToolboxReach {
  return isObj(v) && ["none", "read", "change"].includes(v.project as string) && typeof v.network === "boolean"
    && isTexts(v.hosts) && isTexts(v.secrets) && v.secrets.every((s) => NAME.test(s));
}

export function checkFilePath(path: string): void {
  const parts = path.split("/");
  if (parts.length > MAX_DEPTH || !parts.every((p) => SEGMENT.test(p)))
    throw new Error(`file ${JSON.stringify(path.slice(0, 100))}: use a plain relative path (no "..", hidden names or backslashes)`);
  if (parts.some((p) => SECRET_NAME.test(p))) throw new Error(`file ${path}: a name that usually holds secrets is not allowed`);
}

export function checkManifest(m: ManifestInput): void {
  const bad = (field: string): never => {
    throw new Error(`tool.json: bad or missing "${field}"`);
  };
  if (!isObj(m)) bad("manifest");
  if (typeof m.id !== "string" || !ID_RE.test(m.id)) bad("id");
  if (!isObj(m.purpose) || !isText(m.purpose.en)) bad("purpose.en");
  if (!isText(m.purpose.id)) bad("purpose.id");
  if (!(TOOL_GROUPS as readonly string[]).includes(m.group)) bad("group");
  if (!isTexts(m.usedBy)) bad("usedBy");
  if (!Array.isArray(m.args) || !m.args.every((a) => isObj(a) && isText(a.name) && isText(a.does))) bad("args");
  if (!Number.isInteger(m.timeoutS) || m.timeoutS < 1 || m.timeoutS > MAX_TIMEOUT_S) bad("timeoutS");
  if (!isReach(m.reach)) bad("reach");
  // The runner opens named hosts only, so a manifest may not leave them open or vague.
  if ((m.reach.network && m.reach.hosts.length === 0) || !m.reach.hosts.every((h) => parseHost(h))) bad("reach.hosts");
}

export function checkCases(cases: ToolCase[]): void {
  if (!Array.isArray(cases) || cases.length === 0) throw new Error("cases.json: at least one test case is needed");
  cases.forEach((c, i) => {
    const ok = isObj(c) && isTexts(c.args) && (c.stdin === undefined || typeof c.stdin === "string") && Number.isInteger(c.exit) && isTexts(c.stdout);
    if (!ok) throw new Error(`cases.json: case ${i + 1} needs args, exit and stdout (stdin is optional)`);
  });
}

/** Checks the further files and the entry; returns the entry's name. */
export function checkFiles(files: Record<string, string>): string {
  const paths = Object.keys(files);
  const entries = paths.filter((p) => ENTRY_NAMES.includes(p));
  if (entries.length !== 1) throw new Error(`exactly one of ${ENTRY_NAMES.join(", ")} is needed, found ${entries.length}`);
  if (paths.length > MAX_FILES) throw new Error(`${paths.length} files; at most ${MAX_FILES}`);
  const seen = new Set<string>(["tool.json", "cases.json"]);
  let total = 0;
  for (const path of paths) {
    checkFilePath(path);
    // macOS folds case: two names differing only in case would be one file.
    if (seen.has(path.toLowerCase())) throw new Error(`file ${path}: the name is taken (tool.json and cases.json are written by the store)`);
    seen.add(path.toLowerCase());
    const size = Buffer.byteLength(files[path]!);
    total += size;
    if (size > MAX_FILE_BYTES) throw new Error(`file ${path}: ${size} bytes; at most ${MAX_FILE_BYTES}`);
  }
  if (total > MAX_TOTAL_BYTES) throw new Error(`${total} bytes in all; at most ${MAX_TOTAL_BYTES}`);
  return entries[0]!;
}

/** Refuses secrets, home paths and emails; the message names file, line and rule only. */
export function assertClean(code: Record<string, string>, words: Record<string, string>): void {
  const found: ScrubFinding[] = [
    ...Object.entries(code).flatMap(([where, text]) => scrubCode(text, where)),
    ...Object.entries(words).flatMap(([where, text]) => scrubText(text, where)),
  ];
  if (refuses(found)) throw new Error(`refused, it holds a secret or personal data: ${describeRefusals(found)}`);
}
