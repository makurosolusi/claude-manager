import { parseArgs } from "node:util";
import { CliError } from "../cli.error.ts";
import { hostCall, HostCallError, HostDownError } from "../host/host.client.ts";
import { HOST_SESSION_ENV } from "../host/host.owned.ts";
import type { HostCall, HostResult } from "../host/host.types.ts";
import { checkNote, type FetchLink } from "../rethink/rethink.links.ts";
import { recordLine } from "../rethink/rethink.note.ts";
import type { NoteView } from "../rethink/rethink.types.ts";
import type { RethinkListItem } from "../rethink/rethink.verbs.ts";
import { taskRef } from "../tasks/tasks.types.ts";
import type { Command } from "./command.types.ts";
import { usageError } from "./command.usage.ts";
import { readStdin, StdinTooLargeError } from "./hook.stdin.ts";

const USAGE = `Usage: claude-manager rethink new --task T-n
       claude-manager rethink save --task T-n --file <path>|-
       claude-manager rethink try --task T-n --way <n>
       claude-manager rethink result --task T-n --way <n> --outcome worked|failed --learned "<sentence>"
       claude-manager rethink skip --task T-n --why "<sentence>"
       claude-manager rethink list [--task T-n] [--json]

  A second look at a request that goes round in circles. "new" prints a note with what is known filled in; fill in the
  rest and save it (--file - reads it from stdin). After that a new coder may start, and is told the way on trial and
  what failed before. "skip" says it is no loop; it counts once until the next note.

Examples:
  claude-manager rethink new --task T-12
  claude-manager rethink save --task T-12 --file note.md
  claude-manager rethink result --task T-12 --way 1 --outcome failed --learned "The page stays white there too."
  claude-manager rethink try --task T-12 --way 2`;

/** Room for the longest note parseNote takes, in bytes; anything larger is not read. */
const FILE_MAX_BYTES = 400_000;

/** Seams for tests: the host call, the env (the manager id), the output, stdin and the network. */
export interface RethinkCliDeps {
  call?: (req: HostCall) => Promise<unknown>;
  env?: NodeJS.ProcessEnv;
  out?: (t: string) => void;
  stdin?: () => Promise<string>;
  fetchLink?: FetchLink;
}

const SUBS = ["new", "save", "try", "result", "skip", "list"] as const;
type Sub = (typeof SUBS)[number];
type Opts = Record<"task" | "file" | "way" | "outcome" | "learned" | "why", string | undefined> & { json?: boolean };
const TAKES: Record<Sub, readonly (keyof Opts)[]> = {
  new: ["task"], save: ["task", "file"], try: ["task", "way"], result: ["task", "way", "outcome", "learned"], skip: ["task", "why"], list: ["task", "json"],
};

function optsOf(sub: Sub, args: string[]): Opts {
  try {
    const options = Object.fromEntries(TAKES[sub].map((k) => [k, { type: k === "json" ? "boolean" : "string" } as const]));
    return parseArgs({ args, options }).values as Opts;
  } catch (err) {
    throw usageError(`rethink ${sub}`, (err as Error).message.replace(/\.$/, ""), USAGE);
  }
}

function numberOf(sub: Sub, flag: string, raw: string | undefined, form: RegExp, like: string): number {
  const n = Number(form.exec(raw?.trim() ?? "")?.[1]);
  if (!Number.isInteger(n) || n < 1) throw usageError(`rethink ${sub}`, `${flag} needs ${like}`, USAGE);
  return n;
}
const taskOf = (sub: Sub, o: Opts) => numberOf(sub, "--task", o.task, /^(?:T-)?(\d{1,9})$/i, "a request like T-12");
const wayOf = (sub: Sub, o: Opts) => numberOf(sub, "--way", o.way, /^(\d{1,2})$/, "the number of a way");
const wordsOf = (sub: Sub, flag: string, raw: string | undefined): string => {
  if (!raw?.trim()) throw usageError(`rethink ${sub}`, `${flag} needs one sentence`, USAGE);
  return raw;
};

async function noteOf(o: Opts, stdin: () => Promise<string>): Promise<string> {
  const path = o.file;
  if (!path) throw usageError("rethink save", "--file needs the note's path, or - for stdin", USAGE);
  const tooLong = () => new CliError(`rethink save: the note is over ${FILE_MAX_BYTES / 1000} kB`);
  if (path === "-") {
    try {
      return await stdin();
    } catch (err) {
      if (err instanceof StdinTooLargeError) throw tooLong();
      throw new CliError(`rethink save: stdin cannot be read (${(err as Error).name})`);
    }
  }
  const file = Bun.file(path);
  try {
    if ((await file.stat()).isDirectory()) throw Object.assign(new Error(`${path} is a folder`), { code: "EISDIR" });
    if (file.size > FILE_MAX_BYTES) throw tooLong();
    return await file.text();
  } catch (err) {
    if (err instanceof CliError) throw err;
    const code = (err as NodeJS.ErrnoException).code ?? (err as Error).name;
    throw new CliError(`rethink save: ${path} cannot be read (${code})`, 1, code === "ENOENT" ? "not_found" : "invalid");
  }
}

const day = (at: number) => new Date(at).toISOString().slice(0, 10);

function noteLines(note: NoteView): string[] {
  return [
    `  ${day(note.at)} note${note.linksUnchecked ? " (links not checked: there was no network)" : ""}: ${note.rootCause.replace(/\s+/g, " ")}`,
    ...note.ways.map((w) => `    ${w.n}. [${w.state}] ${w.name} (${w.chance} %)${w.learned ? `: ${w.learned}` : ""}`),
  ];
}

const itemLines = (i: RethinkListItem): string[] => [
  `${taskRef(i.taskId)} ${i.title}`, ...(i.notes.length || i.skips.length ? [] : ["  no note yet"]),
  ...i.notes.flatMap(noteLines), ...i.skips.map((s) => `  ${day(s.at)} not a loop: ${s.why}`),
];

async function run(sub: Sub, args: string[], d: RethinkCliDeps): Promise<number> {
  const o = optsOf(sub, args);
  const out = d.out ?? console.log;
  const manager = (d.env ?? process.env)[HOST_SESSION_ENV];
  const by = manager ? `manager:${manager}` : "owner:cli";
  const ask = async <V extends HostCall["verb"]>(req: Extract<HostCall, { verb: V }>) => (await (d.call ?? hostCall)(req)) as HostResult<V>;
  if (sub === "list") {
    const r = await ask<"rethink.list">({ verb: "rethink.list", args: o.task === undefined ? {} : { taskId: taskOf(sub, o) } });
    if (o.json) out(JSON.stringify(r, null, 2));
    else out([...(r.items.length ? r.items.flatMap(itemLines) : ["No notes yet."]), ...[recordLine(r.record)].filter((l) => l !== null)].join("\n"));
    return 0;
  }
  const taskId = taskOf(sub, o);
  if (sub === "new") {
    out((await ask<"rethink.new">({ verb: "rethink.new", args: { taskId } })).text);
  } else if (sub === "save") {
    const text = await noteOf(o, d.stdin ?? (() => readStdin(FILE_MAX_BYTES)));
    // Checked here: this process may use the network, the host must not wait for other people's pages.
    const checked = await checkNote(text, Date.now(), d.fetchLink);
    if ("problems" in checked) throw new CliError(["rethink save: the note is not saved:", ...checked.problems.map((p) => `- ${p}`)].join("\n"));
    const r = await ask<"rethink.save">({ verb: "rethink.save", args: { taskId, text, linksUnchecked: checked.linksUnchecked, by } });
    out(`Saved for ${r.ref}${checked.linksUnchecked ? " (its links could not be checked: no network)" : ""}. A new coder may start now; it gets the way on trial and the failed tries by itself.`);
  } else if (sub === "try") {
    const way = wayOf(sub, o);
    const r = await ask<"rethink.try">({ verb: "rethink.try", args: { taskId, way, by } });
    out(`Way ${way} of ${r.ref} is on trial. The next coder gets it by itself.`);
  } else if (sub === "result") {
    const way = wayOf(sub, o);
    const outcome = o.outcome;
    if (outcome !== "worked" && outcome !== "failed") throw usageError("rethink result", "--outcome must be worked or failed", USAGE);
    const r = await ask<"rethink.result">({ verb: "rethink.result", args: { taskId, way, outcome, learned: wordsOf(sub, "--learned", o.learned), by } });
    out(`Way ${way} of ${r.ref} ${outcome}.${outcome === "failed" ? ` Next: claude-manager rethink try --task ${r.ref} --way <n>, or a new note after two failed ways.` : ""}`);
  } else {
    const r = await ask<"rethink.skip">({ verb: "rethink.skip", args: { taskId, why: wordsOf(sub, "--why", o.why), by } });
    out(`${r.ref} counts as no loop until its next note. A new coder may start now.`);
  }
  return 0;
}

export async function runRethink(args: string[], d: RethinkCliDeps = {}): Promise<number> {
  const [raw, ...rest] = args;
  const sub = SUBS.find((s) => s === raw);
  if (!sub) throw usageError("rethink", raw ? `unknown subcommand "${raw.slice(0, 40)}"` : "needs a subcommand", USAGE);
  try {
    return await run(sub, rest, d);
  } catch (err) {
    if (err instanceof HostDownError) throw new CliError(`rethink ${sub}: the host is not running. Start it with: claude-manager host start`, 1, "server");
    if (err instanceof HostCallError) throw new CliError(`rethink ${sub}: ${err.message}`, 1, err.status === 404 ? "not_found" : err.status === 409 ? "conflict" : err.status === 400 ? "invalid" : "server");
    throw err;
  }
}

export const rethinkCommand: Command = {
  name: "rethink",
  summary: "Think again about a request that goes round in circles, before the next patch",
  usage: USAGE,
  run: (args) => runRethink(args),
};
