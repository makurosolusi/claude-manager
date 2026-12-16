import { createHash } from "node:crypto";
import { existsSync, readFileSync, statSync } from "node:fs";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";
import { projectRootOf } from "../host/pins.ts";
import { PROJECT_KEY_MAX } from "./feedback.types.ts";

// The project key a report and an inbox filter use: the folder name plus a short hash of the repo's origin, so two
// people's "app" folders differ while every worktree of one repo shares a key. No origin: the hash is of the absolute path.

const HASH_CHARS = 6;
/** Characters the server accepts in a project key. */
const KEY_BAD_CHARS = /[^A-Za-z0-9._~-]+/g;
const SLUG_FALLBACK = "project";
const ORIGIN_RE = /\[remote "origin"\][^[]*?\burl\s*=\s*(\S+)/;

/** Where a checkout keeps its git data: `config` of the repo and the folder whose name stands for it. */
interface RepoPlace { config: string | null; home: string }

const slug = (name: string): string => name.replace(KEY_BAD_CHARS, "-").replace(/^[-.]+|[-.]+$/g, "").slice(0, PROJECT_KEY_MAX - HASH_CHARS - 1) || SLUG_FALLBACK;
const hash = (text: string): string => createHash("sha256").update(text).digest("hex").slice(0, HASH_CHARS);
const readTrim = (path: string): string | null => (existsSync(path) ? readFileSync(path, "utf8").trim() : null);

/** `git@host:org/repo.git`, `https://user@host/org/repo/` and `ssh://host/org/repo` all become `host/org/repo`. */
export function normalizeOrigin(url: string): string {
  return url.trim().toLowerCase()
    .replace(/^[a-z+]+:\/\//, "").replace(/^[^@/]+@/, "").replace(/^([^/:]+):(?!\d+\/)/, "$1/")
    .replace(/\/+$/, "").replace(/\.git$/, "");
}

/** Follows a worktree's `.git` file to the shared git dir; a plain repo's `.git` folder is its own. */
function placeOf(root: string): RepoPlace {
  const dot = join(root, ".git");
  if (!existsSync(dot)) return { config: null, home: root };
  if (statSync(dot).isDirectory()) return { config: join(dot, "config"), home: root };
  const gitdir = /^gitdir:\s*(.+)$/m.exec(readFileSync(dot, "utf8"))?.[1]?.trim();
  if (!gitdir) return { config: null, home: root };
  const dir = isAbsolute(gitdir) ? gitdir : resolve(root, gitdir);
  const common = readTrim(join(dir, "commondir"));
  // A linked worktree: the shared git dir is the main checkout's `.git`, so its folder names the project.
  if (common !== null) {
    const shared = resolve(dir, common);
    return { config: join(shared, "config"), home: basename(shared) === ".git" ? dirname(shared) : root };
  }
  return { config: join(dir, "config"), home: root }; // a submodule keeps its own config in its gitdir
}

/** The `origin` url of a git config, or null (no config, no origin). */
function originOf(config: string | null): string | null {
  if (!config || !existsSync(config)) return null;
  return ORIGIN_RE.exec(readFileSync(config, "utf8"))?.[1] ?? null;
}

/**
 * Project key of the project that holds `cwd`: `<folder>-<6 hex>`. The hash is of the normalised origin url, or of the
 * absolute folder path when there is no origin. Reads `.git` files only (no git process). Never throws on a missing repo.
 */
export function projectKey(cwd: string): string {
  const place = placeOf(projectRootOf(cwd));
  const origin = originOf(place.config);
  return `${slug(basename(place.home))}-${hash(origin ? normalizeOrigin(origin) : place.home)}`;
}
