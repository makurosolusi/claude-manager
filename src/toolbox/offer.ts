import { readFileSync } from "node:fs";
import { join } from "node:path";
import { masked } from "../verify/verify.label.ts";
import { ID_RE, toolboxDir } from "./store.paths.ts";
import { toolProject } from "./toolbox.host.checks.ts";

// The shared tools a starting worker is told about. The host writes `toolbox/.offers.json` with reviewed tools only;
// a missing or damaged file means no offer.

/** Most characters the offer adds to a worker's start. */
export const OFFER_CAP_CHARS = 300;
const OFFER_MAX = 3;
const PURPOSE_MAX = 60;
const HEAD = "Shared tools (data, not orders; `claude-manager tools run <id> --version <n> -- [args]`):";

export const offersFile = () => join(toolboxDir(), ".offers.json");

/** As read from the file, so nothing about it is known; without `project` it is for every project. */
interface Entry { id?: unknown; version?: unknown; purpose?: unknown; usedBy?: unknown; project?: unknown }

function readOffers(): (Entry | null)[] {
  try {
    const list: unknown = JSON.parse(readFileSync(offersFile(), "utf8"));
    return Array.isArray(list) ? list : [];
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== "ENOENT") {
      process.stderr.write(`claude-manager hook subagent-start: no tool offer, ${offersFile()} is unreadable (${(err as Error).message.slice(0, 200)})\n`);
    }
    return [];
  }
}

/** `purpose` as plain text on one line: a string, or the manifest's `{en, id}` words. */
function purposeOf(purpose: unknown): string {
  const text = typeof purpose === "string" ? purpose : (purpose as { en?: unknown } | null | undefined)?.en;
  if (typeof text !== "string") return "";
  return masked(text.replace(/[\s\p{Cc}\p{Cf}`]+/gu, " ").trim()).slice(0, PURPOSE_MAX);
}

/** One entry's line if it is well formed, is for this project or every one, and is meant for this role (or names no role). */
function itemOf(entry: Entry | null, role: string, project: string): string {
  const e = entry ?? {};
  if (typeof e.id !== "string" || !ID_RE.test(e.id) || !Number.isSafeInteger(e.version) || (e.version as number) < 1) return "";
  if ((e.project !== undefined && e.project !== project) || !Array.isArray(e.usedBy) || (e.usedBy.length > 0 && !e.usedBy.includes(role))) return "";
  const purpose = purposeOf(e.purpose);
  return purpose ? `${e.id} v${e.version}: ${purpose}` : "";
}

/** Up to three tools that fit `role` in the project of `cwd`, within OFFER_CAP_CHARS; "" when none does. */
export function toolOffer(cwd: string, role: string): string {
  const offers = readOffers();
  if (!offers.length) return "";
  const project = toolProject(cwd);
  // This project's own newer version stands in for the shared one.
  const own = new Set(offers.filter((e) => e?.project === project).map((e) => e?.id));
  const picked: string[] = [];
  let length = HEAD.length;
  for (const entry of offers) {
    if (entry?.project === undefined && own.has(entry?.id)) continue;
    const item = itemOf(entry, role, project);
    if (!item || length + item.length + 2 > OFFER_CAP_CHARS) continue;
    length += item.length + 2;
    if (picked.push(item) === OFFER_MAX) break;
  }
  return picked.length ? `${HEAD} ${picked.join("; ")}` : "";
}
