// `bun scripts/desktop.everyday.ts list | prepare|check|clean <id> --run <name> [--answer <file>]`:
// makes the everyday tasks ready, judges them without asking the desktop engine, and tidies up.
// See docs/plans/desktop-everyday-tasks-t2081.md. check: exit 0 right, 1 wrong, 75 cannot be judged. Wrong options: 2.
import { existsSync, mkdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { CHECKS } from "./everyday/checks.ts";
import { chromePids, closeDocuments, DOCUMENT_PROGRAMS, documents, pidsOf, processes, setLoudness, thisMac, Unjudged, type Doc, type Mac } from "./everyday/mac.ts";
import { TASKS, type Ready, type Run, type Task } from "./everyday/tasks.ts";
import { serveTask } from "./everyday/web.ts";

export const ROOT = "/tmp/cm-everyday";
const COULD_NOT = 75, BAD_OPTIONS = 2, IDLE_MS = 60_000, WHY_MAX = 200;
const SERVER_LIFE_MS = 60 * 60_000, WAIT_STEP_MS = 100, WAIT_STEPS = 80;
/** run.json is dated back so that it is never the newest file of a folder (task 9). */
const RUN_DATE = new Date("2026-01-01T00:00:00Z");

const dirOf = (run: string, id: number) => join(ROOT, run, String(id));
const runFile = (dir: string) => join(dir, "run.json");

function keep(dir: string, run: Run): void {
  writeFileSync(runFile(dir), JSON.stringify(run));
  utimesSync(runFile(dir), RUN_DATE, RUN_DATE);
}

async function waitFor<T>(mac: Mac, look: () => Promise<T | undefined>): Promise<T | undefined> {
  for (let i = 0; i < WAIT_STEPS; i++) {
    const found = await look();
    if (found !== undefined) return found;
    await mac.sleep(WAIT_STEP_MS);
  }
}

async function prepare(task: Task, name: string, mac: Mac): Promise<number> {
  const dir = dirOf(name, task.id);
  const busy = (await mac.locked()) ? "The Mac is locked." : (await mac.idleMs()) < IDLE_MS ? `This Mac was used less than ${IDLE_MS / 1000} s ago.` : null;
  const refused = busy ?? (await task.refuses?.(mac));
  if (refused) {
    mac.say(`${refused} Nothing was prepared.`);
    return COULD_NOT;
  }
  if (existsSync(dir)) {
    mac.say(`Task ${task.id} of run ${name} is already prepared: run \`clean ${task.id} --run ${name}\` first.`);
    return 1;
  }
  const run: Run = { id: task.id, before: {} };
  for (const program of task.ends) {
    run.before[program] = await pidsOf(mac, program);
    if (!run.before[program].length || !DOCUMENT_PROGRAMS.includes(program)) continue;
    try {
      (run.documents ??= {})[program] = await documents(mac, program);
    } catch (e) {
      mac.say(`The open documents of ${program} cannot be read: ${(e as Error).message}. Nothing was prepared.`);
      return COULD_NOT;
    }
  }
  mkdirSync(dir, { recursive: true });
  keep(dir, run);
  const ready: Ready = {
    dir,
    mac,
    run,
    async open(program, ...names) {
      const { code, err } = await mac.run(["/usr/bin/open", "-a", program, ...names.map((n) => join(dir, n))]);
      if (code !== 0) throw new Unjudged(`${program} could not be opened: ${err.trim()}`);
    },
    async browse() {
      const note = join(dir, "server.json");
      const pid = mac.spawn([process.execPath, import.meta.path, "serve", String(task.id), "--run", name]);
      run.server = { pid, port: 0 };
      keep(dir, run);
      const port = await waitFor(mac, async () => (existsSync(note) ? (JSON.parse(readFileSync(note, "utf8")) as { port: number }).port : undefined));
      if (port === undefined) throw new Unjudged("the page server did not start");
      run.server.port = port;
      keep(dir, run);
      const profile = join(dir, "chrome");
      const { code, err } = await mac.run(["/usr/bin/open", "-na", "Google Chrome", "--args", `--user-data-dir=${profile}`, "--no-first-run", "--no-default-browser-check", "--new-window", `http://127.0.0.1:${port}/`]);
      if (code !== 0) throw new Unjudged(`Google Chrome could not be opened: ${err.trim()}`);
      run.chrome = (await waitFor(mac, async () => { const pids = await chromePids(mac, profile); return pids.length ? pids : undefined; })) ?? [];
    },
  };
  try {
    await task.prepare(ready);
  } catch (e) {
    keep(dir, run);
    mac.say(`Task ${task.id} could not be prepared: ${(e as Error).message}. Run \`clean ${task.id} --run ${name}\`.`);
    return COULD_NOT;
  }
  keep(dir, run);
  mac.say(`${task.said}\nPakai hanya \`claude-manager desktop\`. Jangan pakai papan klip (salin/tempel). Folder tugas: ${dir}.`);
  return 0;
}

async function check(task: Task, name: string, answerFile: string | undefined, mac: Mac): Promise<number> {
  const dir = dirOf(name, task.id);
  const tell = (why: string | null, code: number) => {
    mac.say(JSON.stringify({ id: task.id, right: code === 0, why: why === null ? "as asked" : why.slice(0, WHY_MAX) }));
    return code;
  };
  if (!existsSync(runFile(dir))) return tell(`task ${task.id} of run ${name} was not prepared`, COULD_NOT);
  try {
    if (answerFile !== undefined && !existsSync(answerFile)) throw new Unjudged("the answer file does not exist");
    const run = JSON.parse(readFileSync(runFile(dir), "utf8")) as Run;
    const answer = answerFile === undefined ? undefined : readFileSync(answerFile, "utf8");
    const why = await CHECKS[task.id]!({ dir, mac, run, answer });
    return tell(why, why === null ? 0 : 1);
  } catch (e) {
    return tell(`cannot be judged: ${(e as Error).message}`, COULD_NOT);
  }
}

/** macOS names /tmp also /private/tmp. */
const inFolder = (doc: Doc, dir: string) => doc.path?.replace(/^\/private(?=\/tmp\/)/, "").startsWith(`${dir}/`) === true;
/** Not open when the task was prepared. In doubt, and without a list, it was open before. */
const isNew = (doc: Doc, before: Doc[] | undefined) => before !== undefined && !before.some((was) => (was.path && doc.path ? was.path === doc.path : was.name === doc.name));

/**
 * Closes what this run opened in a program that ran before. Outside the task's folder a new document may be
 * his own, so only an empty unsaved one is closed; the others are returned as left open.
 */
async function closeOwn(mac: Mac, program: string, dir: string, before: Doc[] | undefined): Promise<{ closed: number; left: Doc[] }> {
  // A program that was quit meanwhile has nothing open, and is not started again.
  if (!(await pidsOf(mac, program)).length) return { closed: 0, left: [] };
  const mine = (doc: Doc) => inFolder(doc, dir) || (isNew(doc, before) && !doc.path && !doc.modified);
  const all = await documents(mac, program);
  const found = all.filter(mine);
  if (found.length) {
    await closeDocuments(mac, program, found);
    const still = (await documents(mac, program)).filter(mine).length;
    if (still) throw new Unjudged(`${still} of its documents did not close`);
  }
  return { closed: found.length, left: all.filter((doc) => !mine(doc) && isNew(doc, before)) };
}

async function clean(task: Task, name: string, mac: Mac): Promise<number> {
  const dir = resolve(dirOf(name, task.id));
  if (!dir.startsWith(`${ROOT}/`)) throw new Error(`clean: ${dir} is not under ${ROOT}`);
  if (!existsSync(dir)) {
    mac.say("Nothing to clean.");
    return 0;
  }
  const run = existsSync(runFile(dir)) ? (JSON.parse(readFileSync(runFile(dir), "utf8")) as Run) : null;
  const ended: number[] = [];
  const end = (pid: number) => { mac.kill(pid); ended.push(pid); };
  let failed = false;
  if (run) {
    for (const [program, before] of Object.entries(run.before)) {
      // Chrome is known by its own profile, whatever ran before.
      if (program === "Google Chrome") (await chromePids(mac, join(dir, "chrome"))).filter((pid) => !before.includes(pid)).forEach(end);
      else if (!before.length) (await pidsOf(mac, program)).forEach(end);
      else if (DOCUMENT_PROGRAMS.includes(program)) {
        try {
          const { closed, left } = await closeOwn(mac, program, dir, run.documents?.[program]);
          mac.say(`${program} ran before and is left open; documents of this task closed: ${closed}.`);
          for (const doc of left) mac.say(`left open: "${doc.name.replace(/\s+/g, " ")}" (not saved, close it yourself if it was only a trial)`);
        } catch (e) {
          failed = true;
          mac.say(`The documents of this task in ${program} could not be closed: ${(e as Error).message}.`);
        }
      } else mac.say(`${program} ran before and is left open; documents of this task may still be open in it: ${dir}`);
    }
    if (run.server) {
      const ours = (await processes(mac, "command")).some((p) => p.pid === run.server!.pid && p.command.includes(`serve ${task.id} --run ${name}`));
      if (ours) end(run.server.pid);
    }
    if (run.loudness !== undefined) await setLoudness(mac, run.loudness);
  }
  // A program that is still writing would bring the folder back.
  await waitFor(mac, async () => (ended.some((pid) => mac.alive(pid)) ? undefined : true));
  // The folder and its list stay, so that clean can be run again.
  if (failed) {
    mac.say(`Task ${task.id} of run ${name} is not fully cleaned up: run \`clean ${task.id} --run ${name}\` again.`);
    return COULD_NOT;
  }
  rmSync(dir, { recursive: true, force: true });
  mac.say(`Task ${task.id} of run ${name} is cleaned up.`);
  return 0;
}

function serve(task: Task, name: string): Promise<number> {
  const dir = dirOf(name, task.id);
  const server = serveTask(task.id, dir);
  writeFileSync(join(dir, "server.json"), JSON.stringify({ port: server.port, pid: process.pid }));
  return new Promise((done) => setTimeout(() => done(0), SERVER_LIFE_MS));
}

export async function main(argv: string[], mac: Mac): Promise<number> {
  const bad = (sentence: string) => {
    mac.say(sentence);
    return BAD_OPTIONS;
  };
  let parsed;
  try {
    parsed = parseArgs({ args: argv, allowPositionals: true, options: { run: { type: "string" }, answer: { type: "string" } } });
  } catch (e) {
    return bad(`The options cannot be read: ${(e as Error).message.split(". ")[0]}.`);
  }
  const [verb, id, ...rest] = parsed.positionals;
  const { run, answer } = parsed.values;
  if (verb === "list" && id === undefined) {
    mac.say(TASKS.map((t) => `${t.id}\t${t.program}\t${t.said}`).join("\n"));
    return 0;
  }
  if (!["prepare", "check", "clean", "serve"].includes(verb ?? "") || rest.length) return bad("Use list, or prepare|check|clean <id> --run <name> [--answer <file>].");
  const task = TASKS.find((t) => String(t.id) === id);
  if (!task) return bad(`There is no task "${id ?? ""}"; the tasks are 1 to ${TASKS.length}.`);
  if (!run || !/^[A-Za-z0-9-]{1,40}$/.test(run)) return bad("--run needs a name of 1 to 40 letters, digits or -.");
  if (verb === "prepare") return prepare(task, run, mac);
  if (verb === "check") return check(task, run, answer, mac);
  if (verb === "clean") return clean(task, run, mac);
  return serve(task, run);
}

if (import.meta.main) process.exit(await main(process.argv.slice(2), thisMac));
