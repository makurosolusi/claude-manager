import { useEffect, useState, useSyncExternalStore } from "react";
import { leadTitle } from "../../desktop/desktop.titles.ts";
import type { Act, AskChoice, AskDetail, Closes, Consequence, DesktopStatus, Which } from "../../desktop/desktop.types.ts";
import { currentLang, words } from "../../lang/lang.ts";
import type { LightboxImage } from "@/components/chat.lightbox.tsx";
import { writeRequest } from "./api.write.ts";
import { fmtClock } from "./format.ts";
import { call, ManagersApiError } from "./managers.client.ts";
import { startVisiblePoll } from "./poll.visible.ts";
import { pollService, runService, SERVICE_SAY, serviceError, settled } from "./service.client.ts";
import { withToken } from "./speech.models.client.ts";
import { DESKTOP_NAME } from "../../desktop/desktop.name.ts";

// The reads and writes of the Desktop page, and the words for each state.

const BASE = "/api/desktop";
export const SEEN_URL = `${BASE}/seen`;
/** A picture of the Mac as the viewer takes it. */
export const seenPicture = (src: string, label: string): LightboxImage => ({ key: src, mime: "image/jpeg", label, src, noOriginal: true, file: "mac.jpg" });
/** How often the status is read while something is going on, and while nothing is. */
const FAST_MS = 1_000, SLOW_MS = 5_000;
const HTTP_NOT_FOUND = 404, HTTP_CONFLICT = 409;

/** `setup` is not a Desktop route: it installs the background service. */
export type DesktopAction = "enable" | "disable" | "open" | "repair" | "stop" | "answer" | "allow" | "choose" | "setup";
export type Run = (action: DesktopAction, body?: { which: Which } | { id: string; yes: boolean } | { ask: AskChoice }) => void;

/** `choosing`: the card for "nothing" is open on the Mac (DesktopView in src/server/desktop.broker.ts). */
export type PageStatus = DesktopStatus & { choosing?: boolean };

export interface DesktopView {
  status: PageStatus | null;
  /** The last read failed: what is shown may be old. */
  stale: boolean;
  /** The server has no Desktop route yet. */
  old: boolean;
  pending: ReadonlySet<DesktopAction>;
  /** The permission he last asked to set up. */
  opened: Which | null;
  /** The action that did not work, or what he has to do now. */
  note: "failed" | "stop-failed" | "gone" | "card" | "other-card" | null;
  /** Why "Set it up" did not work, in the background service's own words. */
  setupError: string | null;
}

/** The settings page's install: run it, then wait for the dashboard to come back. */
async function installService(): Promise<void> {
  let s = await runService("install");
  if (!settled.install(s)) s = (await pollService(settled.install)) ?? s;
  if (!settled.install(s)) throw new Error(SERVICE_SAY().late(SERVICE_SAY().install));
}

/** `call` sends no page token on a GET, and the status route wants one. It also holds a write until the page's data is read again; a Stop goes at once. */
const pageRequest: typeof call = async <T,>(method: Parameters<typeof call>[0], path: string, body?: unknown, signal?: AbortSignal): Promise<T> => {
  if (method !== "GET" && path !== `${BASE}/stop`) return call<T>(method, path, body, signal);
  const send = () => withToken((token) => fetch(path, {
    method,
    signal,
    ...(method === "GET" && { cache: "no-store" as const }),
    headers: { ...(token && { "X-CM-Token": token }), ...(body !== undefined && { "Content-Type": "application/json" }) },
    body: body === undefined ? undefined : JSON.stringify(body),
  }));
  const res = await (method === "GET" ? send() : writeRequest(send));
  if (!res.ok) throw new ManagersApiError(method, path, res.status, await res.text());
  return (await res.json()) as T;
};

/** After this long without an answer a Stop is given up, so he can press it again. */
export const STOP_WAIT_MS = 5_000;

/** `go`, rejected and aborted after `ms`; an answer that comes later goes nowhere. */
function within<T>(ms: number, go: (signal: AbortSignal) => Promise<T>): Promise<T> {
  const ctrl = new AbortController();
  let timer: ReturnType<typeof setTimeout>;
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      ctrl.abort();
      reject(new Error(`no answer in ${ms} ms`));
    }, ms);
  });
  return Promise.race([go(ctrl.signal), late]).finally(() => clearTimeout(timer));
}

export const SAY = words(
  {
    title: DESKTOP_NAME,
    off: "Agents can use the mouse and keyboard of this Mac. You watch, and they ask before paying, sending or deleting.",
    offQuiet: "Agents can use the mouse and keyboard of this Mac while you watch.",
    offNext: "Then turn on two switches in macOS.",
    noService: "Agents can use the mouse and keyboard of this Mac once claude-manager starts by itself on it.", setUp: "Set it up",
    resetFailed: `${DESKTOP_NAME} is off, but macOS kept the permissions. Press Try again to remove them.`,
    unsupported: "Not available on this computer yet.", unsupportedNext: "Agents can use the mouse and keyboard of a Mac with macOS 14 or newer.",
    needsGrant: "Turn on two switches in macOS to finish.",
    oneSwitch: (what: string) => `Turn on one more switch in macOS: ${what}.`,
    lineLost: "No connection to the dashboard. To stop the agent, press Esc on the Mac.",
    allowNext: "Then agents can use the Mac again.", live: "The Mac's screen, live",
    saidNo: (name: string, min: number) => `Not done: ${name}. You said No; the agent can ask again in ${min} min.`,
    oldRow: "macOS shows two rows named claude-manager. Turn on the one with this icon, and turn off the other.",
    dead: (what: string) => `macOS did not accept the switch for ${what}. Press Put it right, then turn the switch on once more.`,
    ready: "Ready. No agent is using the mouse and keyboard.", working: (agent: string) => `${agent} is using the Mac.`,
    workingBehind: (agent: string, app: string) => `${agent} is working in ${app}, behind your windows. You can keep using the Mac.`,
    paused: "You have the mouse. The agent is waiting.", stopped: "Stopped. No agent can use the Mac.", stopping: "Stopping…",
    away: (app: string) => `The ${app} window is minimised, hidden or on another desktop. The agent is waiting for it.`,
    locked: "The Mac is locked. The agent waits until you unlock it.",
    question: (verb: string, name: string, app: string) => `${verb} "${name}" in ${app}?`,
    doing: (verb: string, name: string, app: string) => (name ? `${verb} "${name}" in ${app}` : `${verb} in ${app}`),
    bare: { type: "Type", fill: "Type", hover: "Point", draw: "Draw", set: "Set a control", select: "Select text", pick: "Choose", window: "Arrange a window", file: "Use a file" } as Partial<Record<Act["verb"], string>>,
    looking: (app: string) => (app ? `Looking at ${app}` : "Looking at the whole screen"), opening: (app: string) => `Opening ${app}`,
    reading: (name: string, app: string) => (name ? `Reading "${name}" in ${app}` : `Reading in ${app}`),
    waitingFor: (name: string, app: string) => (name ? `Waiting for "${name}" in ${app}` : `Waiting in ${app}`),
    step: (n: number, of: number) => `Step ${n} of ${of}`,
    waiting: "An agent is waiting for your answer.",
    askHidden: "The agent is asking you. Answer on the card on this Mac.",
    onCard: "To agree, click Yes on the card that appeared on this Mac.",
    detailLine: ({ kind, text }: AskDetail) => kind === "text" ? `Text: “${text}”` : kind === "keys" ? `How: ${text}` : kind === "value" ? `Choice: ${text}` : `To: ${text}`,
    verb: { click: "Click", drag: "Drag", scroll: "Scroll", type: "Type into", key: "Press", fill: "Fill in", hover: "Point at", draw: "Draw in", set: "Set", select: "Select text in", pick: "Choose in", choose: "Choose", window: "Close the window", file: "Use a file in", clear: "Clear all notifications" } satisfies Record<Act["verb"], string>,
    /** Only closing a window is ever asked; what goes on without a question is any arranging (`bare`). */
    closes: "Close a window",
    turnOn: "Turn on", turnOff: "Turn off", tryAgain: "Try again", stop: "Stop", allowAgain: "Allow again", yes: "Yes, this once", no: "No",
    open: "Open settings", openFor: (what: string) => `Open settings for ${what}`, repair: "Put it right", repairFor: (what: string) => `Put ${what} right`,
    permission: { ax: "Accessibility", screen: "Screen Recording" } satisfies Record<Which, string>,
    purpose: { ax: "Lets agents click and type.", screen: "Lets agents see the window they work in." } satisfies Record<Which, string>,
    findRow: "In macOS, turn on the row called \"claude-manager\" with this icon.",
    on: "On", offState: "Off", lost: (what: string) => `macOS turned off ${what}. Turn it on again.`,
    offTitle: `Turn off ${DESKTOP_NAME}?`, offBody: "Both macOS permissions are removed. To use it again, turn on both switches.",
    since: (time: string) => `since ${time}`, next: "Next:", action: "Now:", picture: "Picture of the Mac", nothing: "The Mac's screen shows here while an agent works.",
    first: "The first picture is on its way.", front: "An agent works in the window in front on this Mac.", here: "The window an agent works in shows here.",
    seen: (app: string, ago: string) => `What the agent last saw in ${app}, ${ago}`,
    window: (app: string, when: string) => `The window agents work in: ${app}, ${when}`, now: "live",
    secondsAgo: (n: number) => `${n} s ago`, minutesAgo: (n: number) => `${n} min ago`,
    crop: (name: string) => `The place on screen: ${name}`,
    notDone: (name: string) => `Not done: ${name}. Ask the agent again if you still want it.`,
    stoppedWho: (name: string, time: string) => `Stopped ${name} at ${time}.`,
    undone: (what: string) => `Not done: ${what}.`, undoneUnnamed: "Its question was not done.",
    stale: "Not up to date, trying again.", old: `Update claude-manager to use ${DESKTOP_NAME}.`, loading: `Loading ${DESKTOP_NAME}`,
    note: {
      failed: "That did not work. Try again in a moment.",
      "stop-failed": "Stop did not work. Press Stop again, or press Esc on the Mac.",
      gone: "That question is already closed. Nothing more to do.",
      card: "Now click Yes on the card that appeared on this Mac.",
      "other-card": "Another question is open on this Mac. Answer it first, then choose again.",
    },
  },
  {
    title: DESKTOP_NAME,
    off: "Agent bisa memakai mouse dan keyboard Mac ini. Anda melihatnya, dan agent bertanya dulu sebelum membayar, mengirim, atau menghapus.",
    offQuiet: "Agent bisa memakai mouse dan keyboard Mac ini, dan Anda melihatnya.",
    offNext: "Setelah itu, nyalakan dua sakelar di macOS.",
    noService: "Agent bisa memakai mouse dan keyboard Mac ini setelah claude-manager berjalan otomatis di sini.", setUp: "Siapkan",
    resetFailed: `${DESKTOP_NAME} sudah mati, tetapi macOS masih menyimpan izinnya. Tekan Coba lagi untuk menghapusnya.`,
    unsupported: "Belum tersedia di komputer ini.", unsupportedNext: "Agent bisa memakai mouse dan keyboard di Mac dengan macOS 14 atau lebih baru.",
    needsGrant: "Nyalakan dua sakelar di macOS untuk menyelesaikan.",
    oneSwitch: (what) => `Tinggal satu sakelar lagi di macOS: ${what}.`,
    lineLost: "Sambungan ke dashboard terputus. Untuk menghentikan agent, tekan Esc di Mac.",
    allowNext: "Setelah itu agent bisa memakai Mac lagi.", live: "Layar Mac, langsung",
    saidNo: (name, min) => `Tidak dikerjakan: ${name}. Anda menjawab Tidak; agent bisa bertanya lagi dalam ${min} menit.`,
    oldRow: "macOS menampilkan dua baris bernama claude-manager. Nyalakan yang berikon ini, dan matikan yang satunya.",
    dead: (what) => `macOS belum menerima sakelar ${what}. Tekan Bereskan, lalu nyalakan sakelarnya sekali lagi.`,
    ready: "Siap. Belum ada agent yang memakai mouse dan keyboard.", working: (agent) => `${agent} sedang memakai Mac.`,
    workingBehind: (agent, app) => `${agent} sedang bekerja di ${app}, di belakang jendela Anda. Mac tetap bisa Anda pakai.`,
    paused: "Mouse sedang Anda pakai. Agent menunggu.", stopped: "Dihentikan. Tidak ada agent yang bisa memakai Mac.", stopping: "Menghentikan…",
    away: (app) => `Jendela ${app} sedang diciutkan, disembunyikan, atau ada di layar lain. Agent menunggunya.`,
    locked: "Mac terkunci. Agent menunggu sampai Anda membukanya.",
    question: (verb, name, app) => `${verb} "${name}" di ${app}?`,
    doing: (verb, name, app) => (name ? `${verb} "${name}" di ${app}` : `${verb} di ${app}`),
    bare: { type: "Ketik", fill: "Ketik", hover: "Arahkan", draw: "Gambar", set: "Atur kontrol", select: "Pilih teks", pick: "Pilih", window: "Atur jendela", file: "Pakai file" },
    looking: (app) => (app ? `Melihat ${app}` : "Melihat seluruh layar"), opening: (app) => `Membuka ${app}`,
    reading: (name, app) => (name ? `Membaca "${name}" di ${app}` : `Membaca di ${app}`),
    waitingFor: (name, app) => (name ? `Menunggu "${name}" di ${app}` : `Menunggu di ${app}`),
    step: (n, of) => `Langkah ${n} dari ${of}`,
    waiting: "Agent menunggu jawaban Anda.",
    askHidden: "Agent bertanya kepada Anda. Jawab di kartu yang muncul di layar Mac ini.",
    onCard: "Untuk setuju, klik Ya di kartu yang muncul di layar Mac ini.",
    detailLine: ({ kind, text }) => kind === "text" ? `Teks: “${text}”` : kind === "keys" ? `Cara: ${text}` : kind === "value" ? `Pilihan: ${text}` : `Ke: ${text}`,
    verb: { click: "Klik", drag: "Seret", scroll: "Gulir", type: "Ketik di", key: "Tekan", fill: "Isi", hover: "Arahkan ke", draw: "Gambar di", set: "Atur", select: "Pilih teks di", pick: "Pilih di", choose: "Pilih", window: "Tutup jendela", file: "Pakai file di", clear: "Tutup semua notifikasi" },
    closes: "Tutup jendela",
    turnOn: "Nyalakan", turnOff: "Matikan", tryAgain: "Coba lagi", stop: "Hentikan", allowAgain: "Izinkan lagi", yes: "Ya, sekali ini", no: "Tidak",
    open: "Buka pengaturan", openFor: (what) => `Buka pengaturan ${what}`, repair: "Bereskan", repairFor: (what) => `Bereskan ${what}`,
    permission: { ax: "Aksesibilitas", screen: "Perekaman Layar" },
    purpose: { ax: "Agar agent bisa mengklik dan mengetik.", screen: "Agar agent bisa melihat jendela tempatnya bekerja." },
    findRow: "Di macOS, nyalakan baris bernama \"claude-manager\" dengan ikon ini.",
    on: "Aktif", offState: "Mati", lost: (what) => `macOS mematikan ${what}. Nyalakan lagi.`,
    offTitle: `Matikan ${DESKTOP_NAME}?`, offBody: "Kedua izin macOS dihapus. Untuk memakainya lagi, nyalakan kedua sakelar.",
    since: (time) => `sejak ${time}`, next: "Berikutnya:", action: "Sekarang:", picture: "Gambar Mac", nothing: "Layar Mac tampil di sini saat agent bekerja.",
    first: "Gambar pertama segera muncul.", front: "Agent bekerja di jendela paling depan di Mac ini.", here: "Jendela yang sedang dikerjakan agent tampil di sini.",
    seen: (app, ago) => `Yang terakhir dilihat agent di ${app}, ${ago}`,
    window: (app, when) => `Jendela yang sedang dikerjakan agent: ${app}, ${when}`, now: "langsung",
    secondsAgo: (n) => `${n} detik lalu`, minutesAgo: (n) => `${n} menit lalu`,
    crop: (name) => `Tempatnya di layar: ${name}`,
    notDone: (name) => `Tidak dikerjakan: ${name}. Minta agent lagi kalau masih diperlukan.`,
    stoppedWho: (name, time) => `${name} dihentikan pukul ${time}.`,
    undone: (what) => `Tidak dikerjakan: ${what}.`, undoneUnnamed: "Yang ditanyakannya tidak dikerjakan.",
    stale: "Data belum yang terbaru, mencoba lagi.", old: `Perbarui claude-manager untuk memakai ${DESKTOP_NAME}.`, loading: `Memuat ${DESKTOP_NAME}`,
    note: {
      failed: "Belum berhasil. Coba lagi sebentar lagi.",
      "stop-failed": "Belum berhasil berhenti. Tekan Hentikan lagi, atau tekan Esc di Mac.",
      gone: "Pertanyaan itu sudah ditutup. Tidak ada yang perlu dilakukan.",
      card: "Sekarang klik Ya di kartu yang muncul di layar Mac ini.",
      "other-card": "Ada pertanyaan lain yang terbuka di Mac ini. Jawab dulu, lalu pilih lagi.",
    },
  },
);

/** The permission a dead switch belongs to; the status does not name it. */
export const deadPermission = (s: DesktopStatus, opened: Which | null): Which =>
  s.lost ?? (opened && !s.grants[opened] ? opened : s.grants.ax ? "screen" : "ax");

/** The states in which the sentence under the title is about the lost permission. */
export const saysLost = (state: DesktopStatus["state"]): boolean => state === "ready" || state === "working" || state === "paused";

/** What was not done. After his No it also says when the agent may ask again. */
export function notDoneLine({ name, again }: NonNullable<DesktopStatus["notDone"]>, now: number): string {
  const left = again === null ? 0 : again - now;
  return left > 0 ? SAY().saidNo(name, Math.ceil(left / 60_000)) : SAY().notDone(name);
}

/** Who Stop stopped, when, and what was therefore not done. */
export function haltedLine({ name, at, undone }: NonNullable<DesktopStatus["halted"]>): string {
  const t = SAY();
  const rest = undone === null ? "" : undone ? t.undone(undone) : t.undoneUnnamed;
  return [t.stoppedWho(name, fmtClock(new Date(at))), rest].filter(Boolean).join(" ");
}

/** The one status sentence under the title. */
export function sentence(s: DesktopStatus, opened: Which | null): string {
  const t = SAY();
  if (s.hint === "reset-failed") return t.resetFailed;
  if (s.hint === "no-service") return t.noService;
  if (s.hint === "old-row") return t.oldRow;
  if (s.hint === "dead") return t.dead(t.permission[deadPermission(s, opened)]);
  if (s.lost && saysLost(s.state)) return t.lost(t.permission[s.lost]);
  switch (s.state) {
    case "unsupported": return t.unsupported;
    case "off": return s.asks === "nothing" ? t.offQuiet : t.off;
    case "needs-grant": {
      const missing = (["ax", "screen"] as const).filter((which) => !s.grants[which]);
      return missing.length === 1 ? t.oneSwitch(t.permission[missing[0]!]) : t.needsGrant;
    }
    case "ready": return t.ready;
    case "working": {
      const agent = s.user?.name ?? "Agent";
      return s.behind ? t.workingBehind(agent, s.behind) : t.working(agent);
    }
    case "paused": return s.away ? t.away(s.away) : t.paused;
    case "asking": return s.ask ? t.waiting : t.askHidden;
    case "stopped": return t.stopped;
    case "locked": return t.locked;
  }
}

/** A name that is empty or only repeats the app's is left out, so the app is not said twice. */
const ownName = (name: string, app: string): string => (name.trim().toLowerCase() === app.trim().toLowerCase() || !name.trim() ? "" : name);

/** Without a name, "Type into" would have nothing to go into, and Indonesian "Ketik di" already ends in "di": `bare` has the word for that. */
function doingLine(verb: Act["verb"], name: string, app: string): string {
  const t = SAY();
  return t.doing((!name && t.bare[verb]) || t.verb[verb], name, app);
}

/** The open question, in the card's words (askTitle in src/server/desktop.say.ts). */
export function askLine(verb: Act["verb"], name: string, app: string, leads?: Consequence | Closes): string {
  const led = leadTitle(leads, name, app, currentLang());
  if (led) return led;
  const t = SAY();
  const shown = ownName(name, app);
  if (shown) return t.question(t.verb[verb], shown, app);
  return `${verb === "window" ? t.doing(t.closes, "", app) : doingLine(verb, "", app)}?`;
}

/** What the agent is doing now, after its place in the list it sent. */
export function actionLine({ step, ...action }: NonNullable<DesktopStatus["action"]>): string {
  return [step && SAY().step(step.n, step.of), actionWords(action)].filter(Boolean).join(" · ");
}

function actionWords({ verb, name, app }: Omit<NonNullable<DesktopStatus["action"]>, "step">): string {
  const t = SAY();
  switch (verb) {
    case "see": return t.looking(app);
    case "app": return t.opening(app);
    case "read": return t.reading(ownName(name, app), app);
    case "wait": return t.waitingFor(ownName(name, app), app);
    // Scrolling moves a window, not the element it was aimed at.
    case "scroll": return doingLine(verb, "", app);
    default: return doingLine(verb, ownName(name, app), app);
  }
}

/** Two names, then how many more wait. */
export function queueLine(names: readonly string[]): string {
  const rest = names.length - 2;
  return [names.slice(0, 2).join(", "), rest > 0 ? `+${rest}` : ""].filter(Boolean).join(" ");
}

export const agoShort = (ms: number): string => (ms < 60_000 ? SAY().secondsAgo(Math.max(0, Math.floor(ms / 1000))) : SAY().minutesAgo(Math.floor(ms / 60_000)));

export const pollMs = (s: PageStatus | null): number =>
  s && (s.choosing || s.state === "needs-grant" || s.state === "working" || s.state === "asking" || s.state === "paused") ? FAST_MS : SLOW_MS;

/** The page's state outside React: one read at a time, one request per action, and no old read over a newer answer. */
export function createDesktopStore(request: typeof call = pageRequest, install: () => Promise<void> = installService, stopWaitMs = STOP_WAIT_MS) {
  let view: DesktopView = { status: null, stale: false, old: false, pending: new Set(), opened: null, note: null, setupError: null };
  const listeners = new Set<() => void>();
  let epoch = 0;
  let reading = false;
  const set = (patch: Partial<DesktopView>) => {
    view = { ...view, ...patch };
    listeners.forEach((l) => l());
  };
  const take = (status: DesktopStatus) => {
    const keep = view.note === "card" ? status.state === "stopped" : view.note !== null && status.state === view.status?.state;
    set({ status, stale: false, old: false, note: keep ? view.note : null });
  };

  async function refresh(): Promise<void> {
    if (reading || view.pending.size) return;
    reading = true;
    const at = epoch;
    try {
      const status = await request<DesktopStatus>("GET", BASE);
      if (at === epoch) take(status);
    } catch (e) {
      const old = e instanceof ManagersApiError && e.status === HTTP_NOT_FOUND;
      console.warn(`desktop status read failed: ${e instanceof Error ? e.message : String(e)}`);
      if (at === epoch) set(old ? { old } : { stale: true });
    } finally {
      reading = false;
    }
  }

  async function setUp(): Promise<void> {
    set({ pending: new Set(view.pending).add("setup"), note: null, setupError: null });
    let setupError: string | null = null;
    try {
      await install();
    } catch (e) {
      console.warn(`desktop service install failed: ${e instanceof Error ? e.message : String(e)}`);
      setupError = serviceError("install", e);
    }
    epoch++;
    const pending = new Set(view.pending);
    pending.delete("setup");
    set({ pending, setupError });
    await refresh();
  }

  async function run(action: DesktopAction, body: Parameters<Run>[1] = undefined): Promise<void> {
    if (view.pending.has(action)) return;
    if (action === "setup") return setUp();
    epoch++;
    set({
      pending: new Set(view.pending).add(action),
      note: null,
      setupError: null,
      ...(body && "which" in body && { opened: body.which }),
    });
    let note: DesktopView["note"] = null;
    let answer: Partial<DesktopStatus> | null = null;
    const send = (signal?: AbortSignal) => request<Partial<DesktopStatus>>("POST", `${BASE}/${action}`, body ?? {}, signal);
    try {
      answer = await (action === "stop" ? within(stopWaitMs, send) : send());
    } catch (e) {
      const conflict = e instanceof ManagersApiError && e.status === HTTP_CONFLICT;
      console.warn(`desktop ${action} failed: ${e instanceof Error ? e.message : String(e)}`);
      // A 409 on enable is told by the status's own hint.
      note = action === "stop" ? "stop-failed" : conflict && action === "answer" ? "gone" : conflict && action === "enable" ? null : conflict && action === "choose" && e.code === "question-open" ? "other-card" : "failed";
    }
    epoch++;
    const pending = new Set(view.pending);
    pending.delete(action);
    // A Stop without an answer says so before the read, which may hang like it did.
    set({ pending, ...(note === "stop-failed" && { note }) });
    if (note === "stop-failed") return refresh();
    if (answer?.state) take(answer as DesktopStatus);
    else {
      // `allow` on this Mac answers `{card:true}`, not a status. So does `choose`: its line comes with the status (`choosing`).
      if (answer && action !== "choose") note = "card";
      await refresh();
    }
    if (note) set({ note });
  }

  return {
    get: () => view,
    subscribe: (l: () => void) => (listeners.add(l), () => void listeners.delete(l)),
    refresh,
    run,
  };
}

/** The status, read while the tab is visible, and the actions. */
export function useDesktop(): { view: DesktopView; run: Run } {
  const [store] = useState(() => createDesktopStore());
  const view = useSyncExternalStore(store.subscribe, store.get, store.get);
  const ms = pollMs(view.status);
  useEffect(() => void store.refresh(), [store]);
  useEffect(() => startVisiblePoll(store.refresh, ms), [store, ms]);
  return { view, run: (action, body) => void store.run(action, body) };
}
