import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";

/** Extensions tried, in order, when an import names no extension. */
const EXTS = [".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs", ".mts", ".cts"];
const JS_SPEC = /(?:\bfrom\s*|\b(?:import|require|module|mock)\s*\(\s*|\bimport\s+)["']([^"'\n]+)["']/g;
const PY_IMPORT = /^\s*(?:from|import)\s+([\w.]+)/gm;

export interface Aliases {
  /** `@/*` style entries: spec prefix -> absolute directory prefixes. */
  prefixes: { prefix: string; dirs: string[] }[];
  /** tsconfig baseUrl (absolute), when set: bare specifiers are tried under it. */
  baseUrl?: string;
}

/** Reads `paths` and `baseUrl` from the root tsconfig.json; none when the file is absent or unreadable. */
export function readAliases(root: string): Aliases {
  const path = join(root, "tsconfig.json");
  if (!existsSync(path)) return { prefixes: [] };
  try {
    const text = readFileSync(path, "utf8").replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[\s,{[])\/\/.*$/gm, "$1").replace(/,(\s*[}\]])/g, "$1");
    const opts = (JSON.parse(text) as { compilerOptions?: { baseUrl?: string; paths?: Record<string, string[]> } }).compilerOptions ?? {};
    const base = resolve(root, opts.baseUrl ?? ".");
    const prefixes = Object.entries(opts.paths ?? {}).map(([k, targets]) => ({
      prefix: k.replace(/\*$/, ""),
      dirs: targets.map((t) => resolve(base, t.replace(/\*$/, ""))),
    }));
    return { prefixes, ...(opts.baseUrl ? { baseUrl: base } : {}) };
  } catch (err) {
    console.warn(`test: ignoring tsconfig.json aliases, cannot read ${path}: ${(err as Error).message}`);
    return { prefixes: [] };
  }
}

/** Absolute files `base` can mean: itself, with an extension (a `.js` import of a `.ts` file included), or as a folder index. */
function fileCandidates(base: string): string[] {
  const bare = base.replace(/\.(?:[cm]?js|jsx)$/, "");
  return [base, ...EXTS.map((e) => base + e), ...EXTS.map((e) => bare + e), ...EXTS.map((e) => join(base, `index${e}`))];
}

/** Every file a JS/TS import specifier written in a file inside `fromDir` can resolve to. */
function jsTargets(spec: string, fromDir: string, a: Aliases): string[] {
  if (spec.startsWith(".")) return fileCandidates(resolve(fromDir, spec));
  const hit = a.prefixes.filter((p) => p.prefix && spec.startsWith(p.prefix));
  const viaAlias = hit.flatMap((p) => p.dirs.flatMap((d) => fileCandidates(resolve(d, spec.slice(p.prefix.length)))));
  return a.baseUrl ? [...viaAlias, ...fileCandidates(resolve(a.baseUrl, spec))] : viaAlias;
}

/** Files a python `import a.b.c` can mean, under the project root, `src/` or the test's own folder. */
function pyTargets(dotted: string, root: string, fromDir: string): string[] {
  const rel = dotted.split(".").join("/");
  return [root, join(root, "src"), fromDir].flatMap((d) => [join(d, `${rel}.py`), join(d, rel, "__init__.py")]);
}

/**
 * The changed files (absolute paths in `changed`) that the test file `abs` imports directly. A specifier counts only when
 * it resolves to one of them; a same-named file elsewhere never matches.
 */
export function importedChanged(abs: string, root: string, changed: Set<string>, aliases: Aliases): string[] {
  const text = readFileSync(abs, "utf8");
  const dir = dirname(abs);
  const hits = new Set<string>();
  if (abs.endsWith(".py")) {
    for (const m of text.matchAll(PY_IMPORT)) for (const t of pyTargets(m[1]!, root, dir)) if (changed.has(t)) hits.add(t);
    return [...hits];
  }
  for (const m of text.matchAll(JS_SPEC)) for (const t of jsTargets(m[1]!, dir, aliases)) if (changed.has(t)) hits.add(t);
  return [...hits];
}
