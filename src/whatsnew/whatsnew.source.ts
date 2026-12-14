import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import pkg from "../../package.json" with { type: "json" };
import { CHANGES_DIR, fragmentCategory, type Fragment } from "./whatsnew.fragment.ts";
import { finishItems, parseChangelog, parseFragment } from "./whatsnew.parse.ts";
import type { NoteItem, ReleaseNotes } from "./whatsnew.types.ts";

// Where the running build's notes come from. The compiled binary reads the notes.json that scripts/build.ts embedded (each
// remote's dashboard is its own binary, so it shows its own notes); a source run parses the checkout once per process.

/** Folder the binary embeds the notes and their images under (scripts/build.ts passes it as `compile.assets`). */
export const WHATSNEW_EMBED_DIR = "whatsnew";
/** The embedded notes file inside WHATSNEW_EMBED_DIR. */
export const NOTES_FILE = "notes.json";
/** Repository folder of the images items may show (`![alt](docs/whatsnew/x.png)`). */
export const MEDIA_SOURCE_DIR = join("docs", "whatsnew");
/** Releases a build carries; older ones stay in CHANGELOG.md. */
export const MAX_RELEASES = 30;

const REPO_ROOT = join(import.meta.dir, "..", "..");

/** The fragment files of `<root>/changes`, sorted by name; README.md and other non-fragments are skipped. */
export function readFragments(root: string): Fragment[] {
  const dir = join(root, CHANGES_DIR);
  if (!existsSync(dir)) return [];
  return readdirSync(dir).filter((n) => fragmentCategory(n) !== null).sort()
    .map((name) => ({ name, text: readFileSync(join(dir, name), "utf8") }));
}

/** The fragments' items; a malformed fragment is left out with a warning naming its file, so the other notes still show. */
export function fragmentItems(fragments: Fragment[]): NoteItem[] {
  return fragments.flatMap((f) => {
    try {
      return [parseFragment(f)];
    } catch (err) {
      console.warn(`whatsnew: skipped a malformed fragment: ${(err as Error).message}`);
      return [];
    }
  });
}

/** The notes of a build: fragments join the Unreleased section (dated `builtAt`), newest MAX_RELEASES releases kept. */
export function buildNotes(changelog: string, fragments: Fragment[], version: string, builtAt: string): ReleaseNotes {
  const parsed = parseChangelog(changelog);
  const unreleased = parsed.find((r) => r.version === null);
  const items = finishItems([...fragmentItems(fragments), ...(unreleased?.items ?? [])]);
  const released = parsed.filter((r) => r.version !== null && r.items.length > 0);
  const releases = [...(items.length ? [{ version: null, date: builtAt.slice(0, 10), items }] : []), ...released].slice(0, MAX_RELEASES);
  return { version, builtAt, releases };
}

/** Parses the checkout at `root` (CHANGELOG.md plus changes/), as a build of `version` made at `builtAt`. */
export function notesFromRepo(root: string, version: string = pkg.version, builtAt = new Date().toISOString()): ReleaseNotes {
  const changelog = readFileSync(join(root, "CHANGELOG.md"), "utf8");
  return buildNotes(changelog, readFragments(root), version, builtAt);
}

let cached: ReleaseNotes | null = null;

/** The running build's notes: embedded in the binary, else parsed from this checkout once per process. */
export function loadNotes(): ReleaseNotes {
  if (cached) return cached;
  if (Bun.isStandaloneExecutable) {
    const file = join(import.meta.dir, WHATSNEW_EMBED_DIR, NOTES_FILE);
    try {
      cached = JSON.parse(readFileSync(file, "utf8")) as ReleaseNotes;
    } catch (err) {
      throw new Error(`whatsnew: read embedded ${NOTES_FILE}: ${(err as Error).message}`);
    }
  } else {
    cached = notesFromRepo(REPO_ROOT);
  }
  return cached;
}

/** Folder the item images are served from: the embedded copy in the binary, else docs/whatsnew of the checkout. */
export function mediaDir(): string {
  return Bun.isStandaloneExecutable ? join(import.meta.dir, WHATSNEW_EMBED_DIR) : join(REPO_ROOT, MEDIA_SOURCE_DIR);
}
