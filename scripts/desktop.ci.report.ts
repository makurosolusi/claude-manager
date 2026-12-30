// What desktop.ci.ts runs and what it says about it: the jobs, the trailer that chooses them, the table of a run. Pure.
import { KITS, said, VERDICTS, type Kit, type Result } from "./desktop.sweep.judge.ts";

const PANELS = "panel-open,panel-open-sheet,panel-open-far,panel-open-near,panel-open-kind,panel-save,panel-save-exists,panel-none";
const PAGE_SCENES = "set-date,set-time,scroll-bottom,scroll-top,scroll-right,scroll-to,scroll-to-up";

/** What the sweep gets; null for a job with a test of its own: the page test, or with `voice` the spoken orders. `times`: as so many separate jobs, each a whole run of its own. */
export const JOBS: Record<string, { sweep: readonly string[] | null; times: number; voice?: true }> = {
  panels: { sweep: ["--front", "--rounds", "3", "--only", PANELS], times: 1 },
  page: { sweep: null, times: 1 },
  web: { sweep: ["--kit", "webkit", "--rounds", "3", "--only", PAGE_SCENES], times: 1 },
  behind: { sweep: [], times: 3 },
  front: { sweep: ["--front"], times: 3 },
  voice: { sweep: null, times: 1, voice: true },
};

/** One run of a case of the voice job. `first`, `end`: ms from `go` to the first answer and to the end. */
export interface VoiceRow { case: number; round: number; passed: boolean; first: number | null; end: number | null; reason?: string }
/** Not of this sweep: the workflow's own jobs for install.ci.ts and update.ci.ts, on three systems. They run only when they are named. */
const INSTALL = "install", UPDATE = "update";
const KNOWN = [...Object.keys(JOBS), INSTALL, UPDATE], NAMES = KNOWN.join(", ");

const splitUp = (name: string): string[] => {
  const { times } = JOBS[name]!;
  return times === 1 ? [name] : Array.from({ length: times }, (_, i) => `${name}-${i + 1}`);
};

/** The arguments of one job of the matrix ("panels", "front-2"). */
export function jobOf(id: string): (typeof JOBS)[string] {
  const name = Object.keys(JOBS).find((n) => splitUp(n).includes(id));
  if (!name) throw new Error(`There is no job "${id}"; the jobs are ${Object.keys(JOBS).flatMap(splitUp).join(", ")}.`);
  return JOBS[name]!;
}

/** What a commit asks for with `Desktop-Jobs: panels web install`: jobs of the sweep, all of them without that line, and whether the install and the update trial run. */
export function planned(message: string): { jobs: string[]; install: boolean; update: boolean } {
  const lines = [...message.matchAll(/^Desktop-Jobs:(.*)$/gim)];
  if (!lines.length) return { jobs: Object.keys(JOBS).flatMap(splitUp), install: false, update: false };
  const asked = lines.flatMap((l) => l[1]!.split(/[\s,]+/).filter(Boolean));
  const unknown = asked.filter((n) => !KNOWN.includes(n));
  if (unknown.length) throw new Error(`Desktop-Jobs names no job "${unknown.join('", "')}"; the jobs are ${NAMES}.`);
  if (!asked.length) throw new Error(`Desktop-Jobs names no job at all; the jobs are ${NAMES}.`);
  return { jobs: Object.keys(JOBS).filter((n) => asked.includes(n)).flatMap(splitUp), install: asked.includes(INSTALL), update: asked.includes(UPDATE) };
}

const kitsOf = (results: readonly Result[]): Kit[] => KITS.filter((k) => results.some((r) => r.kit === k));

/** Why a sweep that ended well has measured nothing all the same; null: it has. */
export function unmeasured(results: readonly Result[]): string | null {
  if (!results.length) return "the sweep left no results: nothing was measured";
  const blind = kitsOf(results).filter((k) => results.every((r) => r.kit !== k || r.verdict === "no result"));
  return blind.length ? `no scene of ${blind.join(", ")} gave a result: nothing was measured there` : null;
}

/** A backtick or a line break in what a program said would break out of its place. */
export const code = (s: string) => `\`${s.replaceAll("`", "'").replace(/\s+/g, " ").trim()}\``;

const voiceTable = (rows: readonly VoiceRow[]): string[] => [
  "The model is a stand-in: the times are without its own.", "",
  "| case | round | passed | go to first answer, ms | go to end, ms |", "| ---: | ---: | --- | ---: | ---: |",
  ...rows.map((r) => `| ${r.case} | ${r.round} | ${r.passed ? "yes" : "**no**"} | ${r.first ?? "-"} | ${r.end ?? "-"} |`),
  "", ...rows.filter((r) => !r.passed).map((r) => `- case ${r.case}, round ${r.round}: ${code(r.reason ?? "no reason was told")}`),
];

/** For the run's page on GitHub. `failed`: why the job is red, when it is not the verdicts that say so. */
export function report(job: string, results: readonly Result[], failed?: string, rows: readonly VoiceRow[] = []): string {
  const row = (cells: readonly (string | number)[]) => `| ${cells.join(" | ")} |`;
  const text = [`### ${job}`, ""];
  if (failed) text.push(`**Failed:** ${code(failed)}`, "");
  if (rows.length) return `${[...text, ...voiceTable(rows)].join("\n")}\n`;
  if (!results.length) return `${[...text, ...(failed ? [] : ["Passed."])].join("\n")}\n`;
  text.push(row(["kit", ...VERDICTS]), row(["---", ...VERDICTS.map(() => "---:")]));
  for (const kit of kitsOf(results)) text.push(row([kit, ...VERDICTS.map((v) => results.filter((r) => r.kit === kit && r.verdict === v).length)]));
  const rest = VERDICTS.slice(1).flatMap((v) => results.filter((r) => r.verdict === v));
  if (rest.length) text.push("", ...rest.map((r) => `- **${r.verdict}** ${r.scene} ${r.kit}, round ${r.round}: ${code([r.why, r.answer && `told: ${said(r.answer)}`].filter(Boolean).join("; ") || "nothing was told")}`));
  return `${text.join("\n")}\n`;
}
