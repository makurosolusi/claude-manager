import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { bumpChangelog, foldFragments, foldProblem, unreleasedBody } from "../../scripts/release.lib.ts";
import { CHANGES_DIR, FRAGMENT_RE } from "../../src/whatsnew/whatsnew.fragment.ts";
import { parseChangelog, parseFragment } from "../../src/whatsnew/whatsnew.parse.ts";
import { buildNotes } from "../../src/whatsnew/whatsnew.source.ts";

const CL = "# Changelog\n\n## [Unreleased]\n\n### Fixed\n- **Kept.** Old text.\n\n## [1.0.0] - 2026-01-01\n\n### Added\n- old\n";
const FRAGS = [
  { name: "a-new.new.md", text: "**Brand new.** Try it. [Open Tasks](#/tasks) <!-- highlight -->\n" },
  { name: "b-fix.fixed.md", text: "**A fix.** Works now.\n" },
  { name: "c-break.breaking.md", text: "**Old flag gone.** Use the new one.\n" },
];

describe("foldFragments", () => {
  test("lines go under Unreleased by heading, breaking gets its prefix, the old text stays", () => {
    const out = foldFragments(CL, FRAGS);
    expect(unreleasedBody(out)).toBe([
      "### Added", "- **Brand new.** Try it. [Open Tasks](#/tasks) <!-- highlight -->", "",
      "### Changed", "- **Breaking:** **Old flag gone.** Use the new one.", "",
      "### Fixed", "- **A fix.** Works now.", "",
      "### Fixed", "- **Kept.** Old text.",
    ].join("\n"));
    expect(out).toContain("## [1.0.0] - 2026-01-01\n\n### Added\n- old\n");
  });

  test("folded notes read the same as before the fold (same ids, categories, highlight), and bump still works", () => {
    const before = buildNotes(CL, FRAGS, "1.0.0", "2026-12-14T00:00:00.000Z").releases[0]!.items;
    const after = parseChangelog(foldFragments(CL, FRAGS))[0]!.items;
    expect(after.map((i) => [i.category, i.title, i.highlight])).toEqual(before.map((i) => [i.category, i.title, i.highlight]));
    expect(after.find((i) => i.title === "A fix")!.id).toBe(before.find((i) => i.title === "A fix")!.id);
    expect(bumpChangelog(foldFragments(CL, FRAGS), "1.1.0", "2026-12-20")).toContain("## [Unreleased]\n\n## [1.1.0] - 2026-12-20\n");
  });

  test("no fragments changes nothing; a bad one or a missing Unreleased throws", () => {
    expect(foldFragments(CL, [])).toBe(CL);
    expect(() => foldFragments(CL, [{ name: "x.md", text: "a" }])).toThrow("changes/x.md");
    expect(() => foldFragments(CL, [{ name: "two-line.new.md", text: "a\nb" }])).toThrow("exactly one non-empty line");
    expect(() => foldFragments("## [1.0.0]\n", FRAGS)).toThrow("no `## [Unreleased]`");
    expect(() => foldFragments(CL, [LINK_ONLY])).toThrow("changes/link-only.new.md: the line has no text to show");
  });

  test("the release preconditions' dry run names a bad fragment and passes good ones", () => {
    expect(foldProblem(CL, FRAGS)).toBeNull();
    expect(foldProblem(CL, [])).toBeNull();
    expect(foldProblem(CL, [FRAGS[0]!, LINK_ONLY])).toBe("changes/ cannot be folded into CHANGELOG.md: changes/link-only.new.md: the line has no text to show");
    expect(foldProblem("## [1.0.0]\n", FRAGS)).toContain("no `## [Unreleased]`");
  });
});

// The reviewer's reproducer: one line, a valid name, yet nothing to show once the jump link is pulled out.
const LINK_ONLY = { name: "link-only.new.md", text: "[Open Tasks](#/tasks)\n" };

describe("changes/ in this repository", () => {
  /** What CI requires of each file in changes/: README.md, or a fragment parseFragment accepts. */
  const validate = (name: string, text: string) => {
    expect([name, FRAGMENT_RE.test(name)]).toEqual([name, true]);
    return parseFragment({ name, text });
  };

  test("the check rejects a link-only fragment", () => {
    expect(() => validate(LINK_ONLY.name, LINK_ONLY.text)).toThrow("no text to show");
  });

  test("every file in changes/ is README.md or a fragment that parses", () => {
    const dir = join(import.meta.dir, "..", "..", CHANGES_DIR);
    for (const name of readdirSync(dir).filter((n) => n !== "README.md")) {
      expect(validate(name, readFileSync(join(dir, name), "utf8")).title.length).toBeGreaterThan(0);
    }
  });
});
