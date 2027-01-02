import { describe, expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { setCurrentLang } from "../src/lang/lang.ts";
import type { CleanupId, CleanupPreview, MachineHistory, SystemView } from "../src/server/machine.types.ts";
import { MachineAdvice, type AdviceListProps } from "../src/web/components/machine.advice.tsx";
import { MachineHead, type HeadProps } from "../src/web/components/machine.head.tsx";
import { runsOf } from "../src/web/components/machine.spark.tsx";
import { dismiss, readDismissed } from "../src/web/lib/advice.dismiss.ts";
import type { Advice, MachineFacts } from "../src/web/lib/machine.judge.ts";
import { tidyUp, undoTidy } from "../src/web/lib/machine.tidy.ts";

// test-only fixtures
const GB = 1024 ** 3;
const NOW = Date.parse("2026-12-26T12:00:00Z");
const noop = () => {};
const sys: SystemView = {
  platform: "darwin", cpus: 8, load: [1, 1, 1], sampledAt: "x", errors: [],
  mem: { totalBytes: 8 * GB, availableBytes: 3 * GB, pressure: "normal", swapUsedBytes: 0, swapTotalBytes: 0 },
  disks: [{ mount: "~", totalBytes: 500 * GB, freeBytes: 200 * GB, roots: ["home"] }],
};
const facts: MachineFacts = { sys, procs: [], apps: null, usage: null, trash: null, pictures: null };
const advice: Advice = { id: "tidy", tone: "info", name: "Tidy up leftovers", why: "Only machine files.", gainBytes: GB, gainText: "Frees 1.0 GB", action: "Tidy up", items: ["debug-logs"] } as Advice;
const history: MachineHistory = { points: [], tidied: { at: "2026-12-26T09:00:00Z", moved: 3, size: "1.5 GB" } };
const head = (over: Partial<HeadProps> = {}) => renderToStaticMarkup(createElement(MachineHead, {
  facts, advice: [advice], history: null, now: NOW, settled: true, onJump: noop, ...over,
}));
const list = (over: Partial<AdviceListProps> = {}) => renderToStaticMarkup(createElement(MachineAdvice, {
  advice: [advice], loading: false, readOnly: false, busy: false, pending: null, ignored: new Set<string>(), forceQuit: "Force quit",
  rows: [], onRun: noop, onShow: noop, onSeeLeftovers: noop, onDismiss: noop, ...over,
}));

const preview = (item: CleanupId, over: Partial<CleanupPreview> = {}): CleanupPreview =>
  ({ planId: item, item, olderThanDays: 30, retentionDays: 30, count: 2, bytes: 10, protectedSkipped: 0, sample: [], blocked: null, expiresAt: "x", partialReason: null, ...over });

describe("tidy up", () => {
  test("never touches transcripts, file history or plans, even when asked to", async () => {
    const asked: CleanupId[] = [];
    await tidyUp(["transcripts", "file-history", "plans", "debug-logs"], {
      preview: async (item) => { asked.push(item); return preview(item, { count: 0 }); },
      run: async () => { throw new Error("nothing to run"); },
    });
    expect(asked).toEqual(["debug-logs"]);
  });

  test("a blocked or failing part is skipped and named; Undo restores exactly the batches made", async () => {
    const done = await tidyUp(["shell-snapshots", "debug-logs", "paste-cache"], {
      preview: async (item) => preview(item, item === "shell-snapshots" ? { blocked: "locked" } : {}),
      run: async (planId) => {
        if (planId === "paste-cache") throw new Error("disk busy");
        return { batch: `batch-${planId}`, moved: 2, bytes: 10, skipped: [], partialReason: null };
      },
    });
    expect(done).toEqual({ batches: ["batch-debug-logs"], moved: 2, bytes: 10, skipped: ["shell-snapshots", "paste-cache"] });
    const restored: string[] = [];
    const back = await undoTidy(done.batches, async (batch) => {
      restored.push(batch);
      return { batches: [], totalBytes: 0, retentionDays: 7, restored: 2, kept: 0, skipped: [] };
    });
    expect(restored).toEqual(["batch-debug-logs"]);
    expect(back.restored).toBe(2);
  });
});

describe("not now", () => {
  test("hides for 24 hours; blocked storage keeps nothing", () => {
    const before = globalThis.localStorage;
    const kept = new Map<string, string>();
    try {
      globalThis.localStorage = { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => { kept.set(k, v); } } as Storage;
      dismiss("k", "tidy", NOW);
      expect([...readDismissed("k", NOW + 86_399_000)]).toEqual(["tidy"]);
      expect([...readDismissed("k", NOW + 86_400_000)]).toEqual([]);
      globalThis.localStorage = { getItem: () => { throw new Error("blocked"); }, setItem: () => { throw new Error("blocked"); } } as unknown as Storage;
      dismiss("k", "tidy", NOW);
      expect(readDismissed("k", NOW).size).toBe(0);
    } finally { globalThis.localStorage = before; }
  });
});

describe("head", () => {
  test("a gap breaks the 24 h line", () => {
    const line = { points: [{ at: 0, value: 0 }, { at: 1, value: null }, { at: 2, value: 1 }], fullest: { at: 2, value: 1 } };
    expect(runsOf(line, (v) => v)).toEqual(["0.00,24.00 0.00,24.00", "100.00,0.00 100.00,0.00"]);
  });

  test("loading has no gauges; loaded has three, no action of its own and no line without an hour of samples", () => {
    expect(head({ facts: { ...facts, sys: null } })).not.toContain("data-gauge");
    const out = head({ history });
    expect(out.split("data-gauge=").length - 1).toBe(3);
    expect(out).not.toContain("Tidy up");
    expect(out).not.toContain('role="slider"');
  });

  test("each gauge has its icon; a good verdict looks until it is settled", () => {
    const settled = head({ history });
    for (const icon of ["lucide-memory-stick", "lucide-cpu", "lucide-hard-drive"]) expect(settled).toContain(icon);
    const bigCheck = /lucide-circle-check [^"]*size-7/;
    expect(settled).toMatch(bigCheck);
    expect(settled).not.toContain("data-act");
    const looking = head({ history, settled: false });
    expect(looking).toContain('data-act="look"');
    expect(looking).not.toMatch(bigCheck);
  });

  test("a processor load past 100% is shown as 100%", () => {
    const points = Array.from({ length: 13 }, (_, i) => ({ at: NOW - (12 - i) * 300_000, memUsedPct: 50, loadPct: i === 6 ? 118 : 40, diskFreeBytes: null }));
    const out = head({ history: { ...history, points } });
    expect(out).toContain("100%");
    expect(out).not.toContain("118%");
  });

  test("a nearly full disk has one button beside the headline; a good computer has none", () => {
    const full: MachineFacts = { ...facts, sys: { ...sys, disks: [{ ...sys.disks[0]!, freeBytes: 5 * GB }] } };
    expect(head({ facts: full, advice: [] })).toContain(">See what uses the disk</button>");
    expect(head({ facts: full })).toContain(">See what to do</button>");
    expect(head()).not.toContain(">See what");
  });

  test("Windows shows its processor only when that was read, and never as a button that opens nothing", () => {
    const windows = (cpuPct: number | null) => head({ facts: { ...facts, sys: { ...sys, platform: "other", load: [0, 0, 0], cpuPct } } });
    expect(windows(null)).not.toContain('data-gauge="cpu"');
    expect(windows(null)).toContain("does not report how busy the processor is");
    expect(windows(40)).toContain("40% busy");
    expect(windows(40)).not.toContain("does not report how busy");
    expect(windows(40)).not.toContain("aria-expanded");
    expect(head()).toContain('aria-expanded="false"');
  });

  test("the processor is called what the card calls it, in both languages", () => {
    const named = () => expect(head()).toContain("CPU</span>");
    named();
    setCurrentLang("id");
    try { named(); } finally { setCurrentLang("en"); }
  });

  test("the tidied line speaks Indonesian with a decimal comma", () => {
    setCurrentLang("id");
    try {
      const out = head({ history });
      expect(out).toContain("1,5 GB");
      expect(out).not.toContain("Tidied");
    } finally { setCurrentLang("en"); }
  });
});

describe("worth doing", () => {
  test("a row with its button; gone when empty; read-only keeps the row without the button", () => {
    expect(list()).toContain("Frees 1.0 GB");
    expect(list()).toContain(">Tidy up · 1.0 GB</button>");
    const two = list({ advice: [advice, { ...advice, id: "empty-trash", action: "Empty Trash" }] });
    expect(two.split("Tidy up · 1.0 GB").length - 1).toBe(1);
    expect(two).toContain(">Empty Trash</button>");
    expect(list({ advice: [] })).toBe("");
    const ro = list({ readOnly: true });
    expect(ro).toContain("Only machine files.");
    expect(ro).not.toContain(">Tidy up · 1.0 GB</button>");
  });
});
