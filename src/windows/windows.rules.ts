// When no dashboard window was connected. Pure rules; every time is in ms and passed in.
//
// A window that is closed or asleep does not say goodbye, so a gap starts at the last frame heard from it, never at the
// socket's close. The hub pings every PING_MS, so a start is at most PING_MS early and an end is the next hello (or the
// first frame of a socket that survived). Time the dashboard itself was not running is "unknown", not "no window".

export const PING_MS = 30_000;
/** Shorter silences are reloads and Wi-Fi blips. */
export const MIN_GAP_MS = 3 * 60_000;
/** The dashboard beats every PING_MS; a longer pause means it was not running (or its computer slept). */
export const DOWN_AFTER_MS = 90_000;
export const KEEP_MS = 30 * 24 * 3_600_000;

export interface Span { from: number; to: number }
/** `kind`: only that window kind was silent; without it, no window at all was connected. `unknown`: ms the dashboard was not running. */
export interface Gap extends Span { kind?: string; unknown?: number }
export interface WindowsState {
  version: 1;
  /** When the dashboard was last known running, and when any window was last heard; 0 = never. */
  alive: number;
  heard: number;
  /** Window kind → when it was last heard. */
  kinds: Record<string, number>;
  gaps: Gap[];
  down: Span[];
}

export const emptyState = (): WindowsState => ({ version: 1, alive: 0, heard: 0, kinds: {}, gaps: [], down: [] });

const downWithin = (down: readonly Span[], from: number, to: number): number => down.reduce((n, d) => n + Math.max(0, Math.min(d.to, to) - Math.max(d.from, from)), 0);
/** How long of `from`–`to` the dashboard was running, so a silence in it means something. */
const known = (s: WindowsState, from: number, to: number): number => to - from - downWithin(s.down, from, to);

/** The dashboard is running at `now`; what is older than KEEP_MS goes. */
export function beat(s: WindowsState, now: number): void {
  if (s.alive && now - s.alive > DOWN_AFTER_MS) s.down.push({ from: s.alive, to: now });
  s.alive = Math.max(s.alive, now);
  const old = s.alive - KEEP_MS;
  s.gaps = s.gaps.filter((g) => g.to >= old);
  s.down = s.down.filter((d) => d.to >= old);
  for (const [kind, at] of Object.entries(s.kinds)) if (at < old) delete s.kinds[kind];
}

/** A frame from a window of `kind` at `at`: closes the silences it ends. */
export function hear(s: WindowsState, kind: string, at: number): void {
  beat(s, at);
  const close = (from: number, who?: string) => {
    if (!from || known(s, from, at) < MIN_GAP_MS) return;
    const unknown = downWithin(s.down, from, at);
    s.gaps.push({ from, to: at, ...(who ? { kind: who } : {}), ...(unknown ? { unknown } : {}) });
  };
  close(s.heard);
  close(s.kinds[kind] ?? 0, kind);
  s.heard = Math.max(s.heard, at);
  s.kinds[kind] = Math.max(s.kinds[kind] ?? 0, at);
}

const same = (a: number, b: number) => Math.abs(a - b) < MIN_GAP_MS;

/** Closed gaps ending at or after `since`, newest first. A kind's silence that is the same stretch as a gap of all windows is left out. */
export function closedGaps(s: WindowsState, since = 0): Gap[] {
  const all = s.gaps.filter((g) => !g.kind);
  return s.gaps.filter((g) => g.to >= since && (!g.kind || !all.some((a) => same(a.from, g.from) && same(a.to, g.to)))).sort((a, b) => b.to - a.to);
}

/** Silences still going on: since when no window at all, and since when each kind (while others stayed). */
export function openGaps(s: WindowsState): { from: number; kind?: string }[] {
  const silent = (from: number) => from > 0 && known(s, from, s.alive) >= MIN_GAP_MS;
  const all = silent(s.heard) ? [{ from: s.heard }] : [];
  const kinds = Object.entries(s.kinds).filter(([, at]) => silent(at) && !(all.length && same(at, s.heard))).map(([kind, from]) => ({ from, kind }));
  return [...all, ...kinds];
}

const BROWSERS: readonly [RegExp, string][] = [[/Edg(e|A|iOS)?\//, "Edge"], [/OPR\//, "Opera"], [/Firefox\/|FxiOS\//, "Firefox"], [/Chrome\/|CriOS\//, "Chrome"], [/Safari\//, "Safari"]];
const SYSTEMS: readonly [RegExp, string][] = [[/iPhone/, "iPhone"], [/iPad/, "iPad"], [/Android/, "Android"], [/Mac OS X|Macintosh/, "macOS"], [/Windows/, "Windows"], [/CrOS/, "ChromeOS"], [/Linux/, "Linux"]];
const LOCAL_NAMES: readonly string[] = ["localhost", "127.0.0.1", "::1"];

/**
 * Who a window is, in plain words: the paired device's name, else browser and system, plus "over the network" when it
 * did not come through this computer's own address. Never a host name or IP address: they are not to be stored.
 * null = not the owner's window: a headless or scripted browser. A visible browser the app drives sends an ordinary
 * User-Agent and cannot be told apart.
 */
export function windowKind(ua: string | null, host: string | null, device?: string): string | null {
  if (!ua?.startsWith("Mozilla/") || /Headless|Playwright|Puppeteer/i.test(ua)) return null;
  const pick = (table: readonly [RegExp, string][], fallback: string) => table.find(([re]) => re.test(ua))?.[1] ?? fallback;
  const who = device || `${pick(BROWSERS, "Browser")} on ${pick(SYSTEMS, "another system")}`;
  const name = (host ?? "").replace(/:\d+$/, "").replace(/^\[(.*)\]$/, "$1").toLowerCase();
  return name && !LOCAL_NAMES.includes(name) ? `${who}, over the network` : who;
}
