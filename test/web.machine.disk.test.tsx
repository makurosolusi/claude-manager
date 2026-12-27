import { afterEach, describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { setCurrentLang } from "../src/lang/lang.ts";
import type { AppsView, SystemView, TrashBatch, TrashView, UsageRow, UsageView } from "../src/server/machine.types.ts";
import { DiskSection, PartDetail, projectFolder, ProjectList, TrashLine } from "../src/web/components/machine.disk.tsx";
import { diskParts, type MachineFacts } from "../src/web/lib/machine.judge.ts";

// test-only fixtures
const MB = 1024 ** 2;
const GB = 1024 ** 3;
const NOW = Date.UTC(2026, 11, 26, 12);
const row = (id: string, bytes: number, over: Partial<UsageRow> = {}): UsageRow =>
  ({ id, group: "claude", label: id, path_display: `~/.claude/${id}`, bytes, files: 3, partial: false, cleanup: null, note: null, reclaimBytes: null, reclaimCount: null, ...over });
const usage = (over: Partial<UsageView> = {}): UsageView => ({
  status: "idle", scannedAt: new Date(NOW - 120_000).toISOString(), tookMs: 100, totalBytes: 120 * MB, error: null, partialReason: null,
  rows: [row("debug-logs", 0), row("plans", 500), row("transcripts", 8 * MB, { cleanup: "transcripts", reclaimBytes: 8 * MB }), row("plugins", 106 * MB),
    row("hint-caches", 0, { group: "temp", path_display: "", note: "bun pm cache rm" })],
  projects: [{ slug: "-private-tmp-x", path_display: "~/.claude/projects/-private-tmp-x", bytes: 9 * MB, sessions: 1, oldestAt: null, newestAt: null },
    { slug: "-Users-me-Projects-my-app", path_display: "~/.claude/projects/-Users-me-Projects-my-app", bytes: MB, sessions: 2, oldestAt: null, newestAt: null }],
  ...over,
});
const disk = (mount: string, roots: SystemView["disks"][number]["roots"]) => ({ mount, roots, totalBytes: 200 * GB, freeBytes: 77 * GB });
const sys = (disks = [disk("/", ["claude", "claude-manager", "temp"])]) => ({ platform: "darwin", disks }) as unknown as SystemView;
const batch = (id: string, over: Partial<TrashBatch> = {}): TrashBatch =>
  ({ id, item: "debug-logs", createdAt: new Date(NOW).toISOString(), expiresAt: new Date(NOW + 6 * 86_400_000).toISOString(), count: 2, bytes: 170 * MB, restorable: true, ...over });
const trash = (batches: TrashBatch[]): TrashView => ({ batches, totalBytes: batches.reduce((s, b) => s + b.bytes, 0), retentionDays: 7 });
const facts = (over: Partial<MachineFacts> = {}): MachineFacts => ({ sys: sys(), procs: null, apps: null, usage: usage(), trash: trash([]), pictures: null, ...over });
const noop = () => {};
const view = (f: MachineFacts, over: { readOnly?: boolean; scanning?: boolean } = {}) => renderToStaticMarkup(
  <DiskSection facts={f} readOnly={over.readOnly ?? false} busy={false} now={NOW} scanning={over.scanning ?? false} onScan={noop} onClean={noop} onRestore={noop} onEmpty={noop} onJumpToPictures={noop} />);

afterEach(() => setCurrentLang("en"));

describe("Disk section", () => {
  test("parts stand biggest first, without 0 B rows or cache commands; small ones are in one closed line", () => {
    const html = view(facts());
    expect(html).toContain('id="machine-disk"');
    expect(html.indexOf('data-part="plugins"')).toBeLessThan(html.indexOf('data-part="transcripts"'));
    expect(html).not.toContain('data-part="debug-logs"');
    expect(html).not.toContain("bun pm cache");
    expect(html).toContain("1 small part · 500 B");
    expect(html).toContain("Checked 2m ago");
    expect(html).toContain("77.0 GB free of 200.0 GB");
  });
  test("Clean up is offered with its amount only where something can go, and not when read-only", () => {
    const html = view(facts());
    expect(html.match(/Clean up…/g)).toHaveLength(1);
    expect(html).toContain("Clean up… 8.0 MB");
    expect(view(facts({ usage: usage({ rows: [row("transcripts", 8 * MB, { cleanup: "transcripts", reclaimBytes: 0 })] }) }))).not.toContain("Clean up…");
    const ro = view(facts({ trash: trash([batch("a")]) }), { readOnly: true });
    expect(ro).not.toContain("Clean up…");
    expect(ro).not.toContain("Check again");
    expect(ro).not.toContain(">Restore<");
    expect(ro).toContain("Copy path");
  });
  test("the Trash line shows only with something in it", () => {
    expect(view(facts())).not.toContain("Trash ·");
    const one = view(facts({ trash: trash([batch("a")]) }));
    expect(one).toContain("170.0 MB</span>, gone in 6 days");
    expect(one).toContain(">Restore</button>");
    expect(one).toContain("Empty Trash");
    const two = view(facts({ trash: trash([batch("a"), batch("b", { item: "plans" })]) }));
    expect(two).toContain("Show 2 batches");
    expect(two).not.toContain("Debug logs · 170.0 MB");
  });
  test("Clean up and Check again are disabled while a write runs", () => {
    const html = renderToStaticMarkup(<DiskSection facts={facts()} readOnly={false} busy now={NOW} scanning={false} onScan={noop} onClean={noop} onRestore={noop} onEmpty={noop} onJumpToPictures={noop} />);
    expect(html).toMatch(/<button[^>]*disabled=""[^>]*>Clean up…/);
    expect(html).toMatch(/<button[^>]*disabled=""[^>]*aria-label="Check again"/);
  });
  test("everything else is grey, ours the accent with a visible width, and an empty part draws nothing", () => {
    const html = view(facts());
    expect(html).toMatch(/min-width:4px" data-share="ours".*?var\(--chart-1\)/);
    expect(html).toMatch(/data-share="rest".*?var\(--chart-5\)/);
    const none = view(facts({ usage: usage({ totalBytes: 0, rows: [] }) }));
    expect(none).not.toContain('data-share="ours"');
  });
  test("a batch is named like its part on this page", () => {
    const html = view(facts({ trash: trash([batch("a", { item: "shell-snapshots" })]) })) + renderToStaticMarkup(
      <TrashLine view={trash([batch("a", { item: "shell-snapshots", restorable: false, attention: "In the way" })])} readOnly={false} busy={false} now={NOW} onRestore={noop} onEmpty={noop} />);
    expect(html).toContain("Terminal leftovers");
    expect(html).not.toContain("Shell snapshots");
  });
  test("a batch that needs attention stays visible with its sentence", () => {
    const html = renderToStaticMarkup(<TrashLine view={trash([batch("a"), batch("b", { restorable: false, attention: "A file is in the way" })])} readOnly={false} busy={false} now={NOW} onRestore={noop} onEmpty={noop} />);
    expect(html).toContain("A file is in the way");
    expect(html.match(/<li/g)).toHaveLength(1);
  });
  test("two volumes get a bar each", () => {
    const html = view(facts({ sys: sys([disk("/", ["claude"]), disk("/Volumes/Data", ["claude-manager"])]) }));
    expect(html.match(/data-volume=/g)).toHaveLength(2);
    expect(html).toContain("What fills Data");
    expect(html).toContain("Main disk");
  });
  test("loading, running, failed, partial and nothing measured", () => {
    expect(view(facts({ usage: null }))).toContain("Loading the disk…");
    const running = view(facts(), { scanning: true });
    expect(running).toContain("Checking now…");
    expect(running).toContain('data-part="plugins"');
    expect(running).toContain('data-act="run"');
    expect(view(facts())).not.toContain('data-act="run"');
    const failed = view(facts({ usage: usage({ status: "error", error: "no access" }) }));
    expect(failed).toContain("Could not check the disk: no access");
    expect(failed).toContain('data-part="plugins"');
    expect(failed).toContain(">Try again<");
    expect(view(facts({ usage: usage({ partialReason: "/tmp/x: time" }) }))).not.toContain("/tmp/x");
    const none = view(facts({ usage: usage({ scannedAt: null, rows: [] }) }));
    expect(none).toContain("Nothing measured yet.");
    expect(none).toContain("Check now");
  });
  test("pictures are a part that jumps to the strip", () => {
    const pictures = { disk: { files: 3, bytes: 200 * MB } } as unknown as MachineFacts["pictures"];
    const html = view(facts({ pictures }));
    expect(html).toContain('data-part="pictures"');
    expect(html).toContain('title="See the pictures"');
  });
  test("an opened row has path, files and projects with real folders first; privacy hides them", () => {
    const u = usage();
    const part = diskParts(u, null).big.find((p) => p.id === "transcripts")!;
    const html = renderToStaticMarkup(<PartDetail part={part} projects={u.projects} hidden={false} now={NOW} />);
    expect(html).toContain("~/.claude/transcripts");
    expect(html).toContain("3 files");
    expect(html.indexOf(">my-app<")).toBeLessThan(html.indexOf("private-tmp-x"));
    const hidden = renderToStaticMarkup(<PartDetail part={part} projects={u.projects} hidden now={NOW} />);
    expect(hidden).toContain("Hidden in privacy mode");
    expect(hidden).not.toContain("my-app");
    expect(view(facts({ apps: { privacy: true } as AppsView }))).not.toContain("Copy path");
    expect(projectFolder("-Users-me")).toBe("~");
    expect(renderToStaticMarkup(<ProjectList projects={u.projects} now={NOW} initial={1} />)).toContain("Show all 2 projects");
  });
  test("a temporary folder's path is never shown", () => {
    const part = diskParts(usage({ rows: [row("claude-temp", 2 * MB, { group: "temp", path_display: "/var/folders/x" })] }), null).big[0]!;
    expect(renderToStaticMarkup(<PartDetail part={part} projects={[]} hidden={false} now={NOW} />)).not.toContain("/var/folders");
  });
  test("Indonesian", () => {
    setCurrentLang("id");
    const html = view(facts({ trash: trash([batch("a")]) }));
    for (const s of ["Riwayat chat", "Bersihkan… 8,0 MB", "1 bagian kecil", "hilang 6 hari lagi", "Pulihkan", "kosong dari"]) expect(html).toContain(s);
    expect(html).not.toContain("Clean up");
  });
});
