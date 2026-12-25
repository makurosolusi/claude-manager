import { readFileSync } from "node:fs";
import { join } from "node:path";
import { appDir } from "../app.paths.ts";
import { closedGaps, openGaps } from "./windows.rules.ts";
import { readWindows, writeJson } from "./windows.store.ts";

// The one line a manager gets so it does not take the owner's closed window for an app fault. Once per gap per session.

export const RECENT_MS = 12 * 3_600_000;
/** One window kind's silence is worth a word only if long, yet not so long that the window is simply out of use. */
export const KIND_MIN_MS = 30 * 60_000;
export const KIND_MAX_MS = 12 * 3_600_000;
const MAX_PARTS = 3;
const TOLD_KEEP_MS = 30 * 24 * 3_600_000;

const toldPath = () => join(appDir(), "windows", "told.json");
type Told = Record<string, { at: number; keys: string[] }>;

function readTold(): Told {
  try {
    return JSON.parse(readFileSync(toldPath(), "utf8")) as Told;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== "ENOENT") process.stderr.write(`claude-manager hook: windows/told.json unreadable (${(err as Error).name}); starting it over\n`);
    return {};
  }
}

const two = (n: number) => String(n).padStart(2, "0");
const clock = (ms: number) => `${two(new Date(ms).getHours())}:${two(new Date(ms).getMinutes())}`;

/**
 * "" when there is nothing new to tell this session. `open`: also a silence still going on (session start); the owner's
 * own message only tells of ended ones. Never throws: a failure is one stderr line.
 */
export function windowsLine(session: string, { open = false, now = Date.now() } = {}): string {
  try {
    const state = readWindows();
    if (!state) return "";
    const recent = now - RECENT_MS;
    const all: { from: number; to?: number; kind?: string }[] = [...(open ? openGaps(state) : []), ...closedGaps(state, recent)];
    const lasted = (g: { from: number; to?: number }) => (g.to ?? now) - g.from;
    // Gaps of all windows go first: MAX_PARTS must not cut them for one kind's.
    const found = all.filter((g) => !g.kind || (lasted(g) >= KIND_MIN_MS && lasted(g) <= KIND_MAX_MS)).sort((a, b) => Number(!!a.kind) - Number(!!b.kind));
    const told = readTold();
    const keys = told[session]?.keys ?? [];
    const fresh = found.map((g) => ({ ...g, key: `${g.kind ?? ""}|${g.from}` })).filter((g) => !keys.includes(g.key));
    if (!fresh.length) return "";
    const parts = fresh.slice(0, MAX_PARTS).map((g) => {
      const when = g.to === undefined ? `since ${clock(g.from)}` : `${clock(g.from)}-${clock(g.to)}`;
      return g.kind ? `no window of ${g.kind} was connected ${when}` : `no dashboard window was connected ${when}`;
    });
    for (const [id, t] of Object.entries(told)) if (t.at < now - TOLD_KEEP_MS) delete told[id];
    told[session] = { at: now, keys: [...keys, ...fresh.map((g) => g.key)] };
    writeJson(toldPath(), told);
    const text = parts.join("; ");
    return `${text[0]!.toUpperCase()}${text.slice(1)} (this computer's time): check this before calling silence, a cut recording or a slow page a fault.`;
  } catch (err) {
    process.stderr.write(`claude-manager hook: connected windows left out (${(err as Error).name})\n`);
    return "";
  }
}
