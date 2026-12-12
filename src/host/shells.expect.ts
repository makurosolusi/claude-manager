import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { redactSecrets } from "../policy/secret.redact.ts";
import type { ShellExpectSource } from "./shells.types.ts";

// How long a background shell is expected to take: the `# expect: 20m` comment ending its command, else the Bash call's
// `timeout`, else its class (eval run, tests, typecheck, build, install), refined by the median of the same command's past
// runs. Pure, apart from the history file.

const MIN = 60_000;
const UNIT_MS: Record<string, number> = { s: 1000, m: MIN, h: 60 * MIN };
/** `# expect: 20m`, `# expect: 90s`, `# expect: 1.5h`: a comment on the command's last line. */
const EXPECT_RE = /#\s*expect:\s*(\d+(?:\.\d+)?)\s*(s|m|h)\b[^\n]*$/i;
/** Command classes, first match wins; the expected duration of each. */
const CLASSES: readonly (readonly [RegExp, number])[] = [
  [/\beval run\b/, 20 * MIN],
  [/\b(?:bun|npm|pnpm|yarn)\s+(?:run\s+)?test\b|\b(?:jest|vitest|pytest)\b|\b(?:go|cargo)\s+test\b/, 5 * MIN],
  [/\btsc\b|\btypecheck\b/, 3 * MIN],
  [/\bbuild\b|\bcompile\b/, 5 * MIN],
  [/\b(?:install|add)\b/, 3 * MIN],
];
/** History needs this many runs before it counts, and a run shorter than HISTORY_MIN_MS is not worth remembering. */
export const HISTORY_MIN_RUNS = 3;
export const HISTORY_MIN_MS = 30_000;
/** Commands remembered; the least recently run drop first. */
export const HISTORY_KEYS_MAX = 200;
/** Runs remembered per command. */
const HISTORY_KEEP = 10;
/** A shell is expected to take the median of its past runs times this, so about half of normal runs are not "late". */
const HISTORY_MARGIN = 1.5;

export interface Expectation { expectedMs: number; source: ShellExpectSource }

/** The declared `# expect:` of a command, in ms. */
export function declaredMs(cmd: string): number | null {
  const m = EXPECT_RE.exec(cmd.trimEnd());
  const ms = m ? Number(m[1]) * UNIT_MS[m[2]!.toLowerCase()]! : 0;
  return ms > 0 ? ms : null;
}

/** The command without its `# expect:` comment, spaces collapsed, numbers as N: what history groups runs by. */
export const normalizeCmd = (cmd: string): string => redactSecrets(cmd.replace(EXPECT_RE, "").replace(/\s+/g, " ").replace(/\d+/g, "N").trim().slice(0, 300));

/** Past durations per normalized command, kept in a small JSON file (null: memory only). */
export class ShellHistory {
  private runs: Record<string, number[]> | null = null;

  constructor(private readonly file: string | null, private readonly log: (line: string) => void = () => {}) {}

  private load(): Record<string, number[]> {
    if (this.runs) return this.runs;
    this.runs = {};
    if (this.file && existsSync(this.file)) {
      try {
        this.runs = JSON.parse(readFileSync(this.file, "utf8")) as Record<string, number[]>;
      } catch (err) {
        this.log(`shells: history ${this.file} unreadable, starting empty: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
    return this.runs;
  }

  /** Remembers one finished run (runs under HISTORY_MIN_MS are skipped). */
  record(cmd: string, ms: number): void {
    if (ms < HISTORY_MIN_MS) return;
    const all = this.load();
    const key = normalizeCmd(cmd);
    const runs = [...(all[key] ?? []), Math.round(ms)].slice(-HISTORY_KEEP);
    delete all[key]; // re-added last: object order is recency
    all[key] = runs;
    for (const old of Object.keys(all).slice(0, -HISTORY_KEYS_MAX)) delete all[old];
    if (!this.file) return;
    try {
      mkdirSync(dirname(this.file), { recursive: true, mode: 0o700 });
      writeFileSync(this.file, JSON.stringify(all), { mode: 0o600 });
    } catch (err) {
      this.log(`shells: history ${this.file} not saved: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  /** Median of the past runs of this command, null under HISTORY_MIN_RUNS. */
  p50(cmd: string): number | null {
    const r = [...(this.load()[normalizeCmd(cmd)] ?? [])].sort((a, b) => a - b);
    return r.length >= HISTORY_MIN_RUNS ? r[Math.floor(r.length / 2)]! : null;
  }
}

/** Expected duration of a shell, with where it comes from; null when nothing says. */
export function expectation(cmd: string, timeoutMs: number | undefined, history: ShellHistory): Expectation | null {
  const declared = declaredMs(cmd);
  if (declared) return { expectedMs: declared, source: "declared" };
  if (timeoutMs && timeoutMs > 0) return { expectedMs: timeoutMs, source: "declared" };
  const p50 = history.p50(cmd);
  if (p50) return { expectedMs: Math.round(p50 * HISTORY_MARGIN), source: "history" };
  const cls = CLASSES.find(([re]) => re.test(cmd));
  return cls ? { expectedMs: cls[1], source: "class" } : null;
}
