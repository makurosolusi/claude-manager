import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { assertTestWriteSafe } from "../app.paths.ts";
import { classify, packsDir, SIG_RE } from "./pack.cmds.ts";
import { type CmdKind, type CmdTimeLine, type PackFile, CMD_MAX_CHARS } from "./pack.types.ts";

// Host-side pack build (roles plan R1): the project's own scripts plus what workers actually ran, with p50 times and flakes.

const READ_MAX_BYTES = 128 * 1024;
const MAX_FLAKES = 5;
const SCRIPT_KINDS: [CmdKind, string[]][] = [["test", ["test"]], ["typecheck", ["typecheck", "type-check", "tsc"]], ["build", ["build"]], ["lint", ["lint"]]];
const LOCKS: [string, string][] = [["bun.lock", "bun"], ["bun.lockb", "bun"], ["pnpm-lock.yaml", "pnpm"], ["yarn.lock", "yarn"]];

const median = (xs: number[]): number => {
  const s = [...xs].sort((a, b) => a - b);
  return s.length % 2 ? s[(s.length - 1) / 2]! : Math.round((s[s.length / 2 - 1]! + s[s.length / 2]!) / 2);
};

/** Verify scripts a project's package.json declares, as `<runner> run <name>`; none when it has no readable package.json. */
export function declaredCommands(cwd: string): PackFile["commands"] {
  const file = join(cwd, "package.json");
  let scripts: Record<string, unknown> = {};
  try {
    if (statSync(file).size > READ_MAX_BYTES) return [];
    scripts = (JSON.parse(readFileSync(file, "utf8")) as { scripts?: Record<string, unknown> }).scripts ?? {};
  } catch {
    return []; // no package.json (or an unreadable one): the pack falls back to observed commands only
  }
  const runner = LOCKS.find(([lock]) => existsSync(join(cwd, lock)))?.[1] ?? "npm";
  return SCRIPT_KINDS.flatMap(([kind, names]) => {
    const name = names.find((n) => typeof scripts[n] === "string");
    return name ? [{ kind, cmd: `${runner} run ${name}`.slice(0, CMD_MAX_CHARS) }] : [];
  });
}

/** The pack from command-time lines (newest last) and the project folder. Pure apart from the package.json read. */
export function buildPack(lines: CmdTimeLine[], cwd: string): PackFile {
  const times = new Map<string, number[]>();
  const flaky = new Map<string, { cmd: string; sig: string; n: number; lastAt: string }>();
  for (const l of lines) {
    for (const r of l.runs) {
      const c = classify(r.cmd)?.cmd; // the normalized known shape, never the stored text
      if (c) times.set(c, [...(times.get(c) ?? []), r.ms]);
    }
    for (const f of l.flakes ?? []) {
      const cmd = classify(f.cmd)?.cmd;
      if (!cmd || !SIG_RE.test(f.sig)) continue; // the file is plain disk data: only known shapes reach a worker
      const k = `${cmd}\u0000${f.sig}`;
      flaky.set(k, { cmd, sig: f.sig, n: (flaky.get(k)?.n ?? 0) + 1, lastAt: l.at });
    }
  }
  const best = new Map<CmdKind, { cmd: string; p50Ms: number; n: number }>();
  for (const [cmd, ms] of times) {
    const kind = classify(cmd)?.kind;
    if (kind && ms.length > (best.get(kind)?.n ?? 0)) best.set(kind, { cmd, p50Ms: median(ms), n: ms.length });
  }
  const declared = declaredCommands(cwd);
  const commands: PackFile["commands"] = SCRIPT_KINDS.flatMap(([kind]) => {
    const seen = best.get(kind);
    const d = declared.find((c) => c.kind === kind);
    return seen ? [{ kind, ...seen }] : d ? [d] : [];
  });
  const flakes = [...flaky.values()].sort((a, b) => b.n - a.n || b.lastAt.localeCompare(a.lastAt)).slice(0, MAX_FLAKES);
  const body = { commands, flakes };
  return { v: 1, etag: Bun.hash(JSON.stringify(body)).toString(16), ...body };
}

const tail = (path: string): CmdTimeLine[] =>
  readFileSync(path, "utf8").split("\n").filter(Boolean).flatMap((l) => {
    try {
      return [JSON.parse(l) as CmdTimeLine];
    } catch {
      return []; // a torn last line from a concurrent append: the next tick reads it whole
    }
  });

/**
 * One host tick: rebuilds each project's pack whose command lines are newer than its pack file. Returns the project keys rebuilt; a bad project is logged and skipped.
 */
export function refreshPacks(log: (line: string) => void, dir = packsDir()): string[] {
  const done: string[] = [];
  if (!existsSync(dir)) return done;
  for (const f of readdirSync(dir).filter((n) => n.endsWith(".cmds.jsonl"))) {
    const project = f.slice(0, -".cmds.jsonl".length);
    const src = join(dir, f);
    const out = join(dir, `${project}.json`);
    try {
      if (existsSync(out) && statSync(out).mtimeMs >= statSync(src).mtimeMs) continue;
      const lines = tail(src);
      const cwd = lines.findLast((l) => l.cwd)?.cwd ?? "";
      const pack = buildPack(lines, cwd);
      assertTestWriteSafe(out);
      mkdirSync(dir, { recursive: true, mode: 0o700 });
      writeFileSync(`${out}.tmp`, JSON.stringify(pack), { mode: 0o600 });
      renameSync(`${out}.tmp`, out);
      done.push(project);
    } catch (err) {
      log(`pack: ${project} not rebuilt: ${(err as Error).message.slice(0, 300)}`);
    }
  }
  return done;
}
