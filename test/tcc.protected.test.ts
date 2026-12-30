import { expect, test } from "bun:test";
import { Glob } from "bun";
import { join } from "node:path";
import { isProtectedPath, neverLookUp } from "../src/storage/path.real.ts";

// Layer A of docs/signing.md: claude-manager needs no macOS privacy (TCC) grant in normal use, because nothing the CLI,
// host or server runs by default reads a protected folder: Desktop, Documents, Downloads, other apps' containers and
// iCloud Drive. A project the owner opened there is the owner's choice and is never named in code. This test fails when
// code names one of those folders outside the files below, each with the exact count and why it is no default read.

const ROOT = join(import.meta.dir, "..");
const NAMED = /["'`/](Desktop|Documents|Downloads)["'`/]|Library\\?\/\(?(Containers|Group Containers|Mobile Documents)|"(Group Containers|Mobile Documents)"/g;

const ALLOWED: Record<string, [number, string]> = {
  "src/desktop/desktop.saves.ts": [1, "an example path in the text of a refusal: paths are judged as text, and only /Volumes is read"],
  "src/storage/path.real.ts": [1, "the deny-list itself: paths under it are never looked up"],
  "src/storage/path.areas.ts": [3, "folder names of the three TCC areas, compared lexically with a path: it never touches the disk"],
  "src/commands/doctor.privacy.ts": [3, "display names of the three TCC areas in doctor lines; the folders are probed only by the host, and only with --privacy"],
  "src/server/workspace.folders.ts": [2, "quick places of the owner's folder picker: only the folder itself is resolved (TCC guards its contents), and only when the owner opens the picker"],
};

/** Names of protected folders in `code`, comment lines skipped. */
function named(code: string): string[] {
  const text = code.split("\n").filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l)).join("\n");
  return [...text.matchAll(NAMED)].map((m) => m[0]);
}

test("no code outside the allowlist names a privacy-protected folder (browser code excluded: it never touches disk)", async () => {
  const found = new Map<string, number>();
  for await (const rel of new Glob("src/**/*.ts").scan({ cwd: ROOT })) {
    if (rel.startsWith("src/web/")) continue;
    const n = named(await Bun.file(join(ROOT, rel)).text()).length;
    if (n) found.set(rel, n);
  }
  const problems: string[] = [];
  for (const [file, n] of found) {
    const allowed = ALLOWED[file]?.[0];
    if (allowed === undefined) problems.push(`${file}: names ${n} protected folder(s); the host must not read them by default`);
    else if (n !== allowed) problems.push(`${file}: ${n} protected folder name(s), allowlist says ${allowed}; check them and update ALLOWED`);
  }
  for (const file of Object.keys(ALLOWED)) if (!found.has(file)) problems.push(`${file}: names no protected folder now; drop it from ALLOWED`);
  expect(problems).toEqual([]);
});

test("the scan sees folder names in code and skips comments", () => {
  const sample = ['join(home, "Documents");', "const a = `~/Downloads/x`;", "// ~/Desktop in a comment", 'p.includes("/Library/Containers/")', 'const ok = "Documentation";'].join("\n");
  expect(named(sample)).toEqual(['"Documents"', "/Downloads/", "Library/Containers"]);
});

test("paths inside other apps' containers and iCloud Drive are never looked up", () => {
  for (const p of ["/Users/u/Library/Containers/com.app/Data", "/Users/u/Library/Group Containers/x", "/Users/u/Library/Mobile Documents/com~apple~CloudDocs"]) {
    expect(isProtectedPath(p)).toBe(true);
    expect(neverLookUp(p)).toBe(true);
  }
  expect(isProtectedPath("/Users/u/Projects/app")).toBe(false);
});
