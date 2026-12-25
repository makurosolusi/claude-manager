import { join } from "node:path";
import { ID_RE, toolDir } from "../toolbox/store.paths.ts";
import type { ToolboxReach } from "../toolbox/store.types.ts";
import type { PermitVerb } from "../toolbox/toolbox.permit.ts";
import { baseName, type Call, shellCalls } from "./policy.shell.ts";
import { gitSub } from "./policy.three.ts";
import type { Capability, HookInput, PolicyFs } from "./policy.types.ts";

// The toolbox verbs that judge or ask for a tool (`review`, `need`), what they share with run and test, and what of the
// toolsmith's commands goes online. Hook fast path: light imports only.

export interface ToolPermitFacts { verb: PermitVerb; words: string[]; id?: string; version?: number; sha256?: string; reach?: ToolboxReach }
export type ToolVerdict = { deny: string; rule: string } | { caps: Capability[]; permit?: ToolPermitFacts };

export const refuse = (rule: string, why: string): ToolVerdict => ({ deny: `claude-manager: ${why}`, rule: `agent:tool-${rule}` });

export const record = (v: unknown): Record<string, unknown> => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {});

const isTexts = (v: unknown): v is string[] => Array.isArray(v) && v.every((x) => typeof x === "string");

/** As strict as the store's `isReach` (store.schema.ts), which the hook does not import: it pulls in the scrubbers. */
const isReach = (r: unknown): r is ToolboxReach => {
  const { project, network, hosts, secrets } = record(r);
  return ["none", "read", "change"].includes(project as string) && typeof network === "boolean"
    && isTexts(hosts) && isTexts(secrets) && secrets.every((s) => /^[A-Za-z0-9_*-]{1,80}$/.test(s));
};

interface Version { version: number; sha256: string; reach: ToolboxReach }

/** The version as its "created" line recorded it (newest without `wanted`); null when there is no readable record. */
function recorded(id: string, wanted: number | undefined, fs: PolicyFs): Version | null {
  let found: Version | null = null;
  const text = fs.readText(join(toolDir(id), "history.jsonl")) ?? "";
  for (const line of text.split("\n")) {
    if (!line) continue;
    let e: Record<string, unknown>;
    try {
      e = record(JSON.parse(line));
    } catch (err) {
      if (err instanceof SyntaxError) continue; // the store skips damaged lines too
      throw err;
    }
    const { version, sha256, reach } = e;
    if (e.event !== "created" || e.id !== id || !Number.isSafeInteger(version) || typeof sha256 !== "string" || !isReach(reach)) continue;
    const v = version as number;
    if (wanted === undefined ? !found || v > found.version : !found && v === wanted) found = { version: v, sha256, reach };
  }
  return found;
}

/** `recorded`, or the refusal that says why there is none. */
export function lookup(id: string, wanted: number | undefined, fs: PolicyFs): { found: Version } | { refused: ToolVerdict } {
  let found: Version | null;
  try {
    found = recorded(id, wanted, fs);
  } catch (err) {
    return { refused: refuse("broken", `tool ${id} cannot be read (${(err as NodeJS.ErrnoException).code ?? (err as Error).name}). Go on without it and report this.`) };
  }
  return found ? { found } : { refused: refuse("unknown", `no readable record of tool ${id}${wanted ? ` version ${wanted}` : ""}. See \`claude-manager tools list\`.`) };
}

const REVIEW_USAGE = "`claude-manager tools review <id> --version <n> --sha <sha256> --ok|--back --why \"<text>\"`";

/** `review <id> --version <n> --sha <sha256> --ok|--back --why <text>`: the permit carries the stored version's facts. */
export function judgeReview(words: string[], fs: PolicyFs): ToolVerdict {
  const [, id = "", versionFlag, n = "", shaFlag, sha, answer, whyFlag, why] = words;
  const shaped = words.length === 9 && ID_RE.test(id) && versionFlag === "--version" && /^[1-9]\d{0,8}$/.test(n)
    && shaFlag === "--sha" && (answer === "--ok" || answer === "--back") && whyFlag === "--why" && !!why;
  if (!shaped) return refuse("usage", `use ${REVIEW_USAGE}.`);
  const got = lookup(id, Number(n), fs);
  if ("refused" in got) return got.refused;
  const { version, sha256, reach } = got.found;
  if (sha !== sha256) return refuse("sha", `that is not the sha256 of tool ${id} version ${n} as stored. Read the stored version again (\`claude-manager tools show ${id}\`) and review that one.`);
  return { caps: [], permit: { verb: "review", words, id, version, sha256, reach } };
}

/** `need <words>`: one line of what is missing, from any agent. */
export function judgeNeed(words: string[]): ToolVerdict {
  if (words.length !== 2 || !words[1]) return refuse("usage", "use `claude-manager tools need \"<words>\"`.");
  return { caps: [], permit: { verb: "need", words } };
}

// What goes online, read from the command's own words. Not seen: a script file, code fed on stdin, a package run by `npx`.
/** Programs whose only job is to talk to another machine. */
const CLIENTS = /^(?:curl|wget|https?|xh|xhs|iwr|irm|invoke-(?:webrequest|restmethod)|nc|ncat|netcat|socat|telnet|ssh|sftp|gh)$/;
/** Programs that go online with these arguments only (the words joined by a space). */
const ONLINE_ARGS: [RegExp, RegExp][] = [
  [/^(?:scp|rsync)$/, /(?:^| )[^-/ ][^/ ]*:/],
  [/^(?:npm|bun|pnpm|yarn)$/, /^(?:-\S+(?: [^-\s]\S*)? )*(?:install|i|ci|add|update|upgrade|publish|dlx|create)(?: |$)/],
  [/^yarn$/, /^$/],
];
const GIT_ONLINE = /^(?:clone|fetch|pull|push|send-pack|fetch-pack|ls-remote)$/;
/** Programs that take code as an argument, the option that says so, and what such code names to go online. */
const INTERPRETERS = /^(?:bun|deno|node|python[\d.]*|ruby|perl|php)$/;
const CODE_FLAG = /^(?:-[a-zA-Z]*[cepErR]|--(?:eval|print)|eval$)/;
const SCRIPT_FILE = /\.(?:[cm]?[jt]sx?|py|rb|pl|php)$/;
const ONLINE_CODE = /\b(?:fetch|\w*http\w*|net|tls|dgram|urllib\d?|requests|curl|wget)\b|socket|Bun\.connect/i;

function goesOnline({ argv, raw }: Call): boolean {
  const before = raw.length - argv.length;
  if (/^-\w*[vV]/.test(raw[before - 1] ?? "") && baseName(raw[before - 2] ?? "") === "command") return false; // `command -v curl` only looks it up
  const [head = "", ...args] = argv;
  const name = baseName(head);
  const line = args.join(" ");
  if (CLIENTS.test(name) || ONLINE_ARGS.some(([program, words]) => program.test(name) && words.test(line))) return true;
  if (name === "git") return GIT_ONLINE.test(gitSub(args));
  // Quoted again, so a launcher or `sh -c` after -exec is unwrapped like any command.
  if (name === "find") return args.some((w, i) => /^-(?:exec|ok)(?:dir)?$/.test(w) && shellCalls(args.slice(i + 1).map((x) => `'${x.replaceAll("'", `'\\''`)}'`).join(" ")).some(goesOnline));
  if (!INTERPRETERS.test(name)) return false;
  const code = args.findIndex((w) => CODE_FLAG.test(w));
  return code >= 0 && !args.slice(0, code).some((w) => SCRIPT_FILE.test(w)) && ONLINE_CODE.test(line);
}

/** True when a shell command goes online by its own words, which carries no `web` cap of its own. */
export function fetchesWeb(input: HookInput): boolean {
  const { command } = record(input.tool_input);
  const tool = String(input.tool_name);
  if (!["Bash", "Monitor", "PowerShell"].includes(tool) || typeof command !== "string") return false;
  return shellCalls(command, tool === "PowerShell" ? "ps" : "sh").some(goesOnline);
}
