// Pure parts of scripts/release.ts: version, CHANGELOG and package.json edits, flake and digest checks. No I/O here.
import { CATEGORY_HEADING, fragmentCategory, fragmentLine, type Fragment } from "../src/whatsnew/whatsnew.fragment.ts";
import { parseFragment } from "../src/whatsnew/whatsnew.parse.ts";

/** Test names known to fail now and then on shared runners; a failed CI job is rerun once only if all its failures match. */
export const KNOWN_FLAKES = [
  "shellCalls hostile",
  "dry-run write timeout",
  "hook perf p95",
  "compiled guide answers",
  "browse shows credential dot-dirs",
  "worker cards > done collapses",
] as const;

/** Assets every release must carry (release.yml: `claude-manager-*` from build.ts, SHA256SUMS, install.sh, install.ps1). */
export const EXPECTED_ASSETS = [
  "claude-manager-darwin-arm64",
  "claude-manager-darwin-x64",
  "claude-manager-linux-x64",
  "claude-manager-linux-arm64",
  "claude-manager-windows-x64.exe",
  "claude-manager-windows-arm64.exe",
  // one per binary: the pieces a small update downloads (scripts/build.parts.ts)
  "claude-manager-darwin-arm64.parts",
  "claude-manager-darwin-x64.parts",
  "claude-manager-linux-x64.parts",
  "claude-manager-linux-arm64.parts",
  "claude-manager-windows-x64.exe.parts",
  "claude-manager-windows-arm64.exe.parts",
  "install.sh",
  "install.ps1",
  "SHA256SUMS",
] as const;

/** release.yml runs `sha256sum claude-manager-* install.ps1`, so these two are never listed in SHA256SUMS. */
export const NOT_IN_SUMS = ["install.sh", "SHA256SUMS"] as const;

export type Semver = [number, number, number];

/** Parses plain `x.y.z`; null for anything else (no leading `v`, no pre-release). */
export function parseSemver(v: string): Semver | null {
  const m = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.exec(v);
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null;
}

/** True when `a` is strictly greater than `b`; both must be valid. */
export function semverGreater(a: string, b: string): boolean {
  const x = parseSemver(a);
  const y = parseSemver(b);
  if (!x || !y) throw new Error(`invalid semver in comparison: "${a}" vs "${b}"`);
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i]! > y[i]!;
  return false;
}

/** Body of `## [Unreleased]` (up to the next `## `), trimmed; null when the heading is missing. */
export function unreleasedBody(changelog: string): string | null {
  const m = /^## \[Unreleased\][^\n]*\n([\s\S]*?)(?=^## |(?![\s\S]))/m.exec(changelog);
  return m ? m[1]!.trim() : null;
}

/** `## [Unreleased]` becomes a fresh empty one plus `## [v] - date` holding the old notes. */
export function bumpChangelog(changelog: string, v: string, date: string): string {
  if (!unreleasedBody(changelog)) throw new Error("CHANGELOG has no non-empty `## [Unreleased]` section");
  return changelog.replace(/^## \[Unreleased\][^\n]*\n/m, `## [Unreleased]\n\n## [${v}] - ${date}\n`);
}

/** Puts fragment lines (changes/*.md) at the top of `## [Unreleased]`, under Added / Changed / Fixed; breaking lines get `**Breaking:**`. */
export function foldFragments(changelog: string, frags: readonly Fragment[]): string {
  if (!frags.length) return changelog;
  if (unreleasedBody(changelog) === null) throw new Error("CHANGELOG has no `## [Unreleased]` section to fold changes/ into");
  const byHeading = new Map<string, string[]>();
  for (const f of frags) {
    parseFragment(f); // throws naming the file: bad name, not one line, or no text to show
    const cat = fragmentCategory(f.name)!;
    const line = fragmentLine(f);
    const text = cat === "breaking" && !/^\*\*Breaking/i.test(line) ? `**Breaking:** ${line}` : line;
    const heading = CATEGORY_HEADING[cat];
    byHeading.set(heading, [...(byHeading.get(heading) ?? []), `- ${text}`]);
  }
  const block = ["Added", "Changed", "Fixed"].filter((h) => byHeading.has(h)).map((h) => `### ${h}\n${byHeading.get(h)!.join("\n")}\n`).join("\n");
  return changelog.replace(/^## \[Unreleased\][^\n]*\n\n?/m, (m) => `${m.trimEnd()}\n\n${block}\n`);
}

/** A dry-run fold for the release preconditions: why the fragments can't be folded, or null when they can. */
export function foldProblem(changelog: string, frags: readonly Fragment[]): string | null {
  try {
    foldFragments(changelog, frags);
    return null;
  } catch (err) {
    return `changes/ cannot be folded into CHANGELOG.md: ${(err as Error).message}`;
  }
}

/** Replaces the top-level `"version"` in package.json text, keeping the rest byte for byte. */
export function bumpPackageJson(text: string, v: string): string {
  if (!/^ {2}"version": "[^"]*"/m.test(text)) throw new Error('package.json has no top-level "version"');
  return text.replace(/^( {2}"version": )"[^"]*"/m, `$1"${v}"`);
}

/** Failed test names from a job's log (bun prints `(fail) <name> [12.3ms]`). */
export function failedTestNames(log: string): string[] {
  const names = new Set<string>();
  for (const line of log.replace(/\x1b\[[0-9;]*m|﻿/g, "").split("\n")) {
    // Only the line's own status marker counts, after the optional `timestamp ` (job log API) or `job\tstep\ttimestamp `
    // (`gh run view --log`) prefix: test names may quote "(fail)".
    const m = /^(?:(?:[^\t]*\t[^\t]*\t)?\S+Z )?\s*\(fail\) (.+?)(?: \[[\d.]+m?s\])?\s*$/.exec(line);
    if (m) names.add(m[1]!);
  }
  return [...names];
}

/** Rerun is allowed only when there are failures and every one matches a known flake. */
export function classifyFailures(names: readonly string[]): { rerun: boolean; unknown: string[] } {
  const unknown = names.filter((n) => !KNOWN_FLAKES.some((f) => n.toLowerCase().includes(f.toLowerCase())));
  return { rerun: names.length > 0 && unknown.length === 0, unknown };
}

/** `name -> sha256` from SHA256SUMS lines (`<hex>  <name>` or `<hex> *<name>`). */
export function parseSums(text: string): Map<string, string> {
  const out = new Map<string, string>();
  for (const line of text.split("\n")) {
    const m = /^([0-9a-f]{64}) [ *](.+)$/i.exec(line.trim());
    if (m) out.set(m[2]!, m[1]!.toLowerCase());
  }
  return out;
}

export type ReleaseAsset = { name: string; digest?: string | null };

/** Problems with a release's assets: missing ones, unlisted ones, digests that differ from SHA256SUMS. Empty = good. */
export function verifyAssets(assets: readonly ReleaseAsset[], sumsText: string): string[] {
  const problems: string[] = [];
  const have = new Set(assets.map((a) => a.name));
  for (const n of EXPECTED_ASSETS) if (!have.has(n)) problems.push(`missing asset ${n}`);
  const sums = parseSums(sumsText);
  for (const a of assets) {
    const want = sums.get(a.name);
    if (want === undefined) {
      if (!(NOT_IN_SUMS as readonly string[]).includes(a.name) && a.name.startsWith("claude-manager-")) {
        problems.push(`${a.name} is not listed in SHA256SUMS`);
      }
      continue;
    }
    const got = a.digest?.replace(/^sha256:/, "").toLowerCase();
    if (!got) problems.push(`${a.name} has no digest on the release`);
    else if (got !== want) problems.push(`${a.name} digest ${got} differs from SHA256SUMS ${want}`);
  }
  for (const n of ["install.ps1"]) if (!sums.has(n)) problems.push(`${n} is not listed in SHA256SUMS`);
  return problems;
}
