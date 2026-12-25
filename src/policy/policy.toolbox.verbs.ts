import { homedir } from "node:os";
import { basename, dirname, join } from "node:path";
import { frontmatterMap } from "../agents/agent.frontmatter.ts";
import { ID_RE, toolDir } from "../toolbox/store.paths.ts";
import type { ToolboxReach } from "../toolbox/store.types.ts";
import type { PermitVerb } from "../toolbox/toolbox.permit.ts";
import { baseName, shellCalls } from "./policy.shell.ts";
import type { Capability, HookInput, PolicyEnv, PolicyFs } from "./policy.types.ts";

// The toolbox verbs that judge or ask for a tool (`review`, `need`), what they share with run and test, and the check
// that the project does not redefine a judging role. Limit of that check: a file removed after the session loaded it is
// not seen, nor an agent given on the command line. Hook fast path: light imports only.

/** More folder entries than this under the agents folders and the role counts as shadowed. */
const MAX_AGENT_ENTRIES = 500;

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

/** True when an agent file defines `role`: by its frontmatter name, or by its file name when it has none. */
function definesRole(file: string, text: string, role: string): boolean {
  const name = frontmatterMap(text).name?.replace(/\s+#.*$/, "").replace(/^["'\s]+|["'\s]+$/g, "");
  return name ? name.toLowerCase() === role : basename(file).toLowerCase() === `${role}.md`;
}

/** The refusal when an agents folder of the project (cwd, its parents, CLAUDE_PROJECT_DIR) defines `role`; else null. */
export function shadowed(role: string, cwd: string | undefined, env: PolicyEnv, fs: PolicyFs): ToolVerdict | null {
  const deny = (why: string) => refuse("shadow", `${why}. A ${role} defined by the project may not judge or propose shared tools. Report this to your manager, so the main manager can tell the owner.`);
  const roots = new Set<string>();
  for (let at = cwd; at; at = dirname(at) === at ? undefined : dirname(at)) roots.add(at);
  if (env.CLAUDE_PROJECT_DIR) roots.add(env.CLAUDE_PROJECT_DIR);
  let at = "";
  try {
    const own = join(env.HOME || process.env.HOME || homedir(), ".claude", "agents"); // the app's own files live here
    const ownReal = fs.realpath(own) ?? own;
    const folders = [...roots].map((r) => join(r, ".claude", "agents")).filter((f) => (fs.realpath(f) ?? f) !== ownReal);
    let seen = 0;
    while (folders.length) {
      at = folders.pop()!;
      if (!fs.listDir) return deny(`${at} cannot be listed`);
      for (const entry of fs.listDir(at) ?? []) {
        if (++seen > MAX_AGENT_ENTRIES) return deny(`there are too many files under ${at} to check`);
        const path = join(at, entry);
        const text = /\.md$/i.test(entry) ? fs.readText(path) : null;
        if (text === null) folders.push(path); // a subfolder; any other file lists as nothing
        else if (definesRole(path, text, role)) return deny(`${path} defines a ${role} of its own`);
      }
    }
  } catch (err) {
    return deny(`an agents folder or file near ${at || cwd} cannot be read (${(err as NodeJS.ErrnoException).code ?? (err as Error).message})`);
  }
  return null;
}

/** Programs whose only job is to talk to a server. Seen in the command's words only: a script that does it is not seen. */
const FETCHERS = /^(?:curl|wget|https?|xh|xhs|iwr|irm|invoke-(?:webrequest|restmethod))$/i;

/** True when a shell command starts a network client, which carries no `web` cap of its own. */
export function fetchesWeb(input: HookInput): boolean {
  const { command } = record(input.tool_input);
  const tool = String(input.tool_name);
  if (!["Bash", "Monitor", "PowerShell"].includes(tool) || typeof command !== "string") return false;
  return shellCalls(command, tool === "PowerShell" ? "ps" : "sh").some((c) => FETCHERS.test(baseName(c.argv[0] ?? "")));
}
