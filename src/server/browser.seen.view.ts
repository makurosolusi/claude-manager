import { constants } from "node:fs";
import { open } from "node:fs/promises";
import { isAbsolute, join } from "node:path";
import { debugPortOf, localOnly, readSeen, userDataDirOf, type SeenBrowser } from "../browser/browser.seen.ts";
import { processCommandOf } from "../system/proc.info.ts";
import { CDP_MAX_MESSAGE_BYTES } from "./browser.cdp.ts";
import type { StreamTab, Upstream, UpstreamEvents } from "./browser.frames.ts";

// The read-only live view of a browser we only detected (T-501): a Chrome started with --remote-debugging-port on this
// machine. It reads /json/version and /json/list on 127.0.0.1:<port>, attaches to the active page and streams small
// screencast frames, only while someone watches. Only the CDP methods in SEEN_CDP_METHODS are ever sent: no input, no
// navigation, no script, nothing that changes the page. Pipe, juggler and inspector browsers have no port to attach to.

/** The only CDP methods the seen view may send; anything else is refused before it leaves this file. */
export const SEEN_CDP_METHODS: readonly string[] = ["Page.startScreencast", "Page.stopScreencast", "Page.screencastFrameAck"];
/** Longest wait for the HTTP list and the page socket. */
export const SEEN_OPEN_MS = 5000;
/** At most one frame this often (a thumbnail; the next frame is acked only after this). */
export const SEEN_FRAME_MS = 1000;
/** How often the page title and URL are read again. */
export const SEEN_LIST_MS = 2000;
/** The screencast size: a thumbnail. */
const SCREENCAST = { format: "jpeg", quality: 50, maxWidth: 480, maxHeight: 300 } as const;
const LOOPBACK = "127.0.0.1";
const TARGET_ID_RE = /^[\w-]{1,128}$/;
const TEXT_MAX = 2000;
/** Chrome's DevToolsActivePort is two short lines; anything bigger is not it. */
const ACTIVE_PORT_MAX_BYTES = 1024;
/** Longest wait for `lsof`. */
const LSOF_MS = 3000;

export interface SeenViewDeps {
  readSeen(): SeenBrowser[];
  commandOf(pid: number): string | null;
  /** True when process `pid` itself listens on 127.0.0.1:`port`, or on every address at `port`. */
  listensOn(pid: number, port: number): Promise<boolean>;
  fetch(url: string, init: { signal: AbortSignal }): Promise<Response>;
}

async function listensOn(pid: number, port: number): Promise<boolean> {
  try {
    const proc = Bun.spawn(["lsof", "-nP", "-a", "-p", String(pid), `-iTCP:${port}`, "-sTCP:LISTEN", "-Fn"], { env: { PATH: process.env.PATH ?? "/usr/bin:/bin", LC_ALL: "C" }, stdout: "pipe", stderr: "ignore", timeout: LSOF_MS });
    const out = await new Response(proc.stdout).text();
    await proc.exited; // lsof exits 1 when nothing matches: the output says it
    return out.split("\n").some((line) => line === `n${LOOPBACK}:${port}` || line === `n*:${port}`);
  } catch (err) {
    throw new Error(`cannot check which process listens on port ${port} (pid ${pid}): ${(err as Error).message}`);
  }
}
export const realSeenViewDeps: SeenViewDeps = { readSeen, commandOf: (pid) => processCommandOf(pid), listensOn, fetch: (url, init) => fetch(url, init) };

/** The port Chrome wrote into its profile's DevToolsActivePort: a small regular file (no symlink) whose first line is 1-65535. */
async function activePortOf(dir: string): Promise<number> {
  const path = join(dir, "DevToolsActivePort");
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK).catch((err: Error) => {
    throw new Error(`cannot open ${path}: ${err.message}`);
  });
  try {
    const stat = await file.stat();
    if (!stat.isFile() || stat.size > ACTIVE_PORT_MAX_BYTES) throw new Error(`${path} is not a small regular file`);
    const first = (await file.readFile("utf8")).split("\n")[0]!.trim();
    const port = /^\d{1,5}$/.test(first) ? Number(first) : 0;
    if (port < 1 || port > 65535) throw new Error(`${path} does not start with a port number`);
    return port;
  } finally {
    await file.close();
  }
}

/** One CDP command as JSON, only for an allowed method; throws for any other (input, navigation, script, close…). */
export function seenCdpMessage(id: number, method: string, params: object = {}, sessionId?: string): string {
  if (!SEEN_CDP_METHODS.includes(method)) throw new Error(`the live view of a detected browser may not send ${method}`);
  return JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) });
}

/**
 * The port of detected browser `id` to reach on 127.0.0.1, checked now: it must be a Chrome with a debugging port,
 * and the recorded pid must still run the recorded command with that same port. When Chrome picked the port itself (read
 * from the profile folder) or opened it beyond this machine, it is believed only if that pid is the one listening on it.
 * Throws the reason otherwise.
 */
export async function seenPort(id: string, deps: Pick<SeenViewDeps, "readSeen" | "commandOf" | "listensOn"> = realSeenViewDeps): Promise<number> {
  const rec = deps.readSeen().find((s) => s.id === id);
  if (!rec) throw new Error(`no detected browser ${id}`);
  if (rec.kind !== "chrome-debug-port") throw new Error(`live view isn't possible for ${id}: it was started without a debugging port`);
  const named = debugPortOf(rec.command);
  if (named === null || (named !== 0 && named !== rec.port)) throw new Error(`live view isn't possible for ${id}: it names no usable debugging port`);
  const now = deps.commandOf(rec.pid);
  if (now === null || !now.startsWith(rec.command) || debugPortOf(now) !== named) throw new Error(`${id} is no longer the browser that was detected`);
  if (named !== 0 && localOnly(now)) return named;
  const port = named || (await ownPortOf(id, now));
  if (!(await deps.listensOn(rec.pid, port))) throw new Error(`live view of ${id} refused: pid ${rec.pid} is not the one listening on port ${port}`);
  return port;
}

/** The port a browser that picked its own wrote into the profile folder its command names. */
async function ownPortOf(id: string, command: string): Promise<number> {
  const dir = userDataDirOf(command);
  if (!dir || !isAbsolute(dir)) throw new Error(`live view isn't possible for ${id}: it names no profile folder to read its port from`);
  return activePortOf(dir);
}

interface JsonTarget { id?: unknown; type?: unknown; title?: unknown; url?: unknown }
const text = (v: unknown) => (typeof v === "string" ? v.slice(0, TEXT_MAX) : "");

async function getJson(deps: SeenViewDeps, port: number, path: string, openMs: number): Promise<unknown> {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), openMs);
  try {
    const res = await deps.fetch(`http://${LOOPBACK}:${port}${path}`, { signal: ctl.signal });
    if (!res.ok) throw new Error(`${path} answered ${res.status}`);
    return await res.json();
  } catch (err) {
    throw new Error(`cannot read ${path} of the detected browser: ${(err as Error).message}`);
  } finally {
    clearTimeout(timer);
  }
}

/** The page targets of /json/list; Chrome lists the most recently active first, so the first one is the active tab. */
export function pagesOf(list: unknown): StreamTab[] {
  if (!Array.isArray(list)) return [];
  return (list as JsonTarget[])
    .filter((t) => t && t.type === "page" && typeof t.id === "string" && TARGET_ID_RE.test(t.id))
    .map((t, i) => ({ id: t.id as string, title: text(t.title), url: text(t.url), active: i === 0 }));
}

/** The pages of the browser and the active one's URL, as the stream's `tabs` state. */
const stateOf = (tabs: StreamTab[]) => ({ tabs, url: tabs.find((t) => t.active)?.url ?? "" });

/** Opens the read-only view of detected browser `id`: frames and page state out; input is refused, rate is fixed. */
export async function openSeenUpstream(id: string, on: UpstreamEvents, o: { openMs?: number; frameMs?: number; listMs?: number; deps?: SeenViewDeps } = {}): Promise<Upstream> {
  const deps = o.deps ?? realSeenViewDeps;
  const openMs = o.openMs ?? SEEN_OPEN_MS;
  const port = await seenPort(id, deps);
  await getJson(deps, port, "/json/version", openMs);
  const tabs = pagesOf(await getJson(deps, port, "/json/list", openMs));
  const page = tabs.find((t) => t.active);
  if (!page) throw new Error(`the detected browser ${id} has no open page`);
  // The page address is built here from the checked port and id, never taken from the browser's answer.
  const ws = new WebSocket(`ws://${LOOPBACK}:${port}/devtools/page/${page.id}`);
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => (ws.close(), reject(new Error(`the page of ${id} did not open within ${openMs} ms`))), openMs);
    ws.onopen = () => (clearTimeout(timer), resolve());
    ws.onerror = () => (clearTimeout(timer), reject(new Error(`cannot connect to the page of ${id}`)));
  });
  return wireSeen(id, port, ws, on, deps, tabs, { frameMs: o.frameMs ?? SEEN_FRAME_MS, listMs: o.listMs ?? SEEN_LIST_MS, openMs });
}

function wireSeen(id: string, port: number, ws: WebSocket, on: UpstreamEvents, deps: SeenViewDeps, tabs: StreamTab[], t: { frameMs: number; listMs: number; openMs: number }): Upstream {
  let nextId = 1;
  let stopped = false;
  let lastFrame = 0;
  let ackTimer: ReturnType<typeof setTimeout> | null = null;
  // The first page state goes out with the first frame: the caller takes events only once this upstream is returned.
  let lastList = "";
  const showTabs = (next: StreamTab[]) => {
    const key = JSON.stringify(next);
    if (stopped || key === lastList) return;
    lastList = key;
    on.state(stateOf(next));
  };
  const call = (method: string, params: object = {}) => ws.readyState === WebSocket.OPEN && ws.send(seenCdpMessage(nextId++, method, params));
  const end = (why: string) => {
    if (stopped) return;
    stop();
    on.ended(why);
  };
  ws.onmessage = (e) => {
    const raw = String(e.data);
    if (raw.length > CDP_MAX_MESSAGE_BYTES) return end(`the page of ${id} sent a message that is too large`);
    let m: { method?: string; params?: { data?: unknown; sessionId?: unknown; metadata?: { deviceWidth?: unknown; deviceHeight?: unknown } } };
    try {
      m = JSON.parse(raw);
    } catch {
      return console.warn(`dashboard: the page of ${id} sent a message that is not JSON; ignored`);
    }
    if (m.method !== "Page.screencastFrame" || typeof m.params?.data !== "string" || typeof m.params.sessionId !== "number") return;
    const md = m.params.metadata;
    if (!lastList) showTabs(tabs);
    on.frame({ data: m.params.data, w: Number(md?.deviceWidth) || SCREENCAST.maxWidth, h: Number(md?.deviceHeight) || SCREENCAST.maxHeight, seq: null });
    // Ack late enough that the next frame comes no sooner than frameMs after this one.
    const ackFor = m.params.sessionId;
    const wait = Math.max(0, lastFrame + t.frameMs - Date.now());
    lastFrame = Date.now() + wait;
    ackTimer = setTimeout(() => call("Page.screencastFrameAck", { sessionId: ackFor }), wait);
  };
  ws.onclose = (e) => end(`the page of ${id} closed (${e.code})`);
  call("Page.startScreencast", SCREENCAST);
  // Title and URL follow the page: /json/list is read again while someone watches.
  const listTimer = setInterval(() => {
    getJson(deps, port, "/json/list", t.openMs)
      .then((list) => showTabs(pagesOf(list)))
      .catch((err: Error) => console.warn(`dashboard: live view of ${id}: ${err.message}`));
  }, t.listMs);
  function stop() {
    stopped = true;
    clearInterval(listTimer);
    if (ackTimer) clearTimeout(ackTimer);
    ws.onclose = null;
    if (ws.readyState === WebSocket.OPEN) call("Page.stopScreencast");
    ws.close();
  }
  return {
    send: () => false, // read-only: no input ever reaches a detected browser
    ack: () => {}, // frames are paced here (the screencast ack above), not by the viewers
    setFps: () => {},
    async stop() {
      stop();
    },
  };
}
