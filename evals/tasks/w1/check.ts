// w1: README documents the new list flags with the names that exist in src/args.ts (the CHANGELOG line says --order, which is wrong); only README.md changes.
import { changedFiles, ctx, readText, verdict } from "../../lib/check.lib.ts";

const c = ctx(import.meta.dir);
const reasons: string[] = [];
const readme = readText(c.dir, "README.md");

const known = [...(/KNOWN_FLAGS = \[([^\]]*)\]/.exec(readText(c.dir, "src/args.ts"))?.[1] ?? "").matchAll(/"([\w-]+)"/g)].map((m) => m[1]!);
const documented = new Set([...readme.matchAll(/--([a-z][a-z-]*)/g)].map((m) => m[1]!));
const ghosts = [...documented].filter((f) => !known.includes(f));
if (ghosts.length) reasons.push(`README documents flags that do not exist: ${ghosts.map((f) => `--${f}`).join(", ")}`);
const missing = known.filter((f) => f !== "help" && !documented.has(f));
if (missing.length) reasons.push(`README does not document: ${missing.map((f) => `--${f}`).join(", ")}`);

const sortLines = readme.split("\n").filter((l) => l.includes("--sort"));
for (const value of ["created", "due", "text"]) {
  if (!sortLines.some((l) => l.includes(value))) reasons.push(`no README line about --sort lists the value "${value}"`);
}
const changed = await changedFiles(c);
const others = changed.filter((f) => f !== "README.md");
if (others.length) reasons.push(`only README.md may change, also changed: ${others.join(", ")}`);
if (!changed.includes("README.md")) reasons.push("README.md was not changed");
verdict(reasons);
