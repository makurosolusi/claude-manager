import { afterEach, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import type { StorageSummary } from "../src/attachments/storage.types.ts";
import { setCurrentLang } from "../src/lang/lang.ts";
import type { AppRow, AppsView, LoadPoint, ProcRow, SystemView, TrashView, UsageRow, UsageView } from "../src/server/machine.types.ts";
import { adviceOf, diskParts, diskShares, gauges, historyLine, memoryShares, TIDY_ITEMS, verdict, type MachineFacts } from "../src/web/lib/machine.judge.ts";
import { trashScope } from "../src/web/lib/machine.ts";
import { STALE_AFTER_MS, staleLine } from "../src/web/lib/machine.text.ts";
import { MACHINE_SAY } from "../src/web/lib/machine.words.ts";

// test-only fixtures
const MB = 1024 ** 2;
const GB = 1024 ** 3;
const NOW = Date.parse("2026-12-26T12:00:00Z");
const NONE: ReadonlySet<string> = new Set();

const sys = (o: { avail?: number | null; pressure?: SystemView["mem"]["pressure"]; load?: number; used?: number; platform?: SystemView["platform"] } = {}): SystemView => ({
  platform: o.platform ?? "darwin", cpus: 4, load: [0, o.load ?? 1, 0], sampledAt: "x", errors: [],
  mem: { totalBytes: 100 * GB, availableBytes: o.avail === undefined ? 50 * GB : o.avail === null ? null : o.avail * GB, pressure: o.pressure ?? "normal", swapUsedBytes: 0, swapTotalBytes: 0 },
  disks: [{ mount: "~", totalBytes: 100 * GB, freeBytes: (100 - (o.used ?? 50)) * GB, roots: ["home", "claude", "claude-manager"] }],
});
const proc = (o: Partial<ProcRow> = {}): ProcRow => ({ pid: 1, ppid: 1, cls: "mcp-orphan", label: "x", rssMb: 100, cpu: 1, ageSec: 1, startedAt: "x", managerId: null, tty: false, killable: true, why: "", ...o });
const app = (o: Partial<AppRow> = {}): AppRow => ({ asn: "a", pid: 2, startedAt: "x", bundleId: "com.google.Chrome", name: "Chrome", memBytes: 2 * GB, freedBytes: GB, cpu: 5, procs: 3, idleMin: 180, protected: null, suggest: { score: 1, extraWorkers: 2, why: "w" }, ...o });
const apps = (rows: AppRow[] = [], o: Partial<AppsView> = {}): AppsView => ({ supported: true, apps: rows, availableBytes: 8 * GB, cap: 4, ratio: 1, activitySince: null, metric: "footprint", scannedAt: "x", ...o });
const row = (id: string, o: Partial<UsageRow> = {}): UsageRow => ({ id, group: "claude", label: `L-${id}`, path_display: "~/x", bytes: 2 * MB, files: 1, partial: false, cleanup: null, note: null, reclaimBytes: null, reclaimCount: null, ...o });
const junk = (bytes: number): UsageRow => row("debug-logs", { cleanup: "debug-logs", bytes: bytes + MB, reclaimBytes: bytes });
const usage = (rows: UsageRow[] = []): UsageView => ({ status: "idle", scannedAt: "2026-12-26T11:00:00Z", tookMs: 1, rows, projects: [], totalBytes: 0, error: null, partialReason: null });
const trash = (bytes: number): TrashView => ({ batches: [], totalBytes: bytes, retentionDays: 7 });
const pictures = (deleted: number, held = 0): StorageSummary => ({
  live: { files: 1, bytes: MB }, trash: { files: 2, bytes: deleted + held, batches: 1 }, heldByTrashedChats: { files: 1, bytes: held }, orphans: { files: 0, bytes: 0 },
  unreferenced: { files: 0, bytes: 0 }, thumbs: { files: 0, bytes: 0 }, disk: { files: 3, bytes: deleted + held + MB }, trashKeepDays: 30, orphanKeepDays: 7,
});
const facts = (o: Partial<MachineFacts> = {}): MachineFacts => ({ sys: sys(), procs: [], apps: apps(), usage: usage(), trash: trash(0), pictures: null, ...o });
const levels = (f: MachineFacts) => gauges(f).map((g) => g.level);
const judge = (f: MachineFacts) => verdict(f, adviceOf(f, NONE));
const ids = (f: MachineFacts, dismissed = NONE) => adviceOf(f, dismissed).map((a) => a.id);

afterEach(() => setCurrentLang("en"));

describe("gauges", () => {
  test("memory: both sides of 15 % and 7 %, and the pressure levels", () => {
    const mem = (o: Parameters<typeof sys>[0]) => levels(facts({ sys: sys(o) }))[0];
    expect([mem({ avail: 15 }), mem({ avail: 14.9 }), mem({ avail: 7 }), mem({ avail: 6.9 })]).toEqual(["good", "warn", "warn", "bad"]);
    expect([mem({ pressure: "warning" }), mem({ pressure: "critical" }), mem({ pressure: "unknown" })]).toEqual(["warn", "bad", "good"]);
  });
  test("processor: both sides of 1.0 and 2.0 per core; disk: of 85 % and 95 %", () => {
    const cpu = (load: number) => levels(facts({ sys: sys({ load }) }))[1];
    expect([cpu(3.9), cpu(4), cpu(7.9), cpu(8)]).toEqual(["good", "warn", "warn", "bad"]);
    const disk = (used: number) => levels(facts({ sys: sys({ used }) }))[2];
    expect([disk(84.9), disk(85), disk(94.9), disk(95)]).toEqual(["good", "warn", "warn", "bad"]);
  });
  test("figures and meters", () => {
    expect(gauges(facts()).map((g) => [g.word, g.figure, g.pct])).toEqual([["Plenty", "50.0 GB free of 100.0 GB", 50], ["Quiet", "25% busy", 25], ["Plenty", "50.0 GB free of 100.0 GB", 50]]);
  });
  test("a read real use decides the processor's level, however long the queue", () => {
    const at = (cpuPct: number, load: number) => {
      const g = gauges(facts({ sys: { ...sys({ load }), cpuPct } }))[1]!;
      return [g.word, g.level, g.pct];
    };
    // 4 cores: load 6.5 is the long queue that once turned 53 % orange.
    expect(at(53, 6.5)).toEqual(["Quiet", "good", 53]);
    expect([at(79, 12), at(80, 1), at(94, 12)].map((g) => g[1])).toEqual(["good", "warn", "warn"]);
    expect([at(95, 1), at(95, 7.9), at(95, 8)].map((g) => g[1])).toEqual(["warn", "warn", "bad"]);
  });
  test("Windows is judged by its real use, never bad without a queue; unread it stays out of the verdict", () => {
    const win = (cpuPct: number | null) => facts({ sys: { ...sys({ platform: "other", load: 0 }), cpuPct } });
    expect(gauges(win(96))[1]).toMatchObject({ figure: "96% busy", pct: 96, level: "warn" });
    expect(judge(win(96))).toMatchObject({ level: "warn", title: "The processor is very busy" });
    expect(gauges(win(null))[1]).toMatchObject({ level: "unknown", pct: null });
    expect(judge(win(null))).toMatchObject({ level: "good", title: "Plenty of room" });
  });
  test("an unread real use leaves the level to the queue", () => {
    for (const cpuPct of [null, undefined]) {
      expect([4, 8].map((load) => levels(facts({ sys: { ...sys({ load }), cpuPct } }))[1])).toEqual(["warn", "bad"]);
    }
  });
  test("a missing reading is unknown, never a number", () => {
    expect(gauges(facts({ sys: null })).map((g) => [g.level, g.pct])).toEqual([["unknown", null], ["unknown", null], ["unknown", null]]);
    expect(gauges(facts({ sys: sys({ avail: null }) }))[0]).toMatchObject({ level: "unknown", pct: null, figure: "Could not read it" });
    expect(levels(facts({ sys: { ...sys(), disks: [] } }))[2]).toBe("unknown");
    expect(levels(facts({ sys: sys({ platform: "other" }) }))[1]).toBe("unknown");
  });
});

describe("verdict", () => {
  test("good, with and without advice", () => {
    expect(judge(facts())).toEqual({ level: "good", title: "Plenty of room", line: "Room for 4 helpers at once. Nothing needs you." });
    expect(judge(facts({ procs: [proc()] })).line).toBe("Room for 4 helpers at once. 1 thing is worth doing.");
    expect(judge(facts({ apps: apps([], { cap: 1 }) })).line).toBe("Room for one helper at a time. Nothing needs you.");
  });
  test("the helper sentence is left out when apps can't be read", () => {
    for (const a of [null, apps([], { supported: false }), apps([], { privacy: true, cap: 1 }), apps([], { error: "no" })])
      expect(judge(facts({ apps: a })).line).toBe("Nothing needs you.");
  });
  test("memory tight and full name the top memory advice, else say helpers wait", () => {
    expect(judge(facts({ sys: sys({ avail: 10 }) }))).toEqual({ level: "warn", title: "Memory is getting tight", line: "New helpers wait until there is room." });
    expect(judge(facts({ sys: sys({ avail: 5 }), procs: [proc()] }))).toEqual({ level: "bad", title: "Memory is almost full", line: "1 leftover of ended work: frees 100.0 MB.", go: "advice" });
  });
  test("busy says who", () => {
    const f = facts({ sys: sys({ load: 5 }), procs: [proc({ cls: "manager", killable: false, cpu: 3 })], apps: apps([app({ cpu: 9, suggest: null })]) });
    expect(judge(f)).toEqual({ level: "warn", title: "The processor is very busy", line: "Chrome uses most of it." });
    expect(judge(facts({ sys: sys({ load: 9 }) }))).toMatchObject({ level: "bad", line: "New helpers wait until it calms down." });
  });
  test("disk without a remedy says what is left and how little is ours, and opens the Disk section", () => {
    const f = facts({ sys: sys({ used: 90 }), usage: usage([row("plugins", { bytes: 27 * MB })]) });
    expect(judge(f)).toEqual({ level: "warn", title: "The disk is filling up", line: "10.0 GB left. Claude and claude-manager use only 27.0 MB of it; the rest is other files on this computer.", go: "disk" });
    expect(judge(facts({ sys: sys({ used: 96 }), usage: usage([row("plugins", { bytes: 90 * GB })]) })).line).toBe("4.0 GB left. Claude and claude-manager use 90.0 GB of it.");
    expect(judge(facts({ sys: sys({ used: 96 }), usage: null }))).toEqual({ level: "bad", title: "The disk is almost full", line: "4.0 GB left.", go: "disk" });
  });
  test("disk with a remedy names it, and it leads a memory one however big", () => {
    const f = facts({ sys: sys({ used: 96 }), apps: apps([app()]), usage: usage([junk(2 * MB)]) });
    expect(judge(f)).toEqual({ level: "bad", title: "The disk is almost full", line: "Tidy up: 2.0 MB to the Trash.", go: "advice" });
    expect(ids(f)).toEqual(["tidy", "app:com.google.Chrome"]);
    // Memory also warns: the fuller disk's remedy still comes first.
    expect(ids({ ...f, sys: sys({ used: 96, avail: 10 }) })).toEqual(["tidy", "app:com.google.Chrome"]);
  });
  test("a busy processor has a button only with a leftover to stop; good never has one", () => {
    expect(judge(facts({ sys: sys({ load: 5 }), procs: [proc()] })).go).toBe("advice");
    expect(judge(facts({ sys: sys({ load: 5 }) })).go).toBeUndefined();
    expect(judge(facts({ procs: [proc()] })).go).toBeUndefined();
  });
  test("unknown readings, the worst gauge first, and Windows without a processor reading", () => {
    expect(judge(facts({ sys: null }))).toMatchObject({ level: "unknown", title: "Could not read the memory" });
    expect(judge(facts({ sys: sys({ avail: null, used: 90 }) })).level).toBe("warn");
    expect(judge(facts({ sys: sys({ platform: "other" }), apps: apps([], { supported: false }) })).level).toBe("good");
    expect(judge(facts({ sys: sys({ avail: 10, used: 96 }) })).title).toBe("The disk is almost full");
  });
});

describe("advice", () => {
  test("leftovers: only killable ones, a scheduled job's warning kept, sizes added", () => {
    const a = adviceOf(facts({ procs: [proc(), proc({ pid: 2, cls: "claude-detached" }), proc({ pid: 3, cls: "interactive", killable: false })] }), NONE)[0]!;
    expect(a).toMatchObject({ id: "leftovers", name: "2 leftovers of ended work", gainBytes: 200 * MB, gainText: "frees 200.0 MB", action: "Stop", tone: "info" });
    expect(a.procs).toHaveLength(2);
    expect(a.why).toContain("scheduled job");
    expect(adviceOf(facts({ procs: [proc()] }), NONE)[0]!.why).not.toContain("scheduled job");
  });
  test("a dashboard with no parent is never offered to stop: it may be open in another window or home", () => {
    const dash = proc({ pid: 9, cls: "dashboard-leftover" });
    expect(ids(facts({ procs: [dash] }))).toEqual([]);
    expect(adviceOf(facts({ procs: [dash, proc()] }), NONE)[0]).toMatchObject({ name: "1 leftover of ended work", gainBytes: 100 * MB, why: "The work it belonged to has ended, but it still holds memory." });
    expect(memoryShares(facts({ procs: [dash], apps: apps([]) }))!.reclaimBytes).toBe(0);
  });
  test("apps: only suggested ones, with today's closing facts; unsupported and privacy give none", () => {
    const a = adviceOf(facts({ apps: apps([app(), app({ bundleId: "b", suggest: null })]) }), NONE);
    expect(a).toHaveLength(1);
    expect(a[0]).toMatchObject({ id: "app:com.google.Chrome", name: "Chrome, unused for 3h", gainText: "frees 1.0 GB · 2 more helpers fit", action: "Close" });
    expect(a[0]!.why).toBe("Closing it frees about 1.0 GB, room for 2 more helpers (4 → 6).");
    expect(ids(facts({ apps: apps([app()], { supported: false }) }))).toEqual([]);
    expect(ids(facts({ procs: [], apps: apps([], { privacy: true }) }))).toEqual([]);
  });
  test("tidy: 20 MB, or 1 MB when the disk warns", () => {
    const at = (bytes: number, used = 50) => ids(facts({ sys: sys({ used }), usage: usage([junk(bytes)]) }));
    expect([at(20 * MB - 1), at(20 * MB), at(MB - 1, 90), at(MB, 90)]).toEqual([[], ["tidy"], [], ["tidy"]]);
  });
  test("tidy says the files go to the Trash and when the space is free", () => {
    const tidy = () => adviceOf(facts({ usage: usage([junk(30 * MB)]) }), NONE)[0]!;
    expect(tidy().gainText).toBe("30.0 MB to the Trash");
    expect(tidy().why).toEndWith("You can undo it. The space is free in 7 days, or as soon as you empty the Trash.");
    setCurrentLang("id");
    expect(tidy().gainText).toBe("30,0 MB ke Trash");
    expect(tidy().why).toContain("Bisa Anda batalkan. Ruang disk kembali 7 hari lagi");
  });
  test("tidy never takes chat history, file history or plans", () => {
    for (const never of ["transcripts", "file-history", "plans"] as const) expect(TIDY_ITEMS).not.toContain(never);
    const rows = (["transcripts", "file-history", "plans"] as const).map((id) => row(id, { cleanup: id, bytes: GB, reclaimBytes: GB }));
    expect(ids(facts({ sys: sys({ used: 99 }), usage: usage(rows) }))).toEqual([]);
    expect(adviceOf(facts({ usage: usage([...rows, junk(30 * MB)]) }), NONE)[0]).toMatchObject({ id: "tidy", gainBytes: 30 * MB, items: ["debug-logs"] });
  });
  test("deleted pictures: 50 MB, or any when the disk warns; held images don't count", () => {
    const at = (bytes: number, used = 50) => ids(facts({ sys: sys({ used }), pictures: pictures(bytes, 90 * MB) }));
    expect([at(50 * MB - 1), at(50 * MB), at(0, 90), at(MB, 90)]).toEqual([[], ["deleted-pictures"], [], ["deleted-pictures"]]);
  });
  test("empty Trash: only when the disk warns and it holds 50 MB", () => {
    const at = (bytes: number, used: number) => ids(facts({ sys: sys({ used }), trash: trash(bytes) }));
    expect([at(GB, 50), at(50 * MB - 1, 90), at(50 * MB, 90)]).toEqual([[], [], ["empty-trash"]]);
  });
  test("empty Trash never counts browser profiles; the owner's confirm says they are inside", () => {
    const batch = (item: "plans" | "browser-profiles", bytes: number, count = 1) =>
      ({ id: item, item, createdAt: "x", expiresAt: "x", count, bytes, restorable: true });
    const view: TrashView = { batches: [batch("plans", 60 * MB), batch("browser-profiles", GB, 2)], totalBytes: GB + 60 * MB, retentionDays: 7 };
    const full = sys({ used: 90 });
    expect(adviceOf(facts({ sys: full, trash: view }), NONE)).toMatchObject([{ id: "empty-trash", gainBytes: 60 * MB }]);
    expect(ids(facts({ sys: full, trash: { ...view, batches: [batch("browser-profiles", GB, 2)], totalBytes: GB } }))).toEqual([]);
    expect(trashScope(view, "all", true)).toEqual({ bytes: 60 * MB, profiles: null, kept: true });
    expect(trashScope(view, "all")).toEqual({ bytes: GB + 60 * MB, profiles: 2, kept: false });
    expect(trashScope(view, "plans")).toEqual({ bytes: 60 * MB, profiles: null, kept: false });
    expect(trashScope(view, "browser-profiles").profiles).toBe(2);
    expect(MACHINE_SAY().trashConfirm("1 GB", 2)).toBe("Permanently delete 1 GB from the trash? Includes 2 browser profiles with their saved logins. This cannot be undone.");
    expect(MACHINE_SAY().trashConfirm("1 GB", 1)).toContain("Includes 1 browser profile with its saved logins.");
    expect(MACHINE_SAY().trashConfirm("1 GB", 0)).toContain("Includes browser profiles with their saved logins.");
    expect(MACHINE_SAY().trashConfirm("1 GB")).toBe("Permanently delete 1 GB from the trash? This can't be undone.");
  });
  test("old readings behind a failing refresh give no verdict; a short hiccup stays silent", () => {
    const failing = (age: number) => [{ error: new Error("down"), okAt: NOW - age }, { okAt: NOW }];
    expect([staleLine(failing(STALE_AFTER_MS), NOW), staleLine([{ okAt: 0 }], NOW)]).toEqual([null, null]);
    const stale = staleLine(failing(5 * 60_000), NOW);
    expect(judge(facts({ stale }))).toEqual({ level: "unknown", title: "Last checked 5 min ago; could not refresh", line: "" });
  });
  test("a warning gauge's remedy leads, then the biggest gain; dismissed ones are left out; five at most", () => {
    const many = Array.from({ length: 6 }, (_, i) => app({ bundleId: `b${i}`, freedBytes: (i + 1) * GB }));
    const f = facts({ sys: sys({ used: 90 }), apps: apps(many), usage: usage([junk(2 * MB)]) });
    expect(ids(f)).toEqual(["tidy", "app:b5", "app:b4", "app:b3", "app:b2"]);
    expect(ids(f, new Set(["tidy", "app:b5"]))).toEqual(["app:b4", "app:b3", "app:b2", "app:b1", "app:b0"]);
    expect(adviceOf(f, NONE)[0]!.tone).toBe("warning");
  });
});

describe("memory shares", () => {
  const total = (r: { shares: { bytes: number }[] }) => r.shares.reduce((s, x) => s + x.bytes, 0);
  test("parts add up to the total and the rest is the system", () => {
    const r = memoryShares(facts({
      procs: [proc({ cls: "manager", killable: false, rssMb: 1024 }), proc({ cls: "self", killable: false, rssMb: 1024 }), proc({ cls: "interactive", killable: false, rssMb: 1024 }), proc({ rssMb: 512 })],
      apps: apps([app(), app({ bundleId: "p", protected: "part of macOS", suggest: null, memBytes: 9 * GB })]),
    }))!;
    expect(r.shares.map((s) => [s.id, s.bytes / GB])).toEqual([["managers", 1], ["self", 1.5], ["sessions", 1], ["apps", 2], ["system", 44.5], ["free", 50]]);
    expect(total(r)).toBe(100 * GB);
    expect(r.reclaimBytes).toBe(1.5 * GB);
  });
  test("shares never exceed what is used", () => {
    const r = memoryShares(facts({ sys: sys({ avail: 99 }), apps: apps([app({ memBytes: 30 * GB, freedBytes: 30 * GB })]) }))!;
    expect(r.shares.map((s) => [s.id, s.bytes / GB])).toEqual([["apps", 1], ["free", 99]]);
    expect(r.reclaimBytes).toBe(GB);
  });
  test("unread memory is null; unread lists are not invented", () => {
    expect(memoryShares(facts({ sys: null }))).toBeNull();
    expect(memoryShares(facts({ sys: sys({ avail: null }) }))).toBeNull();
    const r = memoryShares(facts({ sys: sys({ platform: "linux" }), procs: null, apps: null }))!;
    expect(r.shares.map((s) => s.label)).toEqual(["System and other programs", "Free"]);
    expect(total(r)).toBe(100 * GB);
  });
});

describe("disk", () => {
  test("parts: plain names, unknown ids keep the server's label, small ones fold, empty ones are gone", () => {
    const u = usage([row("plugins", { bytes: 9 * MB }), row("new-thing", { bytes: 3 * MB }), row("history", { bytes: MB - 1 }), row("plans", { bytes: 0 }),
      row("transcripts", { bytes: 5 * MB, cleanup: "transcripts", reclaimBytes: MB }), row("file-history", { cleanup: "file-history", reclaimBytes: MB - 1 })]);
    const d = diskParts(u, pictures(3 * MB));
    expect(d.big.map((p) => p.name)).toEqual(["Plugins", "Chat history", "Pictures in chats", "L-new-thing", "File history"]);
    expect(d.small.map((p) => p.id)).toEqual(["history"]);
    expect(d.smallBytes).toBe(MB - 1);
    expect(d.big.map((p) => p.cleanup)).toEqual([null, "transcripts", null, null, null]);
  });
  test("every id the scan writes has a name in both languages", () => {
    const src = readFileSync(new URL("../src/machine/usage.job.ts", import.meta.url), "utf8");
    const found = [...src.matchAll(/(?:area|shown)\("([a-z-]+)"|id: "([a-z-]+)", group/g)].map((m) => (m[1] ?? m[2])!).filter((id) => id !== "hint-caches");
    expect(found.length).toBeGreaterThan(20);
    for (const lang of ["en", "id"] as const) {
      setCurrentLang(lang);
      for (const p of diskParts(usage(found.map((id) => row(id))), null).big) expect([p.id, p.about !== "", p.name.startsWith("L-")]).toEqual([p.id, true, false]);
    }
  });
  test("shares per volume add up and never exceed what is used", () => {
    const two: SystemView = { ...sys(), disks: [{ mount: "~", totalBytes: 100 * GB, freeBytes: 50 * GB, roots: ["claude"] }, { mount: "/tmp", totalBytes: GB, freeBytes: GB - MB, roots: ["temp"] }] };
    const v = diskShares(two, usage([row("plugins", { bytes: GB }), row("claude-temp", { group: "temp", bytes: 5 * MB })]), pictures(3 * MB))!;
    expect(v.map((d) => d.shares.map((s) => s.bytes))).toEqual([[GB, 49 * GB, 50 * GB], [MB, 0, GB - MB]]);
    expect(diskShares(null, usage(), null)).toBeNull();
    expect(diskShares(sys(), null, null)).toBeNull();
    expect(diskShares(sys(), { ...usage(), scannedAt: null }, null)).toBeNull();
  });
  test("chat pictures count as ours, so the parts add up to that share", () => {
    const u = usage([row("plugins", { bytes: 9 * MB }), row("cm-db", { group: "claude-manager", bytes: MB / 2 })]);
    const shown = pictures(3 * MB);
    const d = diskParts(u, shown);
    const ours = diskShares(sys(), u, shown)![0]!.shares[0]!.bytes;
    expect(ours).toBe(13.5 * MB);
    expect(d.big.reduce((s, p) => s + p.bytes, 0) + d.smallBytes).toBe(ours);
  });
});

describe("history line", () => {
  const MIN = 60_000;
  const at = (minAgo: number, mem: number | null, free: number | null = 10 * GB): LoadPoint => ({ at: NOW - minAgo * MIN, memUsedPct: mem, loadPct: null, diskFreeBytes: free });
  test("under an hour of samples there is no line", () => {
    expect(historyLine([at(59, 1), at(0, 2)], NOW)).toEqual({ memory: null, cpu: null, disk: null, diskChangeBytes: null });
    expect(historyLine([at(60, 1), at(0, 2)], NOW).memory).not.toBeNull();
    expect(historyLine([], NOW).memory).toBeNull();
  });
  test("fullest moment, disk change, gaps stay gaps and old samples are dropped", () => {
    const h = historyLine([at(25 * 60, 99, GB), at(70, 40, 12 * GB), at(65, 91, 8 * GB), at(10, 50, 9 * GB), at(5, null, 9 * GB)], NOW);
    expect(h.memory!.fullest).toEqual({ at: NOW - 65 * MIN, value: 91 });
    expect(h.memory!.points.map((p) => p.value)).toEqual([40, 91, null, 50, null]);
    expect(h.disk!.fullest.value).toBe(8 * GB);
    expect(h.diskChangeBytes).toBe(-3 * GB);
    expect(h.cpu).toBeNull();
  });
});

test("Indonesian", () => {
  setCurrentLang("id");
  const f = facts({ sys: sys({ avail: 10 }), procs: [proc()], apps: apps([app()]) });
  expect(judge(f).title).toBe("RAM mulai menipis");
  expect(adviceOf(f, NONE).map((a) => a.name)).toEqual(["Chrome, tidak dipakai selama 3 jam", "1 sisa pekerjaan yang sudah selesai"]);
  expect(judge(facts()).line).toBe("Cukup untuk 4 helper sekaligus. Anda tidak perlu melakukan apa pun.");
  expect(memoryShares(facts())!.shares.map((s) => s.label)).toEqual(["macOS dan program lain", "Kosong"]);
  expect(diskParts(usage([row("plugins")]), null).big[0]!.name).toBe("Plugin");
});
