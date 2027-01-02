// The judgement of the Machine page: raw readings in, a verdict, gauges, suggestions, memory shares and disk parts out (docs/plans/smart-machine-page.md).
import type { StorageSummary } from "../../attachments/storage.types.ts";
import type { AppRow, AppsView, CleanupId, LoadPoint, ProcRow, SystemView, TrashView, UsageRow, UsageView } from "../../server/machine.types.ts";
import type { ToneKey } from "./color.tokens.ts";
import { fmtDuration } from "./format.ts";
import { suggestLine } from "./machine.apps.ts";
import { SMART_SAY } from "./machine.smart.words.ts";
import { fmtBytes, pctOf, trashScope } from "./machine.ts";
import { groupProcs } from "./machine.text.ts";
import { MACHINE_SAY } from "./machine.words.ts";
import { deletedTotals } from "./storage.totals.ts";

export type Level = "good" | "warn" | "bad" | "unknown";
export interface Gauge { id: "memory" | "cpu" | "disk"; level: Level; word: string; figure: string; pct: number | null }
/** `go` is what the button beside the headline opens; none when there is nothing to open. */
export interface Verdict { level: Level; title: string; line: string; go?: "advice" | "disk" }
export type AdviceId = "leftovers" | `app:${string}` | "tidy" | "deleted-pictures" | "empty-trash";
export interface Advice { id: AdviceId; tone: ToneKey; name: string; why: string; gainBytes: number; gainText: string; action: string;
  app?: AppRow; procs?: ProcRow[]; items?: CleanupId[] }
export interface Share { id: "managers" | "self" | "sessions" | "apps" | "system" | "free"; label: string; bytes: number; pct: number }
export interface DiskPart { id: string; name: string; about: string; bytes: number; rows: UsageRow[]; reclaimBytes: number; cleanup: CleanupId | null }
export interface MachineFacts { sys: SystemView | null; procs: ProcRow[] | null; apps: AppsView | null; usage: UsageView | null; trash: TrashView | null; pictures: StorageSummary | null;
  /** Set when refreshes fail and the readings are too old to judge (machine.ts `staleLine`). */
  stale?: string | null }
export interface DiskShare { id: "ours" | "rest" | "free"; label: string; bytes: number; pct: number }
export interface DiskVolume { mount: string; totalBytes: number; shares: DiskShare[] }
export interface LinePoint { at: number; value: number | null }
/** `fullest` is the worst moment: highest used or load share, for the disk the least free bytes. */
export interface Line { points: LinePoint[]; fullest: { at: number; value: number } }
export interface HistoryLine { memory: Line | null; cpu: Line | null; disk: Line | null; diskChangeBytes: number | null }

/** Cleanup ids one press may tidy: only what machines wrote. */
export const TIDY_ITEMS: readonly CleanupId[] = ["shell-snapshots", "debug-logs", "legacy-dirs", "paste-cache", "session-env", "plugin-orphans", "vault-forgotten", "cm-leftovers"];

const MB = 1024 ** 2;
const PCT = 100;
/** Available memory below these shares warns, then is bad. */
const MEM_WARN_AVAIL_PCT = 15;
const MEM_BAD_AVAIL_PCT = 7;
/** 5-minute load per core. */
const LOAD_WARN = 1;
const LOAD_BAD = 2;
const DISK_WARN_USED_PCT = 85;
const DISK_BAD_USED_PCT = 95;
const TIDY_MIN_BYTES = 20 * MB;
const TIDY_MIN_WARN_BYTES = MB;
const PICTURES_MIN_BYTES = 50 * MB;
const TRASH_MIN_BYTES = 50 * MB;
/** Smallest amount worth a clean-up button, and the size under which a disk part is folded away. */
const PART_MIN_BYTES = MB;
const MAX_ADVICE = 5;
const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;
/** The server's history bucket; neighbours further apart than one and a half of it have a gap between them. */
const BUCKET_MS = 5 * 60_000;
const CPU_BUSY_PCT = 80;
/** This full, and with a long queue too, is very busy. */
const CPU_BAD_PCT = 95;

const SEVERITY: Record<Level, number> = { bad: 3, warn: 2, unknown: 1, good: 0 };
const warns = (l: Level) => l === "warn" || l === "bad";
const clamp = (n: number, max: number) => Math.min(Math.max(0, n), Math.max(0, max));
const sum = <T>(rows: readonly T[], of: (row: T) => number) => rows.reduce((s, r) => s + of(r), 0);

const gauge = (id: Gauge["id"], level: Level, figure: string, pct: number | null): Gauge => ({ id, level, word: SMART_SAY().gauge[id][level], figure, pct });
const unread = (id: Gauge["id"]): Gauge => gauge(id, "unknown", SMART_SAY().noFigure, null);

function memoryGauge(sys: SystemView | null): Gauge {
  if (!sys) return unread("memory");
  const { totalBytes, availableBytes, pressure } = sys.mem;
  const free = availableBytes === null || totalBytes <= 0 ? null : (availableBytes / totalBytes) * PCT;
  const level: Level = pressure === "critical" || (free !== null && free < MEM_BAD_AVAIL_PCT) ? "bad"
    : pressure === "warning" || (free !== null && free < MEM_WARN_AVAIL_PCT) ? "warn"
    : free === null ? "unknown" : "good";
  if (free === null) return gauge("memory", level, SMART_SAY().noFigure, null);
  return gauge("memory", level, SMART_SAY().freeOf(fmtBytes(availableBytes!), fmtBytes(totalBytes)), pctOf(totalBytes - availableBytes!, totalBytes));
}

/** Windows ("other") reports a load of zero, which would read as quiet: it is not a reading, its real use is. */
function cpuGauge(sys: SystemView | null): Gauge {
  if (!sys) return unread("cpu");
  const used = sys.cpuPct;
  const perCore = sys.platform === "other" || sys.cpus <= 0 ? null : sys.load[1] / sys.cpus;
  // The real use decides, so the colour never denies the figure; the queue judges only an unread use, or whether a full processor is also behind.
  let level: Level;
  let busy: number;
  if (used != null) {
    level = used >= CPU_BAD_PCT && perCore !== null && perCore >= LOAD_BAD ? "bad" : used >= CPU_BUSY_PCT ? "warn" : "good";
    busy = used;
  } else if (perCore !== null) {
    level = perCore >= LOAD_BAD ? "bad" : perCore >= LOAD_WARN ? "warn" : "good";
    busy = Math.round(perCore * PCT);
  } else return unread("cpu");
  return gauge("cpu", level, SMART_SAY().busyPct(busy), Math.min(PCT, busy));
}

const usedShare = (d: SystemView["disks"][number]) => ((d.totalBytes - d.freeBytes) / d.totalBytes) * PCT;
/** The volume closest to full; null when none was read. */
export const fullestDisk = (sys: SystemView | null) => [...(sys?.disks ?? [])].filter((d) => d.totalBytes > 0).sort((a, b) => usedShare(b) - usedShare(a))[0] ?? null;

function diskGauge(sys: SystemView | null): Gauge {
  const d = fullestDisk(sys);
  if (!d) return unread("disk");
  const used = usedShare(d);
  const level: Level = used >= DISK_BAD_USED_PCT ? "bad" : used >= DISK_WARN_USED_PCT ? "warn" : "good";
  return gauge("disk", level, SMART_SAY().freeOf(fmtBytes(d.freeBytes), fmtBytes(d.totalBytes)), pctOf(d.totalBytes - d.freeBytes, d.totalBytes));
}

export function gauges(f: MachineFacts): Gauge[] {
  return [memoryGauge(f.sys), cpuGauge(f.sys), diskGauge(f.sys)];
}

/** Apps whose numbers may be used: read, supported and not hidden. */
const readApps = (a: AppsView | null): AppsView | null => (a && a.supported && !a.privacy ? a : null);

/** What works the processor hardest, in plain names, hardest first; `cpu` is percent of one core. */
export function hardest(f: MachineFacts): { name: string; cpu: number }[] {
  const t = SMART_SAY();
  const g = groupProcs(f.procs ?? []);
  return [
    { name: t.share.managers, cpu: sum(g.managers, (p) => p.cpu) },
    { name: t.share.self, cpu: sum(g.cm, (p) => p.cpu) },
    { name: t.share.sessions, cpu: sum(g.sessions, (p) => p.cpu) },
    ...(readApps(f.apps)?.apps ?? []).map((a) => ({ name: a.name, cpu: a.cpu })),
  ].filter((w) => w.cpu > 0).sort((a, b) => b.cpu - a.cpu);
}

const isMemoryRemedy = (a: Advice) => a.id === "leftovers" || a.id.startsWith("app:");
const isDiskRemedy = (a: Advice) => a.id === "tidy" || a.id === "deleted-pictures" || a.id === "empty-trash";

/** What is left on the fullest volume, and how little of it is ours once a scan says so. */
function diskLine(f: MachineFacts): string {
  const t = SMART_SAY();
  const d = fullestDisk(f.sys)!;
  const left = t.diskLeft(fmtBytes(d.freeBytes));
  const shares = diskShares(f.sys, f.usage, f.pictures)?.find((v) => v.mount === d.mount)?.shares;
  if (!shares) return left;
  const bytes = (id: DiskShare["id"]) => shares.find((s) => s.id === id)!.bytes;
  const say = bytes("ours") < bytes("rest") ? t.diskOursSmall : t.diskOurs;
  return `${left} ${say(fmtBytes(bytes("ours")))}`;
}

export function verdict(f: MachineFacts, advice: readonly Advice[]): Verdict {
  const t = SMART_SAY();
  if (f.stale) return { level: "unknown", title: f.stale, line: "" };
  // A processor that this system can't report is not a failed reading.
  const all = gauges(f).filter((g) => !(g.id === "cpu" && g.level === "unknown" && f.sys?.platform === "other"));
  // Order of the plan's table breaks a tie: memory, processor, disk (the sort is stable).
  const worst = [...all].sort((a, b) => SEVERITY[b.level] - SEVERITY[a.level])[0]!;
  const { level } = worst;
  if (level === "unknown") return { level, title: t.unread[worst.id], line: t.unreadLine };
  if (level === "good") {
    const apps = readApps(f.apps);
    const fit = apps && !apps.error ? `${t.fit(apps.cap)} ` : "";
    return { level, title: t.roomy, line: `${fit}${advice.length ? t.worthDoing(advice.length) : t.nothingNeeded}` };
  }
  if (worst.id === "memory") {
    const top = advice.find(isMemoryRemedy);
    return { level, title: level === "bad" ? t.memoryBad : t.memoryWarn, line: top ? t.adviceLine(top.name, top.gainText) : t.helpersWait, go: top && "advice" };
  }
  if (worst.id === "cpu") {
    const who = hardest(f)[0]?.name;
    return { level, title: t.cpuTitle, line: who ? t.cpuWho(who) : t.cpuWait, go: advice.some((a) => a.id === "leftovers") ? "advice" : undefined };
  }
  const top = advice.find(isDiskRemedy);
  return { level, title: level === "bad" ? t.diskBad : t.diskWarn, line: top ? t.adviceLine(top.name, top.gainText) : diskLine(f), go: top ? "advice" : "disk" };
}

type Found = Omit<Advice, "tone" | "gainText"> & { gainText?: string; remedies: Gauge["id"][] };

/** A dashboard without a parent may be the one open in another window or home: it is only stopped by its own Stop in All processes. */
export const offered = (leftovers: readonly ProcRow[]) => leftovers.filter((p) => p.cls !== "dashboard-leftover");

function leftoverAdvice(procs: ProcRow[] | null): Found[] {
  const rows = offered(groupProcs(procs ?? []).leftovers);
  if (!rows.length) return [];
  const t = SMART_SAY();
  const ended = t.leftoverWhy(rows.length);
  const why = rows.some((p) => p.cls === "claude-detached") ? `${ended} ${MACHINE_SAY().detached}` : ended;
  return [{ id: "leftovers", name: t.leftoverName(rows.length), why, gainBytes: Math.round(sum(rows, (p) => p.rssMb) * MB), action: t.stop, procs: rows, remedies: ["memory", "cpu"] }];
}

function appAdvice(view: AppsView | null): Found[] {
  const apps = readApps(view);
  if (!apps) return [];
  const t = SMART_SAY();
  return apps.apps.filter((a) => a.suggest).map((a) => {
    const more = a.suggest!.extraWorkers;
    return {
      id: `app:${a.bundleId || a.name}` as const,
      name: a.idleMin === null ? a.name : t.appIdle(a.name, fmtDuration(a.idleMin * 60_000)),
      why: suggestLine(a, apps.cap), gainBytes: a.freedBytes, action: t.close, app: a, remedies: ["memory"],
      gainText: more > 0 ? `${t.frees(fmtBytes(a.freedBytes))} · ${t.moreFit(more)}` : undefined,
    };
  });
}

function diskAdvice(f: MachineFacts, diskWarns: boolean): Found[] {
  const t = SMART_SAY();
  const found: Found[] = [];
  const junk = (f.usage?.rows ?? []).filter((r) => r.cleanup && TIDY_ITEMS.includes(r.cleanup) && (r.reclaimBytes ?? 0) > 0);
  const junkBytes = sum(junk, (r) => r.reclaimBytes!);
  if (junkBytes >= TIDY_MIN_BYTES || (diskWarns && junkBytes >= TIDY_MIN_WARN_BYTES))
    found.push({ id: "tidy", name: t.tidyName, why: t.tidyWhy, gainBytes: junkBytes, gainText: t.toTrash(fmtBytes(junkBytes)), action: t.tidy, items: junk.map((r) => r.cleanup!), remedies: ["disk"] });
  const deleted = f.pictures ? deletedTotals(f.pictures).bytes : 0;
  if (deleted >= PICTURES_MIN_BYTES || (diskWarns && deleted > 0))
    found.push({ id: "deleted-pictures", name: t.picturesName, why: t.picturesWhy, gainBytes: deleted, action: t.deleteForGood, remedies: ["disk"] });
  // One press must never delete saved logins: browser profiles are neither counted nor emptied here.
  const trash = trashScope(f.trash, "all", true).bytes;
  if (diskWarns && trash >= TRASH_MIN_BYTES)
    found.push({ id: "empty-trash", name: t.trashName, why: t.trashWhy, gainBytes: trash, action: t.emptyTrash, remedies: ["disk"] });
  return found;
}

/** The order of the tones a suggestion takes; a remedy of a fuller gauge leads. */
const URGENCY: Partial<Record<ToneKey, number>> & { danger: number; warning: number; info: number } = { danger: 2, warning: 1, info: 0 };

export function adviceOf(f: MachineFacts, dismissed: ReadonlySet<string>): Advice[] {
  const levels = new Map(gauges(f).map((g) => [g.id, g.level]));
  const found = [...leftoverAdvice(f.procs), ...appAdvice(f.apps), ...diskAdvice(f, warns(levels.get("disk")!))];
  return found
    .filter((a) => !dismissed.has(a.id))
    .map(({ remedies, ...a }) => {
      const hit = remedies.map((id) => levels.get(id)!).filter(warns).sort((x, y) => SEVERITY[y] - SEVERITY[x])[0];
      const tone: ToneKey = hit === "bad" ? "danger" : hit === "warn" ? "warning" : "info";
      return { ...a, tone, gainText: a.gainText ?? SMART_SAY().frees(fmtBytes(a.gainBytes)) };
    })
    .sort((a, b) => URGENCY[b.tone] - URGENCY[a.tone] || b.gainBytes - a.gainBytes)
    .slice(0, MAX_ADVICE);
}

/** Null until the memory itself is read. A missing process or app list is not invented: its memory stays in "system". */
export function memoryShares(f: MachineFacts): { shares: Share[]; reclaimBytes: number } | null {
  const sys = f.sys;
  if (!sys || sys.mem.availableBytes === null || sys.mem.totalBytes <= 0) return null;
  const total = sys.mem.totalBytes;
  const free = clamp(sys.mem.availableBytes, total);
  const g = groupProcs(f.procs ?? []);
  const rss = (rows: readonly ProcRow[]) => Math.round(sum(rows, (p) => p.rssMb) * MB);
  const detached = g.leftovers.filter((p) => p.cls === "claude-detached");
  const apps = readApps(f.apps)?.apps ?? [];
  const wanted: [Share["id"], number][] = [
    ["managers", rss(g.managers)],
    ["self", rss([...g.cm, ...g.leftovers.filter((p) => p.cls !== "claude-detached")])],
    ["sessions", rss([...g.sessions, ...detached])],
    ["apps", sum(apps.filter((a) => !a.protected), (a) => a.memBytes)],
  ];
  const t = SMART_SAY();
  let left = total - free;
  const taken = new Map<Share["id"], number>();
  for (const [id, bytes] of wanted) {
    const got = clamp(bytes, left);
    taken.set(id, got);
    left -= got;
  }
  taken.set("system", left);
  taken.set("free", free);
  const shares = [...taken].filter(([id, bytes]) => bytes > 0 || id === "free").map(([id, bytes]): Share => ({
    id, bytes, pct: (bytes / total) * PCT, label: id === "system" && sys.platform !== "darwin" ? t.systemOther : t.share[id],
  }));
  const ours = taken.get("self")! + taken.get("sessions")!;
  const suggested = sum(apps.filter((a) => a.suggest && !a.protected), (a) => a.freedBytes);
  return { shares, reclaimBytes: clamp(rss(offered(g.leftovers)), ours) + clamp(suggested, taken.get("apps")!) };
}

export function diskParts(u: UsageView, pictures: StorageSummary | null): { big: DiskPart[]; small: DiskPart[]; smallBytes: number } {
  const names: Partial<Record<string, { name: string; about: string }>> = SMART_SAY().part;
  const parts: DiskPart[] = u.rows.filter((r) => r.bytes > 0).map((r) => {
    const reclaim = r.reclaimBytes ?? 0;
    const can = r.cleanup !== null && reclaim >= PART_MIN_BYTES;
    return { id: r.id, name: names[r.id]?.name ?? r.label, about: names[r.id]?.about ?? "", bytes: r.bytes, rows: [r], reclaimBytes: can ? reclaim : 0, cleanup: can ? r.cleanup : null };
  });
  if (pictures && pictures.disk.bytes > 0) parts.push({ id: "pictures", ...names.pictures!, bytes: pictures.disk.bytes, rows: [], reclaimBytes: 0, cleanup: null });
  parts.sort((a, b) => b.bytes - a.bytes);
  const small = parts.filter((p) => p.bytes < PART_MIN_BYTES);
  return { big: parts.filter((p) => p.bytes >= PART_MIN_BYTES), small, smallBytes: sum(small, (p) => p.bytes) };
}

const ROOT_OF: Record<UsageRow["group"], SystemView["disks"][number]["roots"][number]> = { claude: "claude", "claude-manager": "claude-manager", temp: "temp" };

/** Per volume: what Claude and claude-manager take (chat pictures too), everything else, and free. Null until the volumes and a scan are read. */
export function diskShares(sys: SystemView | null, usage: UsageView | null, pictures: StorageSummary | null): DiskVolume[] | null {
  if (!sys || !usage || usage.scannedAt === null || !sys.disks.length) return null;
  const t = SMART_SAY();
  return sys.disks.filter((d) => d.totalBytes > 0).map((d) => {
    const free = clamp(d.freeBytes, d.totalBytes);
    const used = d.totalBytes - free;
    // Chat pictures are stored under the claude-manager root; no usage row measures them.
    const shown = d.roots.includes("claude-manager") ? (pictures?.disk.bytes ?? 0) : 0;
    const ours = clamp(sum(usage.rows.filter((r) => d.roots.includes(ROOT_OF[r.group])), (r) => r.bytes) + shown, used);
    const share = (id: DiskShare["id"], label: string, bytes: number): DiskShare => ({ id, label, bytes, pct: (bytes / d.totalBytes) * PCT });
    return { mount: d.mount, totalBytes: d.totalBytes, shares: [share("ours", t.ours, ours), share("rest", t.rest, used - ours), share("free", t.share.free, free)] };
  });
}

/** One gauge's last 24 h; null under an hour of samples. A missing bucket becomes a null point, so the line breaks there. */
function lineOf(points: readonly LoadPoint[], of: (p: LoadPoint) => number | null, worse: (a: number, b: number) => boolean): Line | null {
  const line: LinePoint[] = [];
  const read: { at: number; value: number }[] = [];
  let prev: number | null = null;
  for (const p of points) {
    if (prev !== null && p.at - prev > BUCKET_MS * 1.5) line.push({ at: prev + BUCKET_MS, value: null });
    const value = of(p);
    line.push({ at: p.at, value });
    if (value !== null) read.push({ at: p.at, value });
    prev = p.at;
  }
  if (!read.length || read.at(-1)!.at - read[0]!.at < HOUR_MS) return null;
  return { points: line, fullest: read.reduce((a, b) => (worse(b.value, a.value) ? b : a)) };
}

/** The gauges' 24 h lines from samples oldest first; `diskChangeBytes` is the change in free space (negative: less room now). */
export function historyLine(points: readonly LoadPoint[], now: number): HistoryLine {
  const day = points.filter((p) => p.at > now - DAY_MS && p.at <= now);
  const disk = lineOf(day, (p) => p.diskFreeBytes, (a, b) => a < b);
  const free = disk?.points.flatMap((p) => (p.value === null ? [] : [p.value]));
  return {
    memory: lineOf(day, (p) => p.memUsedPct, (a, b) => a > b),
    cpu: lineOf(day, (p) => p.loadPct, (a, b) => a > b),
    disk,
    diskChangeBytes: free ? free.at(-1)! - free[0]! : null,
  };
}
