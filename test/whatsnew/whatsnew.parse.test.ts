import { describe, expect, spyOn, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { headingCategory, itemId, MAX_HIGHLIGHTS, MAX_TITLE, parseChangelog, parseFragment, parseItem } from "../../src/whatsnew/whatsnew.parse.ts";
import { buildNotes } from "../../src/whatsnew/whatsnew.source.ts";

const CL = `# Changelog

Intro text with [a link](https://example.test).

## [Unreleased]

### Added
- **Tasks board.** Drag cards between columns. [Open Tasks](#/tasks)
- Plain bullet first sentence. And the rest of it.

### Changed (closing card)
- **The closing card reads like a summary.** Shorter now.

### Added
- **Second added.** From a repeated heading. ![board](docs/whatsnew/board.png)

### Changed
- **Breaking: env tokens are no longer used**, only registered connections are.

## [3.21.0] - 2026-12-11

### Fixed
- **Sidebar fixed.** <!-- highlight --> Rows stay.
  - **Nested:** a sub point.
- Security note.

### Removed
- The old page.
`;

describe("parseChangelog", () => {
  const [unreleased, rel] = parseChangelog(CL);

  test("sections: Unreleased has no version or date, a release has both", () => {
    expect(unreleased!.version).toBeNull();
    expect(unreleased!.date).toBeNull();
    expect(rel!.version).toBe("3.21.0");
    expect(rel!.date).toBe("2026-12-11");
  });

  test("categories by heading's first word, repeated headings merged, Breaking bullets", () => {
    expect(unreleased!.items.map((i) => [i.category, i.title])).toEqual([
      ["new", "Tasks board"],
      ["new", "Plain bullet first sentence"],
      ["new", "Second added"],
      ["improved", "The closing card reads like a summary"],
      ["breaking", "env tokens are no longer used"],
    ]);
    expect(rel!.items.map((i) => i.category)).toEqual(["fixed", "fixed", "breaking"]);
    for (const [h, c] of [["Added", "new"], ["New", "new"], ["Improved", "improved"], ["Security", "fixed"], ["Deprecated", "breaking"], ["Performance", "improved"], ["Notes", null], ["Known limits", null]] as const) expect(headingCategory(h)).toBe(c);
  });

  test("Known limits and Notes sections are left out, nested lines included", () => {
    const [r] = parseChangelog("## [1.0.0] - 2026-01-01\n### Added\n- **A.** x\n### Known limits\n- No Windows yet.\n  - nested caveat\n### Notes\n- Restart once.\n### Fixed\n- **B.** y\n");
    expect(r!.items.map((i) => [i.category, i.title, i.body])).toEqual([["new", "A", "x"], ["fixed", "B", "y"]]);
  });

  test("a bold word inside a sentence is not the title; long titles are cut at a word with an ellipsis", () => {
    const k = parseItem("**⌘K** finds bots, managers and divisions by name. The top bar shows who is working.", "new")!;
    expect([k.title, k.body]).toEqual(["⌘K finds bots, managers and divisions by name", "The top bar shows who is working."]);
    expect(parseItem("**Lead**, then the rest.", "new")!.title).toBe("Lead");
    const long = `Chat events now carry their time, and consecutive tool-only messages fold into one run of calls ${"so ".repeat(10)}end. Next.`;
    const item = parseItem(long, "improved")!;
    expect(item.title.length).toBeLessThanOrEqual(MAX_TITLE);
    expect(item.title).toEndWith("…");
    expect(item.title).not.toContain(" …");
    expect(item.body).toBe(long); // nothing is lost when the title is cut
    expect(parseItem(`**${"Word ".repeat(30)}.** b`, "new")!.title.length).toBeLessThanOrEqual(MAX_TITLE);
  });

  test("a line of one long sentence is shown whole once, not cut and repeated", () => {
    const line = "A browser an agent opens no longer plays sound on your computer, while one you open yourself still does";
    expect(parseItem(`${line}. [Open Browser](#/browser)`, "fixed")).toMatchObject({ title: line, body: "[Open Browser](#/browser)" });
    const linked = parseItem(`${line}, see [docs](https://example.test/a).`, "fixed")!; // test-only URL
    expect(linked.title).toEndWith("…");
    expect(linked.body).toContain("[docs](https://example.test/a)");
    expect(parseItem(`${"word ".repeat(80)}end.`, "new")!.title.length).toBeLessThanOrEqual(MAX_TITLE);
  });

  test("only https links stay links in the body; http, relative and mailto keep just their text", () => {
    const i = parseItem("**X.** See [docs](https://example.test/a), [old](http://example.test/b), [file](docs/x.md) and [mail](mailto:a@example.test).", "new")!; // test-only URLs
    expect(i.body).toBe("See [docs](https://example.test/a), old, file and mail.");
  });

  test("title and body: bold lead or first sentence; leading punctuation trimmed; nested lines join the body", () => {
    const [tasks, plain, , , breaking] = unreleased!.items;
    expect(tasks!.body).toBe("Drag cards between columns. [Open Tasks](#/tasks)");
    expect(plain!.body).toBe("And the rest of it.");
    expect(breaking!.body).toBe("only registered connections are.");
    expect(rel!.items[0]!.body).toBe("Rows stay.\n- **Nested:** a sub point.");
  });

  test("jump links are listed and stay in the text; the first image becomes the media name", () => {
    expect(unreleased!.items[0]!.links).toEqual([{ label: "Open Tasks", href: "#/tasks" }]);
    expect(unreleased!.items[2]!.image).toBe("board.png");
    expect(unreleased!.items[2]!.body).toBe("From a repeated heading.");
    const other = parseItem("**X.** See [docs](https://example.test/x).", "new")!;
    expect(other.body).toBe("See [docs](https://example.test/x).");
    expect(parseItem("**X.** ![remote](https://example.test/a.png) y", "new")!.image).toBeUndefined();
  });

  test("highlights are flagged and capped per release; ids are stable", () => {
    expect(rel!.items[0]!.highlight).toBe(true);
    expect(rel!.items[0]!.body).not.toContain("highlight");
    const many = Array.from({ length: 5 }, (_, i) => `- **H${i}.** x <!-- highlight -->`).join("\n");
    const [r] = parseChangelog(`## [1.0.0] - 2026-01-01\n### Added\n${many}\n`);
    expect(r!.items.filter((i) => i.highlight)).toHaveLength(MAX_HIGHLIGHTS);
    expect(r!.items.slice(0, MAX_HIGHLIGHTS).every((i) => i.highlight)).toBe(true);
    expect(parseChangelog(CL)[0]!.items[0]!.id).toBe(unreleased!.items[0]!.id);
    expect(itemId("a  b\n")).toBe(itemId("a b"));
    expect(itemId("a b")).toHaveLength(12);
  });

  test("malformed input never throws: no sections, odd headings and empty bullets are skipped", () => {
    expect(parseChangelog("")).toEqual([]);
    expect(parseChangelog("just text\n- a bullet outside any section")).toEqual([]);
    const odd = parseChangelog("## Not a version\n- skipped\n## [1.2]\n- skipped\n## [2.0.0]\n- \n-\n- kept\n");
    expect(odd).toEqual([{ version: "2.0.0", date: null, items: [expect.objectContaining({ title: "kept", category: "improved" })] }]);
  });

  test("the real CHANGELOG parses: its Unreleased text and at least one release, no empty titles", () => {
    const real = parseChangelog(readFileSync(join(import.meta.dir, "..", "..", "CHANGELOG.md"), "utf8"));
    expect(real.filter((r) => r.version !== null).length).toBeGreaterThan(0);
    expect(real.flatMap((r) => r.items).every((i) => i.title.length > 0)).toBe(true);
  });
});

describe("fragments and build notes", () => {
  test("a fragment takes its category from the name; a bad name or content throws naming the file", () => {
    const f = parseFragment({ name: "whatsnew-page.new.md", text: "**What's new.** A page. [Open What's new](#/whatsnew) <!-- highlight -->\n" });
    expect(f).toMatchObject({ category: "new", title: "What's new", body: "A page. [Open What's new](#/whatsnew)", highlight: true, links: [{ label: "Open What's new", href: "#/whatsnew" }] });
    expect(() => parseFragment({ name: "README.md", text: "x" })).toThrow("changes/README.md");
    expect(() => parseFragment({ name: "ab.new.md", text: "x" })).toThrow("not a fragment name");
    expect(() => parseFragment({ name: "two-lines.fixed.md", text: "a\nb\n" })).toThrow("exactly one non-empty line, found 2");
    expect(() => parseFragment({ name: "empty.fixed.md", text: "\n" })).toThrow("found 0");
  });

  test("Unreleased gets the build date and the fragments; an empty Unreleased is left out", () => {
    const notes = buildNotes(CL, [{ name: "frag-one.fixed.md", text: "**Frag.** Fixed it." }], "3.21.0", "2026-12-14T10:00:00.000Z");
    expect(notes.version).toBe("3.21.0");
    expect(notes.releases[0]).toMatchObject({ version: null, date: "2026-12-14" });
    expect(notes.releases[0]!.items.some((i) => i.title === "Frag" && i.category === "fixed")).toBe(true);
    const none = buildNotes("## [Unreleased]\n\n## [1.0.0] - 2026-01-01\n- **A.** b\n", [], "1.0.0", "2026-01-02T00:00:00.000Z");
    expect(none.releases.map((r) => r.version)).toEqual(["1.0.0"]);
  });

  test("a malformed fragment is skipped with a warning naming it; the other notes still show", () => {
    const warn = spyOn(console, "warn").mockImplementation(() => {});
    try {
      const notes = buildNotes(CL, [{ name: "link-only.new.md", text: "[Open Tasks](#/tasks)\n" }, { name: "good-one.fixed.md", text: "**Good.** Fine." }], "3.21.0", "2026-12-14T10:00:00.000Z");
      const titles = notes.releases[0]!.items.map((i) => i.title);
      expect(titles).toContain("Good");
      expect(titles).toContain("Tasks board"); // the CHANGELOG's Unreleased text is kept
      expect(notes.releases.some((r) => r.version === "3.21.0")).toBe(true);
      expect(warn).toHaveBeenCalledTimes(1);
      expect(String(warn.mock.calls[0]![0])).toContain("changes/link-only.new.md");
    } finally {
      warn.mockRestore();
    }
  });
});
