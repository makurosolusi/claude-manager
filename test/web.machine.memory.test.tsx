import { describe, expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { setCurrentLang } from "../src/lang/lang.ts";
import type { AppRow, AppsView, ProcRow, SystemView } from "../src/server/machine.types.ts";
import { MemorySection, type MemorySectionProps } from "../src/web/components/machine.memory.tsx";
import { SHARE_COLORS, ShareBar } from "../src/web/components/machine.share.bar.tsx";
import type { MachineFacts } from "../src/web/lib/machine.judge.ts";

// test-only fixtures
const GB = 1024 ** 3;
const noop = () => {};
const proc = (over: Partial<ProcRow> = {}): ProcRow => ({ pid: 100, ppid: 1, cls: "manager", label: "manager m1", rssMb: 1024, cpu: 2, ageSec: 60, startedAt: "2026-11-29T10:00:00Z", managerId: "m1", tty: false, killable: false, why: "", ...over });
const app = (over: Partial<AppRow> = {}): AppRow => ({ asn: "1", pid: 9, startedAt: "x", bundleId: "a.b", name: "Chrome", type: "Foreground", procs: 3, memBytes: GB, freedBytes: GB, cpu: 1, idleMin: 180, inFront: false, protected: null, suggest: null, ...over } as AppRow);
const sys = (over: Partial<SystemView> = {}): SystemView => ({
  platform: "darwin", cpus: 8, load: [1, 1, 1], sampledAt: "x", errors: [], disks: [],
  mem: { totalBytes: 8 * GB, availableBytes: 3 * GB, pressure: "normal", swapUsedBytes: 0, swapTotalBytes: 0 }, ...over,
});
const apps = (over: Partial<AppsView> = {}): AppsView => ({ supported: true, availableBytes: 3 * GB, cap: 4, activitySince: "x", metric: "footprint",
  apps: [app(), app({ asn: "2", name: "Finder", memBytes: GB / 2, protected: "part of macOS" })], ...over } as AppsView);
const PROCS = [proc(), proc({ pid: 7, cls: "host", label: "claude-manager host", managerId: null, rssMb: 100 }),proc({ pid: 4242, cls: "interactive", label: "claude (terminal)", managerId: null, rssMb: 200 })];
const facts = (over: Partial<MachineFacts> = {}): MachineFacts => ({ sys: sys(), procs: PROCS, apps: apps(), usage: null, trash: null, pictures: null, ...over });
const render = (over: Partial<MemorySectionProps> = {}) =>
  renderToStaticMarkup(createElement(MemorySection, { facts: facts(), readOnly: false, busy: false, onStop: noop, onStopAll: noop, onStopProcess: noop, ...over }));
/** What is in view before the process fold. */
const firstView = (html: string) => html.split("<details")[0]!;
const inLang = (lang: "en" | "id", run: () => void) => { setCurrentLang(lang); try { run(); } finally { setCurrentLang("en"); } };

describe("share bar", () => {
  const parts = [{ id: "a", label: "A", pct: 60, color: SHARE_COLORS[0], text: "6 GB · 60%" }, { id: "b", label: "B", pct: 0.1, color: SHARE_COLORS[1], text: "8 MB" }, { id: "c", label: "C", pct: 0, color: SHARE_COLORS[2], text: "0 B" }];

  test("one labelled group; nonzero segments are at least 3 px and named; a zero share is left out", () => {
    const out = renderToStaticMarkup(createElement(ShareBar, { label: "Disk", parts }));
    expect(out).toContain('role="group" aria-label="Disk"');
    expect(out).toContain('aria-label="B, 8 MB"');
    expect(out).toContain('role="tooltip"');
    expect(out).toContain("min-width:4px");
    expect(out).not.toContain('data-share="c"');
    expect(out).not.toContain("data-striped");
  });

  test("stripes end where the named segment ends, with their meaning in words", () => {
    const out = renderToStaticMarkup(createElement(ShareBar, { label: "RAM", parts, striped: { pct: 20, label: "Striped: can be freed", after: "a" }, onPick: noop }));
    expect(out).toContain("left:40%;width:20%");
    expect(out).toContain("Striped: can be freed");
    expect(out).toContain('<button type="button" aria-label="A, 6 GB · 60%"');
  });
});

describe("memory section", () => {
  test("the legend, with only managers open: no pid, no protected app, no system part in view", () => {
    const out = render();
    const view = firstView(out);
    expect(out).toContain('id="machine-memory"');
    expect(out).toContain("lucide-memory-stick");
    expect(view).toContain("About 5.0 GB of 8.0 GB in use");
    for (const name of ["Managers and helpers", "claude-manager", "Your Claude sessions", "Your apps", "macOS and other programs", "Free"]) expect(view).toContain(name);
    expect(view).toContain('href="#/managers/m1"');
    expect(view).toContain("1.0 GB · 2.0% CPU");
    expect(view).toContain("2 parts");
    expect(view).not.toContain("Finder");
    expect(view).not.toContain("Chrome");
    expect(view).not.toContain("4242");
    expect(out).toContain("All processes (3)");
    expect(out).toContain("pid 4242");
  });

  test("each part has its own icon beside its name, after the dot that is the bar's legend", () => {
    const view = firstView(render());
    const icons = ["managers", "self", "sessions", "apps", "system", "free"].map((id) =>
      new RegExp(`<li data-row="${id}"[\\s\\S]*?<span aria-hidden="true"[^>]*rounded-full[^>]*></span><svg[^>]*class="[^"]*lucide-([a-z-]+)[^"]*"[^>]*aria-hidden="true"`).exec(view)?.[1]);
    expect(icons).toEqual(["bot", "layout-dashboard", "terminal-square", "app-window", "cpu", "circle-dashed"]);
  });

  test("apps opened: idle time, Show and Close; protected apps are not listed; read-only drops the buttons", () => {
    const view = firstView(render({ open: "apps" }));
    expect(view).toContain("Chrome");
    expect(view).toContain("Unused for 3h");
    expect(view).toContain('aria-label="Show Chrome"');
    expect(view).toContain('aria-label="Close Chrome"');
    expect(view).not.toContain("Force quit");
    expect(view).not.toContain("Finder");
    const ro = firstView(render({ open: "apps", readOnly: true }));
    expect(ro).toContain("Chrome");
    expect(ro).not.toContain('aria-label="Close Chrome"');
  });

  test("system opened names the parts and says why once; a suggestion stripes the bar", () => {
    const view = firstView(render({ open: "system" }));
    expect(view).toContain("can&#x27;t be closed here");
    expect(view).toContain("Finder");
    expect(view).toContain("Everything else");
    const suggested = render({ facts: facts({ apps: apps({ apps: [app({ suggest: { score: 1, why: "x", extraWorkers: 1 } })] }) }) });
    expect(suggested).toContain("data-striped");
    expect(suggested).toContain("1.0 GB can be freed");
  });

  test("nothing open, nothing running", () => {
    const out = render({ open: "apps", facts: facts({ procs: [], apps: apps({ apps: [] }) }) });
    expect(out).toContain("No apps open.");
    expect(out).not.toContain('data-row="managers"');
    expect(out).not.toContain("Managers and helpers");
  });

  test("loading is a skeleton; a failed source says so and the rest stays", () => {
    expect(render({ facts: facts({ sys: null }) })).toContain('role="status"');
    expect(render({ facts: facts({ sys: null }), failed: { sys: { error: "boom", retry: noop } } })).toContain("Could not read the system load. boom");
    expect(render({ facts: facts({ apps: null }) })).toContain("Still reading who uses it");
    const noApps = render({ facts: facts({ apps: null }), failed: { apps: { error: "boom", retry: noop } } });
    expect(noApps).toContain("Could not read the apps. boom");
    expect(noApps).toContain("Try again");
    expect(noApps).toContain('data-row="managers"');
    expect(noApps).not.toContain("Still reading");
    const noProcs = render({ facts: facts({ procs: null }), failed: { procs: { error: "boom", retry: noop } } });
    expect(noProcs).toContain("Could not read the processes. boom");
    expect(noProcs).toContain("Your apps");
  });

  test("unreadable memory says so instead of drawing a bar", () => {
    const s = sys();
    const out = render({ facts: facts({ sys: { ...s, mem: { ...s.mem, availableBytes: null } } }) });
    expect(out).toContain("Could not read the memory");
    expect(out).not.toContain('role="group"');
    expect(out).toContain("All processes");
  });

  test("privacy, Linux and Windows never guess who", () => {
    const hidden = render({ facts: facts({ procs: [], apps: apps({ privacy: true, apps: [] }) }) });
    expect(hidden).toContain('aria-label="In use,');
    expect(hidden).not.toContain("Your apps");
    const linux = render({ facts: facts({ sys: sys({ platform: "linux" }), apps: apps({ supported: false, apps: [] }) }) });
    expect(linux).toContain("Apps can&#x27;t be listed");
    expect(linux).toContain("System and other programs");
    expect(linux).not.toContain('data-row="apps"');
    const windows = render({ facts: facts({ sys: sys({ platform: "other" }), procs: [], apps: apps({ supported: false, apps: [] }) }) });
    expect(windows).toContain("on Windows yet");
    expect(windows).not.toContain("<details");
    expect(windows).not.toContain("data-row");
  });

  test("speaks Indonesian", () => {
    inLang("id", () => {
      const out = render({ open: "apps" });
      expect(out).toContain("Sekitar 5,0 GB dari 8,0 GB terpakai");
      expect(out).toContain("Manager dan helper");
      expect(out).toContain("Tidak dipakai selama");
      expect(out).toContain('aria-label="Tutup aplikasi Chrome"');
      expect(out).toContain("Semua process (3)");
      expect(out).not.toContain("Your apps");
    });
  });
});
