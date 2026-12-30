import { describe, expect, test } from "bun:test";
import { clearUpdateCache, offerOf, updateModule, updateView } from "../src/server/update.api.ts";
import { releaseNotes } from "../src/update/update.notes.ts";

import { useTempHome } from "./test.home.ts";

useTempHome();

// A short, real excerpt of the v3.35.0 release text.
const EXCERPT = `### Added
- Slash commands work in the message box: type \`/\` to see them all with what they do, for example \`/effort high\`.
- **Your manager no longer stops silently with work left.** When it finishes something while other open work is still its turn, it is reminded once which items.

### Changed
- **Ask about something that waits for you in the message box.** Press Ask on it and it stands above the box of its chat. [Open Needs you](#/managers/needs-you)
- **A request that asks for several things is closed only when each one has an answer: done, dropped with a reason, or moved to another task.**
- **No speech server is built in any more.** Your speech key goes only to an address you saved yourself.
- **The Reminders card only lists reminders.** To add one, ask your manager or use the [Reminders page](#/reminders).

### Fixed
- **The buttons under an answer stand in one row.** Reply and Discuss again now sit beside Copy.
- **No more false "as of" time.** The small label no longer appears after a reload.


macOS app: download claude-manager-macos-arm64.app.zip (or .dmg) for Apple silicon.`;

describe("releaseNotes", () => {
  test("the v3.35.0 text gives six notes, new first, plain", () => {
    const notes = releaseNotes(EXCERPT);
    expect(notes.map((n) => n.kind)).toEqual(["new", "improved", "improved", "improved", "improved", "fixed"]);
    expect(notes[0]).toEqual({ kind: "new", title: "Your manager no longer stops silently with work left", text: "When it finishes something while other open work is still its turn, it is reminded once which items." });
    expect(notes[1]!.text).toBe("Press Ask on it and it stands above the box of its chat."); // the closing jump link is gone
    expect(notes[4]!.text).toBe("To add one, ask your manager or use the Reminders page.");
  });

  test("markdown, links, HTML and comments are stripped; a long text is cut at a word", () => {
    const [n] = releaseNotes(`### Fixed\n- **A \`code\` <b>title</b>.** See [the _docs_](https://x.test/a) <!-- secret --> now ![p](p.png). ${"word ".repeat(80)}`);
    expect(n!.title).toBe("A code title");
    expect(n!.text).toStartWith("See the docs now . word word");
    expect(n!.text.length).toBeLessThanOrEqual(200);
    expect(n!.text).toEndWith("word…");
  });

  test("highlights come first inside their kind, at most six", () => {
    const body = `### Changed\n${Array.from({ length: 8 }, (_, i) => `- **T${i}.** x`).join("\n")}\n- **Star.** x <!-- highlight -->`;
    const notes = releaseNotes(body);
    expect(notes).toHaveLength(6);
    expect(notes[0]).toEqual({ kind: "improved", title: "Star", text: "x" });
  });

  test("no headings or no bold titles gives nothing", () => {
    for (const body of ["", "Just words.\nMore words.", "- **Loose.** x", "### Added\n- plain line.\n- A **bold** word inside.\n- **⌘K** finds things.", "## What's new\n- **Other heading.** x", "### Added\n**", "<!-- ### Added\n- **x.** y"]) {
      expect(releaseNotes(body)).toEqual([]);
    }
  });

  test("a 1 MB or hostile text is quick and never throws", () => {
    for (const body of [`### Added\n${"- **Big.** text\n".repeat(70_000)}`, `### Added\n- **${"[".repeat(1_000_000)}`, `### Added\n${"<!--".repeat(250_000)}`]) {
      const started = performance.now();
      expect(releaseNotes(body).length).toBeLessThanOrEqual(6);
      expect(performance.now() - started).toBeLessThan(50);
    }
  });
});

describe("GET /api/update notes", () => {
  const answer = async () => ((await (await updateModule.read(undefined as never, new URL("http://x/api/update")))!.json()) as { notes: unknown[] });

  test("given for a newer release, from the same check", async () => {
    clearUpdateCache();
    await updateView(false, async () => ({ tag: "v99.0.0", body: EXCERPT, sizes: {} }));
    expect((await answer()).notes).toHaveLength(6);
    clearUpdateCache();
  });

  test("[] when the release is not newer", async () => {
    expect(offerOf({ current: "3.35.0", latest: "3.35.0", newer: false, url: null }, true, null, undefined, releaseNotes(EXCERPT)).notes).toEqual([]);
  });
});
