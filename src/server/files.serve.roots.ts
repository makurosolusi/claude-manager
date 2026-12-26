import type { Database } from "bun:sqlite";
import { homedir } from "node:os";
import { isAbsolute, join, resolve } from "node:path";
import { downloadsRoot } from "../browser/browser.downloads.ts";
import { shotsDir } from "../browser/browser.paths.ts";
import { knownFolders } from "../claude/claude.projects.ts";
import { safeLstat, safeRealpath, safeStat } from "../host/fs.safe.ts";
import { proofsDir } from "../proofs/proofs.store.ts";
import { isProtectedPath } from "../storage/path.real.ts";
import { inside, rootProblemSafe } from "./workspace.path.ts";

// Where the serve and reveal routes may reach: the registered project folders, the browser's shots and downloads, the shared
// proofs, and the owner's claude-screenshots folder. Every path is resolved through fs.safe (never blocks the server) and must end up
// inside one of these real folders, so `..`, a symlink out, or a sibling that only shares the name prefix is refused.

const SCREENSHOTS = ["Pictures", "claude-screenshots"];
const HTTP = { badRequest: 400, forbidden: 403, notFound: 404, unavailable: 503 } as const;

/** One allowed folder: as configured, as the filesystem really names it, and whether it is a registered project. */
export type Root = { raw: string; real: string; project: boolean };
/** A file the routes may use (`real` is its canonical path, `root` the allowed folder it is in), or why not. */
export type Resolved = { ok: true; real: string; size: number; dir: boolean; root: Root } | { ok: false; status: number; error: string };

const OUTSIDE_WHY = "path: outside the folders claude-manager serves";
const SECRET_WHY = "path: .git folders and .env files are not served (they can hold tokens)";

/** True for a path inside a `.git` folder or a `.env` / `.env.*` file (`.env.example` is fine), whatever the case. */
export function isSecret(p: string): boolean {
  const parts = p.split(/[\\/]+/).map((s) => s.toLowerCase());
  const name = parts.at(-1) ?? "";
  return parts.includes(".git") || ((name === ".env" || name.startsWith(".env.")) && name !== ".env.example");
}

const homeDir = () => process.env.HOME || homedir();
const refuse = (status: number, error: string): Resolved => ({ ok: false, status, error });

/** The allowed folders that exist right now, with their real paths; a project folder that is home, "/", a system or credentials folder is left out. */
export async function allowedRoots(db: Database): Promise<Root[]> {
  const projects: string[] = [];
  for (const dir of knownFolders(db)) if ((await rootProblemSafe(dir)) === null) projects.push(dir);
  const fixed = [shotsDir(), downloadsRoot(), proofsDir(), join(homeDir(), ...SCREENSHOTS)];
  const roots: Root[] = [];
  for (const raw of [...projects, ...fixed]) {
    const real = await safeRealpath(raw);
    if (real.ok) roots.push({ raw, real: real.value, project: projects.includes(raw) });
    // A deleted proofs folder still answers "missing" for its files, so the card can say they are gone.
    else if (real.reason === "missing" && raw === proofsDir()) roots.push({ raw, real: raw, project: false });
  }
  return roots;
}

/** `~/x` to the home folder's path; an absolute path as it is; anything else (relative, `~user`) is null. */
export function absolutePath(input: string): string | null {
  if (input === "~" || input.startsWith("~/")) return join(homeDir(), input.slice(1));
  return isAbsolute(input) ? resolve(input) : null;
}

/** A file's canonical path when it is a regular file (or, with `allowDir`, a folder) inside an allowed folder; the 4xx/5xx to answer otherwise. Never opens it. */
export async function resolveAllowed(input: string, roots: readonly Root[], allowDir = false): Promise<Resolved> {
  if (input.includes("\0")) return refuse(HTTP.badRequest, "path: contains a NUL byte");
  if (input.split(/[\\/]+/).includes("..")) return refuse(HTTP.badRequest, 'path: ".." is not allowed');
  const abs = absolutePath(input);
  if (abs === null) return refuse(HTTP.badRequest, "path: use an absolute path or one that starts with ~/");
  if (isProtectedPath(abs)) return refuse(HTTP.forbidden, "path: a protected folder");
  // Outside every folder, as written: refused without asking the disk, so the answer never says whether the file exists.
  const near = roots.find((r) => inside(r.raw, abs) || inside(r.real, abs));
  if (!near) return refuse(HTTP.forbidden, OUTSIDE_WHY);
  if (isSecret(abs)) return refuse(HTTP.forbidden, SECRET_WHY);
  const real = await safeRealpath(abs);
  if (!real.ok) {
    // A dangling symlink may point outside the folders: it answers as an outside path does, so a missing target is no different from an existing one.
    const link = real.reason === "missing" ? await safeLstat(abs) : null;
    if (link?.ok && link.value.kind === "link") return refuse(HTTP.forbidden, OUTSIDE_WHY);
    return refuse(real.reason === "missing" ? HTTP.notFound : real.reason === "denied" ? HTTP.forbidden : HTTP.unavailable, `path: ${real.reason}`);
  }
  if (isProtectedPath(real.value)) return refuse(HTTP.forbidden, "path: a protected folder");
  if (isSecret(real.value)) return refuse(HTTP.forbidden, SECRET_WHY);
  const root = roots.find((r) => inside(r.real, real.value));
  if (!root) return refuse(HTTP.forbidden, OUTSIDE_WHY);
  const st = await safeStat(real.value);
  if (!st.ok) return refuse(st.reason === "missing" ? HTTP.notFound : st.reason === "denied" ? HTTP.forbidden : HTTP.unavailable, `path: ${st.reason}`);
  if (st.value.kind !== "file" && !(allowDir && st.value.kind === "dir")) return refuse(HTTP.notFound, "path: not a file");
  return { ok: true, real: real.value, size: st.value.size, dir: st.value.kind === "dir", root };
}
