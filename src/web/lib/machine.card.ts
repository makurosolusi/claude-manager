// The Machine card's sentences: what holds helpers back and what makes the machine slow. Levels and numbers are the Machine page's (machine.judge.ts).
import type { MachineNow, SystemView, Who } from "../../server/machine.types.ts";
import type { MacPart } from "../../machine/mac.parts.ts";
import { words } from "../../lang/lang.ts";
import { fmtClock, fmtRelative } from "./format.ts";
import { fullestDisk, gauges, type Gauge, type Level } from "./machine.judge.ts";
import { SMART_SAY } from "./machine.smart.words.ts";
import { fmtBytes } from "./machine.ts";

/** From this share on the processor is called full, below it busy. */
const CPU_FULL_PCT = 90;
const SECOND_MS = 1_000;
const MINUTE_S = 60;
/** A reading younger than this is "just now". */
const FRESH_S = 5;

export const CARD_SAY = words(
  {
    what: "the machine", processor: "CPU", memory: "RAM", cores: (n: number) => `${n} ${n === 1 ? "core" : "cores"}`,
    folded: (cpu: string, ram: string) => `CPU ${cpu} · RAM ${ram}`, helper: "Helpers", free: (size: string) => `${size} free`,
    running: (here: number, fit: number) => `${here} running, at most ${fit} right now`, elsewhere: (n: number) => `${n} in other chats`,
    memoryShort: "Only one at a time: memory is almost used up.", memoryLimit: "Free memory is what limits it.",
    cpuLimit: (idle: number | null, cores: number) =>
      `The processor is what limits it: ${idle === null ? "much work is waiting for it" : idle === 0 ? "almost no core is free" : `${idle} of ${cores} cores ${idle === 1 ? "is" : "are"} free`}.`,
    atMost: "That is this app's own limit, not the machine's.",
    noHold: "The machine holds none back: the manager has not started more.",
    held: (at: string) => `A helper was held back at ${at}`, heldMemory: " because memory was short", heldCpu: " because the processor was too busy",
    heldWaits: "; the manager waits for one to finish",
    cpuFull: (who: string | null) => (who ? `The processor is at its limit; ${who} uses the most.` : "The processor is at its limit."),
    cpuBusy: (who: string | null) => (who ? `The processor is busy; ${who} uses the most.` : "The processor is busy."),
    memoryFull: (mac: boolean, who: string | null) => `Memory is almost full, so the ${mac ? "Mac" : "computer"} uses the disk instead: that is slow.${who ? ` ${who} uses the most.` : ""}`,
    diskFull: (left: string) => `The disk is almost full: ${left} free.`,
    notSlow: "The machine is not slow now. If an answer takes long, this machine is not why.",
    most: "CPU over the last minute", fresh: "just now", seconds: (n: number) => `${n}s ago`, updated: (age: string) => `updated ${age}`,
    page: "Machine page", history: "Last 24 hours",
    part: {
      "screen-sharing": "screen sharing", display: "drawing the screen", spotlight: "Spotlight search", photos: "Photos analysis",
      updates: "software updates", icloud: "iCloud", backup: "Time Machine", security: "macOS security checks",
    } satisfies Record<MacPart, string>,
  },
  {
    what: "mesin", processor: "CPU", memory: "RAM", cores: (n) => `${n} inti`,
    folded: (cpu, ram) => `CPU ${cpu} · RAM ${ram}`, helper: "Helper", free: (size) => `${size} kosong`,
    running: (here, fit) => `${here} berjalan, paling banyak ${fit} saat ini`, elsewhere: (n) => `${n} di chat lain`,
    memoryShort: "Hanya satu sekaligus: RAM hampir habis.", memoryLimit: "Yang membatasi: RAM yang kosong.",
    cpuLimit: (idle, cores) =>
      `Yang membatasi: prosesor, ${idle === null ? "banyak pekerjaan mengantre" : idle === 0 ? "hampir tidak ada inti yang kosong" : `${idle} dari ${cores} inti kosong`}.`,
    atMost: "Itu batas tetap aplikasi ini, bukan karena mesin.",
    noHold: "Mesin tidak menahan helper lain: manager belum memulainya.",
    held: (at) => `Satu helper ditahan pukul ${at}`, heldMemory: " karena RAM kurang", heldCpu: " karena prosesor terlalu sibuk",
    heldWaits: "; manager menunggu satu selesai dulu",
    cpuFull: (who) => (who ? `Prosesor penuh; ${who} paling banyak memakainya.` : "Prosesor penuh."),
    cpuBusy: (who) => (who ? `Prosesor sibuk; ${who} paling banyak memakainya.` : "Prosesor sibuk."),
    memoryFull: (_mac, who) => `RAM hampir penuh, jadi sebagian memakai disk: itu lambat.${who ? ` ${who} paling banyak memakainya.` : ""}`,
    diskFull: (left) => `Disk hampir penuh: kosong ${left}.`,
    notSlow: "Mesin tidak sedang lambat. Kalau jawaban terasa lama, penyebabnya bukan mesin ini.",
    most: "CPU semenit terakhir", fresh: "baru saja", seconds: (n) => `${n} detik lalu`, updated: (age) => `diperbarui ${age}`,
    page: "Halaman Mesin", history: "24 jam terakhir",
    part: {
      "screen-sharing": "berbagi layar", display: "tampilan layar", spotlight: "pencarian Spotlight", photos: "analisis Foto",
      updates: "pembaruan macOS", icloud: "iCloud", backup: "Time Machine", security: "pemeriksaan keamanan macOS",
    },
  },
);

export const whoName = (who: Who): string => ("name" in who ? who.name : "mac" in who ? CARD_SAY().part[who.mac] : SMART_SAY().share[who.group]);

/** The same to start a sentence: a program, iCloud and claude-manager keep their own spelling. */
const whoFirst = (who: Who): string => {
  const name = whoName(who);
  const own = "name" in who || ("mac" in who ? who.mac === "icloud" : who.group === "self");
  return own ? name : name.charAt(0).toUpperCase() + name.slice(1);
};

export interface CardGauges { memory: Gauge; cpu: Gauge; disk: Gauge; cpuText: string; memoryText: string }

/** The page's gauges; the processor's figure is "—" while its real use is not known, never the load in its place. */
export function cardGauges(sys: SystemView): CardGauges {
  const [memory, cpu, disk] = gauges({ sys, procs: null, apps: null, usage: null, trash: null, pictures: null }) as [Gauge, Gauge, Gauge];
  const text = (pct: number | null) => (pct === null ? "—" : `${pct}%`);
  return { memory, cpu, disk, cpuText: text(sys.cpuPct == null ? null : cpu.pct), memoryText: text(memory.pct) };
}

const troubled = (level: Level) => level === "warn" || level === "bad";

/** The closed card's line: `text` the two numbers, which fit it; `full` with the gauge's word where it is in trouble; `hot` if any is. A processor use not read has no word. */
export function foldedFact(sys: SystemView): { text: string; full: string; hot: boolean } {
  const g = cardGauges(sys);
  const cpu = sys.cpuPct != null && troubled(g.cpu.level);
  const memory = troubled(g.memory.level);
  const t = CARD_SAY();
  const full = t.folded(cpu ? `${g.cpuText} ${g.cpu.word}` : g.cpuText, memory ? `${g.memoryText} ${g.memory.word}` : g.memoryText);
  return { text: t.folded(g.cpuText, g.memoryText), full, hot: cpu || memory };
}

/** Why only so many helpers run: the first that is true. */
export function helperReason({ system: { cpus, cpuPct }, helpers: { limit, here, most } }: MachineNow): string {
  const t = CARD_SAY();
  if (limit === "memory-short") return t.memoryShort;
  if (limit === "memory") return t.memoryLimit;
  // The idle cores as the helper limit counts them (`byProcessor`, worker.governor.ts).
  if (limit === "processor") return t.cpuLimit(cpuPct == null ? null : Math.floor((cpus * (100 - cpuPct)) / 100), cpus);
  return here >= most ? t.atMost : t.noHold;
}

/** The held launch; its cause only when `helperReason` does not name it already. */
export function heldLine({ helpers: { held, limit, here } }: MachineNow): string | null {
  if (!held) return null;
  const t = CARD_SAY();
  const told = held.by === "processor" ? limit === "processor" : limit === "memory" || limit === "memory-short";
  const why = told ? "" : held.by === "memory" ? t.heldMemory : t.heldCpu;
  return `${t.held(fmtClock(new Date(held.at)))}${why}${here > 0 ? t.heldWaits : ""}.`;
}

export interface SlowLine { level: Level; text: string }

/** Every true cause, worst first; an unknown reading blames nothing. */
export function slowCauses({ system, top }: MachineNow): SlowLine[] {
  const t = CARD_SAY();
  const { cpu, memory, disk } = cardGauges(system);
  const found: SlowLine[] = [];
  if (system.cpuPct != null && troubled(cpu.level)) {
    const who = top?.cpu[0];
    const say = system.cpuPct >= CPU_FULL_PCT ? t.cpuFull : t.cpuBusy;
    found.push({ level: cpu.level, text: say(who ? whoName(who.who) : null) });
  }
  if (troubled(memory.level)) {
    const who = top?.memory[0];
    found.push({ level: memory.level, text: t.memoryFull(system.platform === "darwin", who ? whoFirst(who.who) : null) });
  }
  if (troubled(disk.level)) found.push({ level: disk.level, text: t.diskFull(fmtBytes(fullestDisk(system)!.freeBytes)) });
  return found.sort((a, b) => Number(b.level === "bad") - Number(a.level === "bad"));
}

/** The causes, else that the machine is not slow; nothing while a very long queue can't be backed by a reading. */
export function slowLines(now: MachineNow): SlowLine[] {
  const causes = slowCauses(now);
  if (causes.length) return causes;
  return cardGauges(now.system).cpu.level === "bad" ? [] : [{ level: "good", text: CARD_SAY().notSlow }];
}

export function ageText(okAt: number, now: number): string {
  const t = CARD_SAY();
  const age = Math.max(0, Math.floor((now - okAt) / SECOND_MS));
  return t.updated(age < FRESH_S ? t.fresh : age < MINUTE_S ? t.seconds(age) : fmtRelative(new Date(okAt).toISOString(), now));
}
