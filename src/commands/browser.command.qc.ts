import { existsSync, mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { shotsDir } from "../browser/browser.paths.ts";
import { readSession, readSessions } from "../browser/browser.registry.ts";
import { runQc } from "../browser/browser.qc.ts";
import type { Theme } from "../browser/browser.qc.page.ts";
import { addressOf, gapsOf, mergeFaults, reportLines, type Sheet } from "../browser/browser.qc.report.ts";
import { writeSheet } from "../browser/browser.qc.sheet.ts";
import { SIZES, type QcRun, type SizeName } from "../browser/browser.qc.types.ts";
import { checkUrl, closeById, openSession } from "../browser/browser.session.ts";
import { CliError } from "../cli.error.ts";
import { projectKeyOf } from "../host/pins.ts";
import { writeShotNote } from "../proofs/proofs.shot.note.ts";
import { checkPage } from "./browser.command.attention.ts";
import { guardVerb } from "./browser.command.guard.ts";
import { defaultSession, printFail, sessionIdArg, type BrowserIo } from "./browser.command.io.ts";
import { usageError } from "./command.usage.ts";

const ALL_SIZES = Object.keys(SIZES) as SizeName[];
const THEMES: Record<string, Theme[]> = { light: ["light"], dark: ["dark"], both: ["light", "dark"] };
/** The line of qc in the help of `browser`: a wrong value needs no more than this. */
const USAGE = "Usage: browser qc [<url>] [--sizes phone,tablet,desktop] [--theme light|dark|both] [--no-picture] [--json] [--session id]";
const usage = (problem: string) => usageError("browser", problem, USAGE);

function readArgs(args: string[]) {
  const { values, positionals } = parseArgs({ args, allowPositionals: true, options: { session: { type: "string" }, sizes: { type: "string" }, theme: { type: "string" }, "no-picture": { type: "boolean" }, json: { type: "boolean" } } });
  if (positionals.length > 1) throw usage(`qc: unexpected "${positionals[1]}"`);
  const asked = values.sizes === undefined ? ALL_SIZES : values.sizes.split(",").map((s) => s.trim());
  const odd = asked.find((s) => !ALL_SIZES.includes(s as SizeName));
  if (odd !== undefined) throw usage(`qc: no size "${odd.slice(0, 40)}"; --sizes takes ${ALL_SIZES.join(", ")}`);
  const themes = THEMES[values.theme ?? "both"];
  if (!themes) throw usage(`qc: no theme "${values.theme!.slice(0, 40)}"; --theme takes ${Object.keys(THEMES).join(", ")}`);
  return { url: positionals[0], session: values.session, sizes: ALL_SIZES.filter((s) => asked.includes(s)), themes, pictures: !values["no-picture"], json: !!values.json };
}

/** Where to check: the session, whether it shows the address already, and whether it is only for this check. */
interface Target { id: string; opened?: boolean; temporary?: boolean }

/**
 * A manager and its workers share one list of browsers, so without `--session` an address is only checked in a browser
 * that already shows its host; else in a new one, which stays only when the caller had none.
 */
async function sessionFor(url: string | undefined, named: string | undefined, io: BrowserIo): Promise<Target> {
  if (url !== undefined) guardVerb(["open", url], io.caller);
  const host = url === undefined ? undefined : checkUrl(url).host.toLowerCase();
  if (url === undefined || named !== undefined) return { id: sessionIdArg(named ?? defaultSession(io.caller), io.caller, "qc") };
  const own = readSessions().filter((s) => (s.owner.callerId ?? null) === io.caller.id).sort((a, b) => b.createdAt - a.createdAt);
  // A session keeps its page as host and path, without the scheme.
  const here = own.find((s) => s.control !== "owner" && s.url.split("/")[0]!.toLowerCase() === host);
  if (here) return { id: sessionIdArg(here.id, io.caller, "qc") };
  if (own.length === 0) return { id: (await openSession({ url }, io.caller, io.deps)).id, opened: true };
  return { id: await openForCheck(url, io), opened: true, temporary: true };
}

/** A browser of the check's own; when no more may be opened, the error also says how to use an open one. */
async function openForCheck(url: string, io: BrowserIo): Promise<string> {
  try {
    return (await openSession({ url, task: "page check" }, io.caller, io.deps)).id;
  } catch (e) {
    if (!(e instanceof CliError) || !e.message.startsWith("At most ")) throw e;
    throw new CliError(`${e.message} Or check in one that is open: --session <id>.`, e.exitCode, e.reason, e.code);
  }
}

/** Closes the check's own browser, unless the owner is needed there or holds it; true when it was closed. */
async function closeTemporary(id: string, io: BrowserIo): Promise<boolean> {
  const rec = readSession(id);
  if (!rec || rec.attention || rec.control === "owner") return false;
  try {
    return await closeById(id, io.caller, io.deps);
  } catch (e) {
    io.err(`qc: could not close ${id}, close it with \`claude-manager browser close ${id}\`: ${(e as Error).message}`);
    return false;
  }
}

/** `browser qc`: checks a page at every size in light and dark, names what is wrong and leaves one picture of it all. */
export async function runQcCommand(args: string[], io: BrowserIo): Promise<number> {
  const o = readArgs(args);
  const start = performance.now();
  const target = await sessionFor(o.url, o.session, io);
  let code: number | undefined;
  let closed = false;
  try {
    code = await checkIn(target, o, start, io);
  } finally {
    if (target.temporary) closed = await closeTemporary(target.id, io);
  }
  if (closed && code === 0) io[o.json ? "err" : "out"](`Checked in a browser of its own, closed again. To go on there: claude-manager browser open ${addressOf(o.url!)}`);
  return code;
}

/** Runs the check in the target session and says what it found. */
async function checkIn({ id, opened }: Target, o: ReturnType<typeof readArgs>, start: number, io: BrowserIo): Promise<number> {
  mkdirSync(shotsDir(), { recursive: true });
  // The name starts with "qc", so `browser shot` never takes one of these for the shot before.
  const base = join(shotsDir(), `qc-${id}-${new Date(io.deps.now()).toISOString().replace(/[:.]/g, "-")}`);
  const fileOf = (theme: Theme, size: SizeName) => `${base}-${theme}-${size}.png`;
  const r = await runQc(id, { url: o.url, opened, sizes: o.sizes, themes: o.themes, picture: o.pictures ? fileOf : null }, io.caller, io.deps);
  const run = r.run;
  const isSeen = (theme: Theme, size: SizeName) => !!run?.views.some((v) => v.theme === theme && v.size === size);
  for (const theme of o.themes) for (const size of o.sizes) if (!isSeen(theme, size)) rmSync(fileOf(theme, size), { force: true });
  if (!run) return printFail({ code: r.code, out: r.note, err: r.err }, io);
  const sheet = o.pictures ? await keepPictures(run, fileOf, base, io) : null;
  const seconds = Math.round((performance.now() - start) / 100) / 10;
  const findings = mergeFaults(run.faults);
  if (r.note) io[o.json ? "err" : "out"](r.note);
  if (o.json) {
    const views = run.views.map((v) => ({ ...v, picture: o.pictures ? fileOf(v.theme, v.size) : null }));
    const { title, empty, restless, loading } = run.page;
    const notChecked = gapsOf(run).map((g) => g.why).filter(Boolean);
    io.out(JSON.stringify({ url: addressOf(run.page.href), title, seconds, empty, restless, loading, over: run.over ?? null, sameInBothThemes: run.same, themeMarks: run.marks, views, findings, counted: run.counted, notChecked, sheet }));
  } else io.out(reportLines(run, findings, seconds, sheet));
  if (o.url) await checkPage(id, io, run.page.title);
  return 0;
}

/** Notes the page of each picture, as `browser shot` does, and puts them on one sheet; the check stands without it. */
async function keepPictures(run: QcRun, fileOf: (theme: Theme, size: SizeName) => string, base: string, io: BrowserIo): Promise<Sheet | null> {
  try {
    const project = projectKeyOf(process.cwd());
    for (const { theme, size, screen } of run.views) writeShotNote(fileOf(theme, size), JSON.stringify({ href: run.page.href, scheme: theme }), screen ?? SIZES[size].join("x"), io.deps.now(), project);
    const rows = [...Map.groupBy(run.views, (v) => v.theme).values()].map((row) => row.map((v) => fileOf(v.theme, v.size)));
    if (!rows.length || rows.some((row) => row.length !== rows[0]!.length || row.some((file) => !existsSync(file)))) return null; // the run says which picture failed
    return await writeSheet(rows, `${base}-sheet.jpg`);
  } catch (e) {
    io.err(`qc: the pictures could not be put on one sheet, the check itself is fine: ${(e as Error).message}`);
    return null;
  }
}
