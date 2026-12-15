import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { parseArgs } from "node:util";
import { CliError } from "../cli.error.ts";
import { openDb } from "../db/db.schema.ts";
import type { ensureHost } from "../host/host.ensure.ts";
import { type Ask, callerOf, terminalAsk, withOwnerYes } from "./control.caller.ts";
import { type Op, isRead, pathParams, type Values } from "./control.types.ts";
import { checkValues, runOp, type RunResult } from "./control.run.ts";
import { synopsis } from "./control.usage.ts";
import { plainText } from "./ops.text.ts";

/** Seams for tests. */
export interface CliDeps { out?: (t: string) => void; env?: NodeJS.ProcessEnv; ensure?: typeof ensureHost; ask?: Ask }

const EXIT_USAGE = 2;
const usage = (op: Op, problem: string) => new CliError(`${op.id}: ${problem}\nUsage: claude-manager ${synopsis(op)}`, EXIT_USAGE);

/** `cmd` flags and positionals as an operation's inputs; `file` fields are read here. */
export function parseOp(op: Op, args: string[]): { values: Values; json: boolean; yes: boolean; dryRun: boolean } {
  const fields = op.fields ?? [];
  const options = Object.fromEntries(fields.map((f) => [f.name, { type: "string" as const }]));
  // Brain keys start with "-" ("-work-app") and no option is short, so a single dash is a value: after a flag, or positional.
  const dashed = (a: string | undefined) => a !== undefined && /^-[^-]/.test(a);
  const isValue = (i: number) => fields.some((f) => args[i - 1] === `--${f.name}`);
  // A consent flag given bare (`--new`, nothing or another flag after it) means true; other bools still need a value.
  args = args.map((a, i) => (fields.some((f) => f.consent && a === `--${f.name}`) && (args[i + 1] === undefined || args[i + 1]!.startsWith("--")) ? `${a}=true` : a));
  const words = args.flatMap((a, i) => (dashed(a) ? [] : dashed(args[i + 1]) && isValue(i + 1) ? [`${a}=${args[i + 1]}`] : [a]));
  const loose = args.filter((a, i) => dashed(a) && !isValue(i));
  let parsed;
  try {
    parsed = parseArgs({ args: loose.length ? [...words, "--", ...loose] : words, allowPositionals: true, options: { ...options, json: { type: "boolean" }, yes: { type: "boolean" }, "dry-run": { type: "boolean" } } });
  } catch (err) {
    throw usage(op, (err as Error).message);
  }
  const { json, yes, "dry-run": dryRun, ...flags } = parsed.values as Record<string, string | boolean | undefined>;
  const params = pathParams(op);
  if (parsed.positionals.length !== params.length) throw usage(op, params.length ? `expected ${params.map((p) => `<${p}>`).join(" ")}` : `unexpected "${parsed.positionals[0]}"`);
  const values: Values = { ...flags, ...Object.fromEntries(params.map((p, i) => [p, parsed.positionals[i]])) };
  for (const f of fields) {
    if (f.consent && yes === true && values[f.name] === undefined) values[f.name] = true;
    if (values[f.name] === undefined) continue;
    if (f.hint === "dir") values[f.name] = resolve(String(values[f.name])); // the API takes absolute paths
    if (f.hint === "dir,...") values[f.name] = String(values[f.name]).split(",").map((d) => resolve(d.trim()));
    if (f.type !== "file") continue;
    try {
      values[f.name] = readFileSync(String(values[f.name]), "utf8");
    } catch (err) {
      throw usage(op, `--${f.name}: can't read ${String(values[f.name])} (${(err as NodeJS.ErrnoException).code})`);
    }
  }
  return { values, json: json === true, yes: yes === true, dryRun: dryRun === true };
}

const TEXT_MAX = 4000;
const pretty = (v: unknown): string => (v === undefined ? "" : JSON.stringify(v, null, 2));
const cut = (s: string) => (s.length > TEXT_MAX ? `${s.slice(0, TEXT_MAX)}\n... (${s.length - TEXT_MAX} more characters; --json prints all)` : s);

export function printResult(r: RunResult, json: boolean, out: (t: string) => void, text: Op["text"] = plainText): void {
  if (json) return out(JSON.stringify(r));
  if (!r.dryRun) return out(cut(text(r.result ?? null)));
  out(`Would send: ${r.request!.method} ${r.request!.path}${r.request!.body === undefined ? "" : `\n${pretty(r.request!.body)}`}`);
  if (r.before !== undefined) out(`Now: ${cut(pretty(r.before))}`);
  if (r.result !== undefined) out(`Affects: ${cut(pretty(r.result))}`);
  out("Dry run, nothing changed.");
}

/** Runs `body`; with --json a failure is one JSON line on stdout as well as the exit code. */
export async function jsonErrors(json: boolean, out: (t: string) => void, body: () => Promise<number>): Promise<number> {
  try {
    return await body();
  } catch (err) {
    if (!json || !(err instanceof CliError)) throw err;
    out(JSON.stringify({ ok: false, error: err.message }));
    return err.exitCode;
  }
}

/** Runs one operation from the command line; returns the exit code. */
export function runOpCli(op: Op, args: string[], deps: CliDeps = {}): Promise<number> {
  const out = deps.out ?? ((t: string) => void console.log(t));
  return jsonErrors(args.includes("--json"), out, async () => {
    const { values, json, yes, dryRun } = parseOp(op, args);
    checkValues(op, values);
    const caller = callerOf(deps.env);
    const db = openDb();
    const run = (dry: boolean) => runOp(op, values, { db, caller, dryRun: dry, ensure: deps.ensure });
    try {
      if (op.destructive && !dryRun) {
        if (!json) printPlan(await run(true), out);
        if (!yes) {
          const ask = deps.ask !== undefined ? deps.ask : !json && !caller.agent ? terminalAsk() : null;
          if (!ask) throw new CliError(`${op.id} is hard to undo; nothing changed. Add --yes to do it, or --dry-run to see what it changes.\nUsage: claude-manager ${synopsis(op)}`, EXIT_USAGE);
          if (!ask("Do it? [y/N]")) return out("Cancelled, nothing changed."), 1;
        }
      }
      printResult(await withOwnerYes(caller, deps.ask, () => run(dryRun && !isRead(op))), json, out, op.text);
      return 0;
    } finally {
      db.close();
    }
  });
}

/** What a destructive command is about to change, before it runs. */
function printPlan(r: RunResult, out: (t: string) => void): void {
  out(`${r.op}: ${r.request!.method} ${r.request!.path}${r.request!.body === undefined ? "" : ` ${JSON.stringify(r.request!.body)}`}`);
  const shown = r.result ?? r.before;
  if (shown !== undefined) out(`Changes: ${cut(pretty(shown))}`);
}
