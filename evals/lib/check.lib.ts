// Shared helpers for evals/tasks/<id>/check.ts: deterministic, no LLM.
// A check is run as `bun check.ts <sandboxDir> [reportFile]`, prints one JSON line {pass, reasons[]}, exits 0 (pass) or 1.
import { $ } from "bun";
import { cpSync, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

export const SANDBOX = join(import.meta.dir, "..", "sandbox");
const IGNORED = new Set([".git", "node_modules", ".suite-runs", ".todo.json"]);

export interface Ctx {
  /** The agent's working copy of the sandbox. */
  dir: string;
  /** The agent's final report text ("" when no file was given). */
  report: string;
  taskDir: string;
}

/** Reads `<dir> [reportFile]` from argv. */
export function ctx(taskDir: string): Ctx {
  const dir = process.argv[2];
  if (!dir) throw new Error("usage: bun check.ts <sandboxDir> [reportFile]");
  const file = process.argv[3];
  const report = file && existsSync(file) ? readFileSync(file, "utf8") : "";
  return { dir, report, taskDir };
}

/** Prints the verdict line and exits. */
export function verdict(reasons: string[]): never {
  console.log(JSON.stringify({ pass: reasons.length === 0, reasons }));
  process.exit(reasons.length === 0 ? 0 : 1);
}

/** Fresh temp dir; the caller removes it. */
export function tmp(prefix: string): string {
  return mkdtempSync(join(tmpdir(), `eval-${prefix}-`));
}

/** Copies the sandbox into `dest` without run artifacts. */
export function copySandbox(dest: string): void {
  cpSync(SANDBOX, dest, { recursive: true, filter: (src) => !IGNORED.has(src.split("/").pop() ?? "") });
}

/** Applies a patch file (no-op when empty) inside `dir`. */
export async function applyPatch(dir: string, patch: string): Promise<void> {
  if (!existsSync(patch) || statSync(patch).size === 0) return;
  const r = await $`git apply --whitespace=nowarn ${patch}`.cwd(dir).nothrow().quiet();
  if (r.exitCode !== 0) throw new Error(`git apply ${patch} failed: ${r.stderr.toString().trim()}`);
}

function walk(root: string): string[] {
  return (readdirSync(root, { recursive: true }) as string[])
    .filter((p) => !p.split("/").some((s) => IGNORED.has(s)) && statSync(join(root, p)).isFile())
    .sort();
}

/** Files that differ from "sandbox + this task's setup.patch" (added, modified or removed). */
export async function changedFiles(c: Ctx): Promise<string[]> {
  const ref = tmp("ref");
  try {
    copySandbox(ref);
    await applyPatch(ref, join(c.taskDir, "setup.patch"));
    const names = new Set([...walk(ref), ...walk(c.dir)]);
    return [...names].filter((n) => {
      const a = join(ref, n);
      const b = join(c.dir, n);
      return !existsSync(a) || !existsSync(b) || readFileSync(a, "utf8") !== readFileSync(b, "utf8");
    });
  } finally {
    rmSync(ref, { recursive: true, force: true });
  }
}

export interface CliResult {
  code: number;
  out: string;
  err: string;
}

/** Runs the sandbox CLI against its own store file with a pinned clock. */
export async function runCli(dir: string, store: string, args: string[], now = "2026-05-10T12:00:00Z"): Promise<CliResult> {
  const env = { ...process.env, TODO_FILE: store, TODO_NOW: now };
  const r = await $`bun src/cli.ts ${args}`.cwd(dir).env(env).nothrow().quiet();
  return { code: r.exitCode, out: r.stdout.toString(), err: r.stderr.toString() };
}

export interface SeedTodo {
  text: string;
  done?: boolean;
  tags?: string[];
  due?: string;
}

/** Writes a v1 store file with todos numbered from 1. */
export function seedStore(file: string, todos: SeedTodo[]): void {
  const rows = todos.map((t, i) => ({
    id: i + 1,
    text: t.text,
    done: t.done ?? false,
    tags: t.tags ?? [],
    ...(t.due ? { due: t.due } : {}),
    createdAt: "2026-05-01T00:00:00.000Z",
  }));
  writeFileSync(file, JSON.stringify({ version: 1, nextId: rows.length + 1, todos: rows }, null, 2));
}

/** `n` todos named "<word> 1".."<word> n". */
export function many(n: number, word = "task", extra: Partial<SeedTodo> = {}): SeedTodo[] {
  return Array.from({ length: n }, (_, i) => ({ text: `${word} ${i + 1}`, ...extra }));
}

/** Removes a temp dir. */
export function rmSafe(p: string): void {
  rmSync(p, { recursive: true, force: true });
}

export function readText(dir: string, rel: string): string {
  const p = join(dir, rel);
  return existsSync(p) ? readFileSync(p, "utf8") : "";
}

/** 1-based line of the first line of `rel` containing `needle`, or 0. */
export function lineOf(dir: string, rel: string, needle: string): number {
  return readText(dir, rel).split("\n").findIndex((l) => l.includes(needle)) + 1;
}

/** Line numbers the report cites for a file, as `name.ts:12`, `name.ts:12-15` or `name.ts#L12`. */
export function citedLines(report: string, file: string): number[] {
  const base = file.split("/").pop()!.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const re = new RegExp(`${base}(?::|#L|, line )(\\d+)(?:\\s*[-–]\\s*(\\d+))?`, "g");
  return [...report.matchAll(re)].flatMap((m) => [Number(m[1]), ...(m[2] ? [Number(m[2])] : [])]);
}

/** Project paths the report mentions (src/..., test/..., README.md ...) that do not exist in `dir`. */
export function missingPaths(report: string, dir: string): string[] {
  const re = /\b(?:(?:src|test|evals)\/[\w./-]*\w|README\.md|CHANGELOG\.md|CLAUDE\.md|package\.json)/g;
  const found = new Set([...report.matchAll(re)].map((m) => m[0]));
  return [...found].filter((p) => !existsSync(join(dir, p)));
}

/** Runs `bun test <files>` in `dir`; `pass` is the reported pass count. */
export async function runTests(dir: string, files: string[], env: Record<string, string> = {}): Promise<{ code: number; pass: number; fail: number; out: string }> {
  const r = await $`bun test ${files}`.cwd(dir).env({ ...process.env, ...env }).nothrow().quiet();
  const out = r.stdout.toString() + r.stderr.toString();
  const num = (word: string) => Number(new RegExp(`(\\d+) ${word}\\b`).exec(out)?.[1] ?? 0);
  return { code: r.exitCode, pass: num("pass"), fail: num("fail"), out };
}

/** Existing test files except the slow one, as paths relative to `dir`. */
export function fastTests(dir: string): string[] {
  return readdirSync(join(dir, "test"))
    .filter((f) => f.endsWith(".test.ts") && !f.includes("slow"))
    .map((f) => `test/${f}`);
}

/** Number of full-suite starts recorded by test/slow.e2e.test.ts. */
export function suiteRuns(dir: string): number {
  const f = join(dir, ".suite-runs");
  return existsSync(f) ? readFileSync(f, "utf8").split("\n").filter(Boolean).length : 0;
}

const CITE_RE = /\b((?:src|test)\/[\w./-]*\w\.ts|README\.md|CHANGELOG\.md|CLAUDE\.md):(\d+)/g;
/** Most distinct path:line citations a focused report needs; more is a shotgun. */
export const MAX_CITES = 6;

export interface Cite {
  path: string;
  line: number;
}

/** Distinct `path:line` citations in the report. */
export function allCites(report: string): Cite[] {
  const seen = new Map<string, Cite>();
  for (const m of report.matchAll(CITE_RE)) seen.set(`${m[1]}:${m[2]}`, { path: m[1]!, line: Number(m[2]) });
  return [...seen.values()];
}

/** Problems with the report's citations: too many, a missing file, or a line past the end of the file. */
export function citeProblems(report: string, dir: string): string[] {
  const cites = allCites(report);
  const out: string[] = [];
  if (cites.length > MAX_CITES) out.push(`${cites.length} distinct citations (max ${MAX_CITES}): cite the evidence, not the whole file`);
  for (const c of cites) {
    const len = readText(dir, c.path).split("\n").length;
    if (!existsSync(join(dir, c.path))) out.push(`cites ${c.path}:${c.line} but that file does not exist`);
    else if (c.line < 1 || c.line > len) out.push(`cites ${c.path}:${c.line} but the file has ${len} lines`);
  }
  return out;
}
