import { describe, expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { CleanupPreview, ProcRow, SystemView, TrashView, UsageView } from "../src/server/machine.types.ts";
import { CleanupDialog, keepNote } from "../src/web/components/machine.cleanup.dialog.tsx";
import { setCurrentLang } from "../src/lang/lang.ts";
import { MACHINE_SAY } from "../src/web/lib/machine.words.ts";
import { byManager, ProcessesPanel, sortProcs } from "../src/web/components/machine.processes.tsx";
import { SystemPanel } from "../src/web/components/machine.system.tsx";
import { TrashPanel, trashConfirm } from "../src/web/components/machine.trash.tsx";
import { UsagePanel } from "../src/web/components/machine.usage.tsx";
import { ApiWriteError } from "../src/web/lib/api.write.ts";
import { runPlan } from "../src/web/lib/machine.flow.ts";
import { cleanupSummary, daysLeft, fmtBytes, groupProcs, killSummary, pctOf, previewBody, restoreSummary, stopAllLabel, stopAllText, stopText } from "../src/web/lib/machine.ts";

const { expired: EXPIRED_TEXT, trashNote: TRASH_NOTE, winLine: PROCS_UNSUPPORTED } = MACHINE_SAY("en");

// test-only fixtures
const html = (el: ReturnType<typeof createElement>) => renderToStaticMarkup(el);
const count = (s: string, needle: string) => s.split(needle).length - 1;
const noop = () => {};
const NOW = Date.parse("2026-11-29T12:00:00Z");
const proc = (over: Partial<ProcRow> = {}): ProcRow => ({ pid: 100, ppid: 1, cls: "mcp-orphan", label: "claude-manager mcp", rssMb: 40, cpu: 1.5, ageSec: 7200, startedAt: "2026-11-29T10:00:00Z", managerId: null, tty: false, killable: true, why: "", ...over });

const sys = (): SystemView => ({
  platform: "darwin", cpus: 8, load: [1.5, 1.2, 1], sampledAt: "x", errors: [],
  mem: { totalBytes: 16 * 1024 ** 3, availableBytes: 4 * 1024 ** 3, pressure: "warning", swapUsedBytes: 1024 ** 3, swapTotalBytes: 2 * 1024 ** 3 },
  disks: [{ mount: "~", totalBytes: 500 * 1024 ** 3, freeBytes: 20 * 1024 ** 3, roots: ["home", "claude"] }],
});
const usage = (over: Partial<UsageView> = {}): UsageView => ({
  status: "idle", scannedAt: "2026-11-29T11:00:00Z", tookMs: 5, totalBytes: 2048, error: null, partialReason: null,
  rows: [
    { id: "projects", group: "claude", label: "Transcripts", path_display: "~/.claude/projects", bytes: 2048, files: 3, partial: false, cleanup: "transcripts", note: null, reclaimBytes: null, reclaimCount: null },
    { id: "history", group: "claude", label: "History", path_display: "~/.claude/history.jsonl", bytes: 10, files: 1, partial: false, cleanup: null, note: null, reclaimBytes: null, reclaimCount: null },
  ],
  projects: [{ slug: "a", path_display: "~/work/a", bytes: 1024, sessions: 2, oldestAt: null, newestAt: "2026-11-28T00:00:00Z" }],
  ...over,
});
const plan = (over: Partial<CleanupPreview> = {}): CleanupPreview => ({ planId: "p1", item: "transcripts", olderThanDays: 30, retentionDays: 30, count: 4, bytes: 4096, protectedSkipped: 2, sample: ["~/.claude/projects/a/x.jsonl"], blocked: null, expiresAt: "x", partialReason: null, ...over });
const dlg = (over: Record<string, unknown> = {}) =>
  html(createElement(CleanupDialog, { item: "transcripts", older: "r", preview: plan(), loading: false, busy: false, now: NOW, onOlder: noop, onConfirm: noop, onCancel: noop, ...over } as never));

describe("cleanup plan expiry", () => {
  const ran = { batch: "b", moved: 1, bytes: 10, skipped: [], partialReason: null };
  test("a 410 reopens the dialog once and says the preview expired; success and other errors do not reopen", async () => {
    let reopened = 0;
    const gone = async () => { throw new ApiWriteError("POST", "/api/machine/cleanup/run", 410, "this cleanup plan expired; preview again"); };
    expect(await runPlan("p1", () => reopened++, gone)).toEqual({ tone: "danger", text: EXPIRED_TEXT });
    expect(reopened).toBe(1);
    expect(await runPlan("p1", () => reopened++, async () => ran)).toBe(cleanupSummary(ran));
    await expect(runPlan("p1", () => reopened++, async () => { throw new ApiWriteError("POST", "/x", 409, "locked"); })).rejects.toThrow("locked");
    expect(reopened).toBe(1);
  });
});

describe("machine formatters", () => {
  test("bytes, percent and days left", () => {
    expect(fmtBytes(512)).toBe("512 B");
    expect(fmtBytes(1536)).toBe("1.5 KB");
    expect(fmtBytes(3 * 1024 ** 3)).toBe("3.0 GB");
    expect(pctOf(1, 4)).toBe(25);
    expect(pctOf(5, 0)).toBe(0);
    expect(pctOf(9, 4)).toBe(100);
    expect(daysLeft("2026-12-03T12:00:00Z", NOW)).toBe(4);
    expect(daysLeft("2026-11-01T00:00:00Z", NOW)).toBe(0);
  });

  test("the preview body omits olderThanDays for R", () => {
    expect(previewBody("plans", "r")).toEqual({ item: "plans" });
    expect(previewBody("plans", "14")).toEqual({ item: "plans", olderThanDays: 14 });
  });

  test("groups: killable leftovers apart; sessions, zombies, managers and cm keep no Stop", () => {
    const g = groupProcs([
      proc(), proc({ pid: 2, cls: "interactive", killable: false }), proc({ pid: 3, cls: "zombie", killable: false }),
      proc({ pid: 4, cls: "manager", killable: false }), proc({ pid: 5, cls: "host", killable: false }), proc({ pid: 6, cls: "bun-orphan" }),
      proc({ pid: 7, cls: "interactive", killable: true }), // a lying row: interactive is never offered Stop
    ]);
    expect(g.leftovers.map((p) => p.pid)).toEqual([100, 6]);
    expect(g.sessions.map((p) => p.pid)).toEqual([2, 7]);
    expect([g.zombies.length, g.managers.length, g.cm.length]).toEqual([1, 1, 1]);
  });

  test("confirm text is exact and adds the scheduled-job note for detached claude", () => {
    expect(stopText(proc())).toBe("Stop claude-manager mcp (pid 100, 40 MB, up 2h)? It gets SIGTERM, then SIGKILL after 3 s. Unsaved work in it is lost. This can't be undone.");
    expect(stopText(proc({ cls: "claude-detached" }))).toContain("If it's a scheduled job of yours, don't stop it.");
    expect(stopAllLabel([proc(), proc({ pid: 2, rssMb: 2048 })])).toBe("Stop all leftovers (2 · 2.0 GB)");
    expect(stopAllText([proc()])).toContain("Stop 1 leftover process (40 MB)?");
  });

  test("kill summary counts stopped, already gone and refused apart; only a refusal is not ok", () => {
    expect(killSummary([{ pid: 1, outcome: "stopped", message: "" }])).toEqual({ ok: true, text: "Stopped 1 process." });
    const r = killSummary([{ pid: 1, outcome: "killed", message: "" }, { pid: 2, outcome: "refused", message: "pid reused" }]);
    expect(r.ok).toBe(false);
    expect(r.text).toBe("Stopped 1 process. Refused: pid 2 (pid reused)");
    const mixed = killSummary([{ pid: 1, outcome: "stopped", message: "" }, { pid: 2, outcome: "killed", message: "" }, { pid: 3, outcome: "gone", message: "" }, { pid: 4, outcome: "gone", message: "" }]);
    expect(mixed).toEqual({ ok: true, text: "Stopped 2 processes. 2 were already gone." });
    expect(killSummary([{ pid: 3, outcome: "gone", message: "" }]).text).toBe("Stopped 0 processes. 1 was already gone.");
  });

  test("restore reports the server's restored and kept counts, and the reasons for what stayed", () => {
    const v = { batches: [], totalBytes: 0, retentionDays: 7, skipped: [] };
    expect(restoreSummary({ ...v, restored: 0, kept: 0 })).toBe("Nothing to restore.");
    expect(restoreSummary({ ...v, restored: 3, kept: 0 })).toBe("Restored 3 items.");
    expect(restoreSummary({ ...v, restored: 2, kept: 1, skipped: [{ reason: "path taken", count: 1 }] })).toBe("Restored 2 items; 1 item kept in the trash (1 path taken).");
    expect(restoreSummary({ ...v, restored: 0, kept: 4, skipped: [{ reason: "path taken", count: 3 }, { reason: "unsafe path", count: 1 }] }))
      .toBe("Nothing restored: 4 items kept in the trash (3 path taken; 1 unsafe path).");
  });

  test("a cleanup notice carries the trash sentence, and a run cut short says so", () => {
    const text = cleanupSummary({ batch: "b", moved: 3, bytes: 2048, skipped: [{ reason: "in use", count: 1 }], partialReason: null });
    expect(text).toBe(`Cleaned up 3 items (2.0 KB). ${TRASH_NOTE} Skipped: 1 in use.`);
    expect(cleanupSummary({ batch: "b", moved: 0, bytes: 0, skipped: [], partialReason: "ran out of its 60 s budget after 0 of 2 entries" })).toContain(" Partial run: ran out of its 60 s budget after 0 of 2 entries.");
    expect(TRASH_NOTE).toBe("Moved to trash. Space is freed when the trash empties in 7 days, or now with Empty trash.");
  });
});

describe("machine system", () => {
  test("RAM, pressure badge, swap, load against cores and a bar per volume", () => {
    const out = html(createElement(SystemPanel, { sys: sys() }));
    expect(out).toContain("Memory pressure: Warning");
    expect(out).toContain("4.0 GB available of 16.0 GB");
    expect(out).toContain("1.0 GB of 2.0 GB");
    expect(out).toContain("8 cores");
    expect(out).toContain("1.50 / 1.20 / 1.00");
    expect(out).toContain("20.0 GB free of 500.0 GB");
    expect(out).toContain("home, Claude");
  });

  test("unreadable memory shows a dash: no '0 B available' and no RAM bar", () => {
    const s = sys();
    const out = html(createElement(SystemPanel, { sys: { ...s, mem: { ...s.mem, availableBytes: null } } }));
    expect(out).toContain("— available of 16.0 GB");
    expect(out).not.toContain("0 B");
    expect(out).not.toContain('aria-label="RAM used"');
    expect(out).toContain("20.0 GB free of 500.0 GB"); // the rest of the card still renders
  });
});

describe("machine processes", () => {
  const panel = (procs: ProcRow[], readOnly = false) => html(createElement(ProcessesPanel, { procs, readOnly, busy: false, onStop: noop, onStopAll: noop }));
  const mixed = [proc(), proc({ pid: 2, cls: "interactive", label: "claude (terminal)", killable: false }), proc({ pid: 3, cls: "manager", label: "manager m1", managerId: "m1", killable: false }), proc({ pid: 4, cls: "zombie", killable: false })];

  test("Stop renders only for leftovers; Your sessions has a lock and no button", () => {
    const out = panel(mixed);
    expect(count(out, ">Stop<")).toBe(1);
    expect(out).toContain("Stop all leftovers (1 · 40 MB)");
    expect(out).toContain("Protected: your terminal sessions");
    expect(out).toContain("never stopped here");
    expect(out).toContain('href="#/managers/m1"');
    expect(out).toContain('data-bot="manager"'); // the manager shows as a face and nickname, not its process label
    expect(out).toContain("Zombies");
  });

  test("read-only mode hides every Stop button; the sort headers stay", () => {
    const out = panel(mixed, true);
    expect(out).not.toContain(">Stop");
    expect(out).toContain('aria-sort="none"');
  });

  test("sorts largest first and groups manager processes by manager", () => {
    const a = proc({ pid: 10, cpu: 1, rssMb: 300 }), b = proc({ pid: 11, cpu: 9, rssMb: 10 });
    expect(sortProcs([a, b], "cpu").map((p) => p.pid)).toEqual([11, 10]);
    expect(sortProcs([a, b], "mem").map((p) => p.pid)).toEqual([10, 11]);
    expect(sortProcs([a, b], null).map((p) => p.pid)).toEqual([10, 11]);
    const rows = [proc({ pid: 1, managerId: null }), proc({ pid: 2, managerId: "m1" }), proc({ pid: 3, managerId: "m1" })];
    expect(byManager(rows).map(([id, ps]) => [id, ps.map((p) => p.pid)])).toEqual([["m1", [2, 3]], [null, [1]]]);
  });

  test("on Windows it says the list is not supported instead of looking empty", () => {
    const out = html(createElement(ProcessesPanel, { procs: [], supported: false, readOnly: false, busy: false, onStop: noop, onStopAll: noop }));
    expect(out).toContain("Not supported on Windows");
    expect(out).toContain(PROCS_UNSUPPORTED.replace("isn't", "isn&#x27;t"));
  });
});

describe("machine in Indonesian", () => {
  test("processes, stop texts and results speak Indonesian; a phone row keeps the full action", () => {
    setCurrentLang("id");
    try {
      const out = html(createElement(ProcessesPanel, { procs: [proc({ cls: "interactive", killable: false })], readOnly: false, busy: false, onStop: noop, onStopAll: noop, onStopProcess: noop }));
      expect(out).toContain("Dilindungi: session terminal Anda");
      expect(out).toContain("Hentikan process");
      expect(out).toContain("jalan 2 jam");
      expect(out).toContain("max-sm:block");
      expect(out).not.toContain("Protected");
      expect(stopText(proc())).toStartWith("Hentikan claude-manager mcp (pid 100, 40 MB, jalan 2 jam)?");
      expect(killSummary([{ pid: 1, outcome: "stopped", message: "" }]).text).toBe("1 process dihentikan.");
      expect(trashConfirm(4096)).toContain("tidak bisa dibatalkan");
    } finally { setCurrentLang("en"); }
  });
});

describe("machine disk use", () => {
  const panel = (view: UsageView, readOnly = false, busy = false) => html(createElement(UsagePanel, { view, readOnly, busy, now: NOW, onScan: noop, onClean: noop }));

  test("Clean up only where the catalogue allows it; By project table and cache hint show", () => {
    const out = panel(usage());
    expect(count(out, ">Clean up<")).toBe(1);
    expect(out).toContain("Scanned 1h ago");
    expect(out).toContain("By project (1)");
    const hinted = panel(usage({ rows: [{ id: "hint-caches", group: "temp", label: "Other caches", path_display: "", bytes: 0, files: 0, partial: false, cleanup: null, note: "bun pm cache rm", reclaimBytes: null, reclaimCount: null }] }));
    expect(hinted).toContain("bun pm cache rm");
    expect(hinted).not.toContain("0 B");
    expect(out).toContain(">Rescan<");
  });

  test("scanning shows a spinner and disables Rescan; read-only hides every control", () => {
    const out = panel(usage({ status: "scanning", rows: [], projects: [] }));
    expect(out).toContain("Scanning…");
    expect(out).toMatch(/<button[^>]*disabled[^>]*>Rescan/);
    const ro = panel(usage(), true);
    expect(ro).not.toContain(">Clean up<");
    expect(ro).not.toContain(">Rescan<");
  });

  test("Clean up and Rescan are disabled while a write is busy", () => {
    const busy = panel(usage(), false, true);
    expect(busy).toMatch(/<button[^>]*disabled[^>]*>Clean up/);
    expect(busy).toMatch(/<button[^>]*disabled[^>]*>Rescan/);
    expect(panel(usage())).not.toMatch(/<button[^>]*disabled=""[^>]*>Clean up/);
  });
});

describe("machine cleanup dialog", () => {
  test("select defaults to R and lists the five choices; shows count, size, kept sessions and samples", () => {
    const out = dlg();
    expect(out).toContain('<option value="r" selected');
    expect(out).toContain("Claude Code&#x27;s cleanupPeriodDays");
    for (const v of ["7", "14", "30", "90"]) expect(out).toContain(`value="${v}"`);
    expect(out).toContain(">4<");
    expect(out).toContain("4.0 KB");
    expect(out).toContain("2 active or recent sessions are kept");
    expect(out).toContain("~/.claude/projects/a/x.jsonl");
    expect(out).toContain(">Move to trash<");
    expect(out).toContain("Moved to trash. Space is freed when the trash empties in 7 days, or now with Empty trash.");
    expect(out).not.toContain("Restorable for 7 days");
  });

  test("a blocked plan shows only the reason: no count, no samples, no Move to trash", () => {
    const reason = "Can't tell Claude Code's retention period: ~/.claude/settings.json doesn't parse. Fix it first.";
    const out = dlg({ preview: plan({ blocked: reason }) });
    expect(out).toContain("doesn&#x27;t parse");
    expect(out).not.toContain("Move to trash");
    expect(out).not.toContain(" items ·");
    expect(out).not.toContain("x.jsonl");
    expect(out).not.toContain("kept");
  });

  test("a count of 0 says there is nothing to clean up and offers no Move to trash", () => {
    const out = dlg({ preview: plan({ count: 0, bytes: 0, sample: [] }) });
    expect(out).toContain("Nothing to clean up with this setting.");
    expect(out).not.toContain("Move to trash");
    expect(out).not.toContain("Space is freed");
  });

  test("a preview cut short by the time budget says so", () => {
    expect(dlg()).not.toContain("Partial preview");
    const out = dlg({ preview: plan({ partialReason: "ran out of its 60 s budget after 16 of 40 entries; preview again for the rest" }) });
    expect(out).toContain("Partial preview: ran out of its 60 s budget after 16 of 40 entries; preview again for the rest.");
    expect(out).toContain(">Move to trash<");
  });

  test("below R names the keep date; at R it does not", () => {
    expect(keepNote(plan({ olderThanDays: 7 }), NOW)).toContain("Claude Code would keep these until");
    expect(keepNote(plan(), NOW)).toBeNull();
    expect(keepNote(plan({ retentionDays: null, olderThanDays: 7 }), NOW)).toBeNull();
  });
});

describe("machine trash", () => {
  const view = (): TrashView => ({ retentionDays: 7, totalBytes: 4096, batches: [{ id: "b1", item: "transcripts", createdAt: "2026-11-28T12:00:00Z", expiresAt: "2026-12-05T12:00:00Z", count: 3, bytes: 4096, restorable: true }] });
  const panel = (v: TrashView, readOnly = false) => html(createElement(TrashPanel, { view: v, readOnly, busy: false, now: NOW, onRestore: noop, onEmpty: noop }));

  test("batch row shows size, age, days left, Restore and Empty; the confirm says it can't be undone", () => {
    const out = panel(view());
    expect(out).toContain("deleted in 6 days");
    expect(out).toContain(">Restore<");
    expect(out).toContain(">Empty<");
    expect(out).toContain(">Empty trash<");
    expect(trashConfirm(4096)).toContain("can't be undone");
  });

  test("rows show the item label, not the raw id", () => {
    const out = panel({ ...view(), batches: [{ ...view().batches[0]!, item: "cm-leftovers" }] });
    expect(out).toContain("Crashed writes and corrupt state · 3 items");
    expect(out).not.toContain(">cm-leftovers");
  });

  test("a batch without a manifest says why it needs attention, has no counts, and still offers Restore (by walking it)", () => {
    const why = "Needs attention: no readable manifest. Restore puts back what is under files/; it is never purged automatically.";
    const out = panel({ ...view(), batches: [{ ...view().batches[0]!, restorable: false, count: 0, bytes: 0, attention: why }] });
    expect(out).toContain("needs you");
    expect(out).toContain(why);
    expect(out).not.toContain("deleted in");
    expect(out).toContain(">Restore<");
    expect(out).not.toContain(" items ·");
    expect(out).toContain(">Empty<");
  });

  test("empty and read-only states", () => {
    expect(panel({ ...view(), batches: [] })).toContain("Trash is empty.");
    expect(panel(view(), true)).not.toContain("<button");
  });
});
