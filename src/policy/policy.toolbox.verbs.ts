import { join } from "node:path";
import { ID_RE, toolDir } from "../toolbox/store.paths.ts";
import { liveVersion } from "../toolbox/rules.state.ts";
import type { HistoryEvent, ToolboxReach } from "../toolbox/store.types.ts";
import type { PermitVerb } from "../toolbox/toolbox.permit.ts";
import type { Capability, PolicyFs } from "./policy.types.ts";

// The toolbox verbs that judge or ask for a tool (`review`, `need`), and what they share with run and test. Limits: a
// refused permit may be used by another agent with exactly the same words and folder within its short life; a brief or a
// lesson can still steer a reviewer. Hook fast path: light imports only.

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

/** `live` is the one every project gets, or the newest while none is shared. */
type Wanted = number | "live" | "newest";

/** The readable events, checked as far as the rules look at them; without a `by` nobody counts as independent. */
function eventsOf(id: string, fs: PolicyFs): HistoryEvent[] {
  const events: HistoryEvent[] = [];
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
    if (e.id !== id || !Number.isSafeInteger(e.version) || typeof e.sha256 !== "string" || !isReach(e.reach)) continue;
    events.push({ ...e, by: record(e.by) } as unknown as HistoryEvent);
  }
  return events;
}

/** The version as its "created" line recorded it; null when there is no readable record. */
function recorded(id: string, wanted: Wanted, fs: PolicyFs): Version | null {
  const events = eventsOf(id, fs);
  const made = events.filter((e) => e.event === "created");
  // The runner itself refuses a computer that cannot confine.
  const live = wanted === "live" ? liveVersion(events, true) : null;
  const version = typeof wanted === "number" ? wanted : live ?? Math.max(...made.map((e) => e.version));
  const found = made.find((e) => e.version === version);
  return found ? { version, sha256: found.sha256, reach: found.reach } : null;
}

/** `recorded`, or the refusal that says why there is none. */
export function lookup(id: string, wanted: Wanted, fs: PolicyFs): { found: Version } | { refused: ToolVerdict } {
  let found: Version | null;
  try {
    found = recorded(id, wanted, fs);
  } catch (err) {
    return { refused: refuse("broken", `tool ${id} cannot be read (${(err as NodeJS.ErrnoException).code ?? (err as Error).name}). Go on without it and report this.`) };
  }
  return found ? { found } : { refused: refuse("unknown", `no readable record of tool ${id}${typeof wanted === "number" ? ` version ${wanted}` : ""}. See \`claude-manager tools list\`.`) };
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
