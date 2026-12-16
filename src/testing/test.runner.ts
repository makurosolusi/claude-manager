import { existsSync, readFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { CliError } from "../cli.error.ts";

export type RunnerName = "bun" | "vitest" | "jest" | "pytest" | "go";

export interface Plan {
  runner: RunnerName;
  /** The command and arguments, without the `nice` prefix. */
  argv: string[];
}

interface Pkg { scripts?: Record<string, string>; dependencies?: Record<string, string>; devDependencies?: Record<string, string>; packageManager?: string }

function readPkg(root: string): Pkg | null {
  const path = join(root, "package.json");
  if (!existsSync(path)) return null;
  try {
    return JSON.parse(readFileSync(path, "utf8")) as Pkg;
  } catch (err) {
    throw new CliError(`cannot read ${path}: ${(err as Error).message}`, 1, "server");
  }
}

const hasBun = (root: string, pkg: Pkg) =>
  existsSync(join(root, "bun.lock")) || existsSync(join(root, "bun.lockb")) || /^bun@/.test(pkg.packageManager ?? "");

/** The runner for the project at `root`, from its manifest; throws when it has none we know. */
export function detectRunner(root: string): RunnerName {
  const pkg = readPkg(root);
  if (pkg) {
    const script = pkg.scripts?.test ?? "";
    const deps = { ...pkg.dependencies, ...pkg.devDependencies };
    // What `npm test` runs wins over what is merely installed.
    if (/\bvitest\b/.test(script)) return "vitest";
    if (/\bjest\b/.test(script)) return "jest";
    if (/\bbun test\b/.test(script) || hasBun(root, pkg)) return "bun";
    if (deps.vitest) return "vitest";
    if (deps.jest) return "jest";
  }
  if (existsSync(join(root, "go.mod"))) return "go";
  if (["pyproject.toml", "pytest.ini", "setup.cfg", "tox.ini", "requirements.txt"].some((f) => existsSync(join(root, f)))) return "pytest";
  throw new CliError(`test: no test runner found in ${root} (looked for bun, vitest, jest, pytest and go.mod)`);
}

/** The bun that is running this CLI (so a bun outside PATH works), else `bun`. */
const bunBin = () => (basename(process.execPath).startsWith("bun") ? process.execPath : "bun");

/** The Go packages (`./dir`) that hold `files`. */
const goPackages = (files: string[]) => [...new Set(files.map((f) => (dirname(f) === "." ? "." : `./${dirname(f)}`)))].sort();

/**
 * The command for a targeted run. `tests` are the mapped test files; `sources` the changed modules (vitest and jest
 * resolve importers themselves from those). Pass `full` to build the whole-suite command instead.
 */
export function buildPlan(runner: RunnerName, root: string, tests: string[], sources: string[], full = false): Plan {
  const exec = hasBun(root, readPkg(root) ?? {}) ? [bunBin(), "x"] : ["npx"];
  const related = [...new Set([...sources, ...tests])];
  switch (runner) {
    case "bun": return { runner, argv: [bunBin(), "test", ...(full ? [] : tests)] };
    case "vitest": return { runner, argv: [...exec, "vitest", ...(full ? ["run"] : ["related", ...related, "--run"])] };
    case "jest": return { runner, argv: [...exec, "jest", ...(full ? [] : ["--findRelatedTests", ...related])] };
    case "pytest": return { runner, argv: ["pytest", ...(full ? [] : tests)] };
    case "go": return { runner, argv: ["go", "test", ...(full ? ["./..."] : goPackages([...tests, ...sources]))] };
  }
}

const last = (text: string, re: RegExp): string | undefined => [...text.matchAll(re)].at(-1)?.[1];

/** The test count the runner printed, as one line (`12 pass, 0 fail`); null when none was found. */
export function countLine(runner: RunnerName, out: string): string | null {
  if (runner === "bun") {
    const pass = last(out, /^\s*(\d+) pass\b/gm);
    return pass ? `${pass} pass, ${last(out, /^\s*(\d+) fail\b/gm) ?? "0"} fail` : null;
  }
  if (runner === "vitest" || runner === "jest") {
    const line = [...out.matchAll(/^\s*Tests:?\s+(.+)$/gm)].at(-1)?.[1];
    return line ? line.trim() : null;
  }
  if (runner === "pytest") return [...out.matchAll(/=+ (.*\b(?:passed|failed|error)\b.*?) in [\d.]+s/g)].at(-1)?.[1] ?? null;
  const ok = (out.match(/^ok\s/gm) ?? []).length;
  const bad = (out.match(/^FAIL\s/gm) ?? []).length;
  return ok + bad ? `${ok} package(s) ok, ${bad} failed` : null;
}
