import { afterEach, describe, expect, spyOn, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { whatsnewCommand } from "../../src/commands/whatsnew.command.ts";
import { MAX_IMAGE_BYTES, writeWhatsnew } from "../../src/whatsnew/whatsnew.embed.ts";
import { formatRelease } from "../../src/whatsnew/whatsnew.format.ts";
import { loadNotes, NOTES_FILE } from "../../src/whatsnew/whatsnew.source.ts";
import type { ReleaseNotes } from "../../src/whatsnew/whatsnew.types.ts";
import { useTempHome } from "../test.home.ts";

const ctx = useTempHome();
let log: ReturnType<typeof spyOn> | undefined;
afterEach(() => log?.mockRestore());

const output = async (args: string[]) => {
  const lines: string[] = [];
  log = spyOn(console, "log").mockImplementation((s: unknown) => { lines.push(String(s)); });
  const code = await whatsnewCommand.run(args);
  log.mockRestore();
  return { code, text: lines.join("\n") };
};
const headers = (text: string) => text.split("\n").filter((l) => l.startsWith("== "));

describe("claude-manager whatsnew", () => {
  const released = loadNotes().releases.filter((r) => r.version !== null);
  const hasUnreleased = loadNotes().releases[0]?.version === null;

  test("default: Unreleased (with its build date) plus the latest release only", async () => {
    const { code, text } = await output([]);
    expect(code).toBe(0);
    const want = [...(hasUnreleased ? [`== Unreleased (built ${loadNotes().builtAt.slice(0, 10)}) ==`] : []), `== ${released[0]!.version} (${released[0]!.date}) ==`];
    expect(headers(text)).toEqual(want);
  });

  test("--since lists every newer release (a leading v is fine); a bad version is a usage error", async () => {
    const since = released[2]!.version!;
    const { text } = await output(["--since", `v${since}`]);
    expect(headers(text).filter((h) => !h.includes("Unreleased"))).toEqual(released.slice(0, 2).map((r) => `== ${r.version} (${r.date}) ==`));
    expect(() => whatsnewCommand.run(["--since", "latest"])).toThrow('--since needs a version like 3.20.0, got "latest"');
    expect(() => whatsnewCommand.run(["--bogus"])).toThrow("Usage: claude-manager whatsnew");
  });

  test("a release prints highlights first, then by category, with jump links", () => {
    const text = formatRelease({ version: "1.0.0", date: "2026-01-01", items: [
      { id: "a", category: "fixed", title: "Fix", body: "It works.", highlight: false, links: [] },
      { id: "b", category: "new", title: "Tasks", body: "", highlight: true, links: [{ label: "Open Tasks", href: "#/tasks" }] },
    ] });
    expect(text).toBe("== 1.0.0 (2026-01-01) ==\nHighlights:\n  * Tasks. [Open Tasks: #/tasks]\nFixed:\n  * Fix. It works.");
  });
});

describe("build embedding", () => {
  const repo = () => {
    const root = join(ctx.home, "repo");
    mkdirSync(join(root, "changes"), { recursive: true });
    mkdirSync(join(root, "docs", "whatsnew"), { recursive: true });
    writeFileSync(join(root, "CHANGELOG.md"), "## [Unreleased]\n\n## [1.0.0] - 2026-01-01\n### Added\n- **Old.** x ![shot](docs/whatsnew/shot.png)\n");
    writeFileSync(join(root, "changes", "new-thing.new.md"), "**New thing.** Try it. [Open Tasks](#/tasks)\n");
    writeFileSync(join(root, "changes", "README.md"), "not a fragment\n");
    writeFileSync(join(root, "docs", "whatsnew", "shot.png"), "png");
    return root;
  };

  test("writes notes.json with the dated Unreleased fragments and copies the images", () => {
    const root = repo();
    const out = join(ctx.home, "dist", "whatsnew");
    writeWhatsnew(out, root, "1.0.0", "2026-12-14T09:00:00.000Z");
    const notes = JSON.parse(readFileSync(join(out, NOTES_FILE), "utf8")) as ReleaseNotes;
    expect(notes.version).toBe("1.0.0");
    expect(notes.releases.map((r) => [r.version, r.date])).toEqual([[null, "2026-12-14"], ["1.0.0", "2026-01-01"]]);
    expect(notes.releases[0]!.items[0]).toMatchObject({ title: "New thing", links: [{ href: "#/tasks" }] });
    expect(existsSync(join(out, "shot.png"))).toBe(true);
  });

  test("fails on a missing or oversized image", () => {
    const root = repo();
    writeFileSync(join(root, "docs", "whatsnew", "shot.png"), Buffer.alloc(MAX_IMAGE_BYTES + 1));
    expect(() => writeWhatsnew(join(ctx.home, "out"), root)).toThrow("over the 204800-byte cap");
    writeFileSync(join(root, "CHANGELOG.md"), "## [1.0.0] - 2026-01-01\n- **A.** ![x](docs/whatsnew/gone.png)\n");
    expect(() => writeWhatsnew(join(ctx.home, "out"), root)).toThrow("image gone.png is not in");
  });
});
