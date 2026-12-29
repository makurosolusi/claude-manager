import { homedir } from "node:os";
import { baseName, type Call, scripted, shellCalls } from "./policy.shell.ts";
import { scriptedAt } from "./policy.telegram.ts";
import { callsApi, isBrainStore, MOVERS, namesAddress, underState, writesFile } from "./policy.three.ts";
import type { HookInput, PolicyResult } from "./policy.types.ts";

// A rule every manager follows is a note the owner pinned with a click on the Brain page (`isOwnerRule`, T-1152). A pin through the
// CLI, whoever runs it, makes none. So only two ways around his click are left, denied to every agent at every protection level: writing
// the files the rules rest on, and calling the page's API. Hook fast path: light imports only.
// Limits, as for the other files: a path built at run time or held in a variable, code in a heredoc, a script file, a link that existed before.

const SHELLS = ["Bash", "Monitor", "PowerShell"];
const GLOBAL_API_RE = /\/api\/brain\/_global(?![\w-])/;
/** Programs given code or SQL as one word (`python3 -c "open('…')"`), and one of those files named in it. */
const RUNS_CODE = /^(?:bun|deno|node|python[\d.]*|ruby|perl|php|sqlite3)$/;
const STORE_IN_CODE = /\.claude-manager[\\/]+(?:brain[\\/]+_(?:global|learn)\.json|tasks[\\/]+tasks\.db)/i;
const TESTS = new Set(["test", "[", "[["]);

/** Only looks at the files it names: `test -f`, `sqlite3 -readonly`. */
const looks = (name: string, argv: string[]) => TESTS.has(name) || (name === "sqlite3" && argv.some((w) => /^--?readonly$/.test(w)));

function forges(call: Call, cwd: string | undefined): boolean {
  const { argv } = call;
  const name = baseName(argv[0] ?? "");
  if (callsApi(name, argv) && argv.some((w) => namesAddress(GLOBAL_API_RE, w))) return true;
  if (looks(name, argv)) return call.outs.some((w) => isBrainStore(w, cwd));
  // `cp x <folder>/` and moving or linking the folder replace the file without naming it.
  const holds = (w: string) => /^(?:brain|tasks)$/i.test(underState(w, cwd) ?? "");
  if (name === "cp" ? holds(argv.at(-1)!) : MOVERS.has(name) && argv.slice(1).some(holds)) return true;
  return writesFile(call, (w) => isBrainStore(w.replace(/^of=/, ""), cwd) || (RUNS_CODE.test(name) && /[\s(]/.test(w) && STORE_IN_CODE.test(w)));
}

/** True when a shell call writes the files behind the owner's rules, or calls the API that makes one. */
export function forgesOwnerRule(input: HookInput, cwd: string | undefined): boolean {
  const ti = input.tool_input && typeof input.tool_input === "object" && !Array.isArray(input.tool_input) ? (input.tool_input as Record<string, unknown>) : {};
  if (!SHELLS.includes(String(input.tool_name)) || typeof ti.command !== "string") return false;
  const calls = scripted(shellCalls(ti.command, input.tool_name === "PowerShell" ? "ps" : "sh"));
  for (const [call, at] of scriptedAt(calls, cwd, process.env.HOME || homedir(), true)) if (forges(call, at)) return true;
  return false;
}

/** The deny for `forgesOwnerRule` and for an Edit or Write to those files, on every protection level; nothing lifts it. */
export const ownerRuleDeny = (row: string): PolicyResult => ({
  decision: "deny", row, cap: null, rule: "agent:owner-rules",
  reason: "claude-manager: the files and the API behind the owner's notes are not written directly; only his click on the Brain page makes a rule. " +
    "Save yours with `claude-manager brain add \"<text>\"` (`--global`: it waits for him); read with `brain list`, `brain search` or `sqlite3 -readonly`. Go on without this step.",
});
