import { join } from "node:path";
import { ID_RE, toolDir } from "../toolbox/store.paths.ts";
import type { ToolboxReach } from "../toolbox/store.types.ts";
import type { PermitVerb } from "../toolbox/toolbox.permit.ts";
import { baseName, type Call, shellCalls } from "./policy.shell.ts";
import { gitSub } from "./policy.three.ts";
import type { Capability, HookInput, PolicyFs } from "./policy.types.ts";

// The toolbox verbs that judge or ask for a tool (`review`, `need`), what they share with run and test, and what of the
// toolsmith's commands goes online. Limits: a script file that goes online is not seen; a refused permit may be used by
// another agent with exactly the same words and folder within its short life; a brief or a lesson can still steer a
// reviewer. Hook fast path: light imports only.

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

// What goes online, read from the command's own words. Not seen: a script file, code fed on stdin or put together at run
// time, a package run by `npx`, `uvx`, `uv run` or `pipx run`, what a build downloads by itself.
/** Programs whose only job is to talk to another machine. */
const CLIENTS = /^(?:curl|wget|https?|xh|xhs|iwr|irm|invoke-(?:webrequest|restmethod)|nc|ncat|netcat|socat|telnet|ssh|sftp|gh)$/;
/** These subcommands, after any options. */
const sub = (words: string) => new RegExp(String.raw`^(?:-\S+(?: [^-\s]\S*)? )*(?:${words})(?: |$)`);
/** Programs that go online with these arguments only (the words joined by a space). */
const ONLINE_ARGS: [RegExp, RegExp][] = [
  [/^(?:scp|rsync)$/, /(?:^| )[^-/ ][^/ ]*:/],
  [/^(?:npm|bun|pnpm|yarn)$/, sub("install|i|ci|add|update|upgrade|publish|dlx|create")],
  [/^yarn$/, /^$/],
  [/^pip[\d.]*$/, sub("install|download|wheel|index|search")],
  [/^pipx$/, sub("install|install-all|inject|upgrade|upgrade-all|reinstall|reinstall-all")],
  [/^uv$/, sub(String.raw`(?:(?:pip|tool|python)(?: -\S+(?: [^-\s]\S*)?)* )?(?:install|download|upgrade|sync|compile)|add|lock|publish`)],
  [/^brew$/, sub("install|reinstall|upgrade|update|tap|fetch")],
  [/^go$/, sub("get|install|mod (?:download|tidy)")],
  [/^cargo$/, /^(?:\+\S+ )?(?:-\S+(?: [^-\s]\S*)? )*(?:install|add|update|fetch|search|publish)(?: |$)/],
  [/^gem$/, sub("install|update|push|fetch")],
  [/^apt(?:-get)?$/, sub("install|update|(?:dist-|full-)?upgrade|download|source")],
  [/^openssl$/, sub("s_client|s_time")],
];
const GIT_ONLINE = /^(?:clone|fetch|pull|push|send-pack|fetch-pack|ls-remote)$/;
/** Git subcommands that go online with these words only; git takes a long option by its first letters. */
const GIT_ONLINE_ARGS = new Map([
  ["remote", / (?:update|prune|show \S+)(?: |$)/], ["submodule", / (?:update|add)(?: |$)/], ["archive", / --r[a-z]*(?:[= ]|$)/],
]);
/** Programs that take code as an argument, the option that says so, and what such code names to go online. */
const INTERPRETERS = /^(?:bun|deno|node|python[\d.]*|ruby|perl|php)$/;
const CODE_FLAG = /^(?:-[a-zA-Z]*[cepErR]|--(?:eval|print)|eval$)/;
const SCRIPT_FILE = /\.(?:[cm]?[jt]sx?|py|rb|pl|php)$/;
const ONLINE_CODE = /\b(?:fetch|\w*http\w*|net|tls|dgram|urllib\d?|requests|curl|wget|ftplib|smtplib|open-uri|URI\.open)\b|LWP|Net::|socket|sockopen|Bun\.connect/i;
/** `-m`, also after other letters (`-Im`) or with the module attached (`-mpip`). */
const PY_MODULE = /^-[bBdEiIOPqsSuv]*m(.*)$/;
/** Python modules that go online when started with `-m`. */
const ONLINE_MODULE = /^(?:\w*http\w*|urllib\d?|requests|ftplib|smtplib|telnetlib|xmlrpc|wsgiref|webbrowser|websockets?|twine)(?:\.|$)/;
/** Text that is only replaced: `s/a/b/` in Perl (not with `e`, which runs it), two plain literals in a replace call. */
const PERL_REPLACED = /(?<![\w$@%&>-])s(?:([/#|!,~])(?:\\.|(?!\1)[^\\])*\1(?:\\.|(?!\1)[^\\])*\1|\{[^{}]*\}\s*\{[^{}]*\})(?!\w*e)/g;
const LITERAL = String.raw`[rbu]?(?:'(?:\\.|[^'\\{])*'|"(?:\\.|[^"\\{])*"|/(?:\\.|[^/\\{])*/\w*)`;
const CALL_REPLACED = new RegExp(String.raw`(?:\.replace(?:All)?|\bg?sub!?|\bstr_i?replace|\bpreg_replace)[\s(]\s*${LITERAL}\s*,\s*${LITERAL}`, "g");

/** Code that names something to go online with; a URL scheme in replaced text is not that. */
const onlineCode = (name: string, code: string) =>
  ONLINE_CODE.test(code.replace(name === "perl" ? PERL_REPLACED : CALL_REPLACED, (text) => text.replace(/\bhttps?\b/gi, "")));

function goesOnline({ argv, raw }: Call): boolean {
  const before = raw.length - argv.length;
  if (/^-\w*[vV]/.test(raw[before - 1] ?? "") && baseName(raw[before - 2] ?? "") === "command") return false; // `command -v curl` only looks it up
  const [head = "", ...args] = argv;
  const name = baseName(head);
  const line = args.join(" ");
  if (CLIENTS.test(name) || ONLINE_ARGS.some(([program, words]) => program.test(name) && words.test(line))) return true;
  if (name === "git") return GIT_ONLINE.test(gitSub(args)) || !!GIT_ONLINE_ARGS.get(gitSub(args))?.test(line);
  // Quoted again, so a launcher or `sh -c` after -exec is unwrapped like any command.
  if (name === "find") return args.some((w, i) => /^-(?:exec|ok)(?:dir)?$/.test(w) && shellCalls(args.slice(i + 1).map((x) => `'${x.replaceAll("'", `'\\''`)}'`).join(" ")).some(goesOnline));
  if (!INTERPRETERS.test(name)) return false;
  const code = args.findIndex((w) => CODE_FLAG.test(w) || (name.startsWith("python") && PY_MODULE.test(w)));
  if (code < 0 || args.slice(0, code).some((w) => SCRIPT_FILE.test(w))) return false;
  const [, attached] = (name.startsWith("python") && PY_MODULE.exec(args[code]!)) || [];
  if (attached === undefined) return onlineCode(name, line);
  const module = [...(attached ? [attached] : []), ...args.slice(code + 1)];
  return ONLINE_MODULE.test(module[0] ?? "") || goesOnline({ argv: module, raw: module, ins: [], outs: [] });
}

/** True when a shell command goes online by its own words, which carries no `web` cap of its own. */
export function fetchesWeb(input: HookInput): boolean {
  const { command } = record(input.tool_input);
  const tool = String(input.tool_name);
  if (!["Bash", "Monitor", "PowerShell"].includes(tool) || typeof command !== "string") return false;
  return shellCalls(command, tool === "PowerShell" ? "ps" : "sh").some(goesOnline);
}
