import { basename } from "node:path";
import { HostDownError, hostStream } from "../host/host.client.ts";
import type { TunnelView } from "../nodes/nodes.view.types.ts";
import type { OutsideAction } from "../shortcuts/shortcuts.defaults.ts";
import type { KeysEvent, KeysLine, KeySign, OutsideRules } from "./keys.types.ts";
import { MANAGERS_WS_PATH } from "./managers.api.ts";
import type { LinkFrame } from "./managers.types.ts";
import { bestFirst, NEVER, openInBrowser, type Outside, type PageFacts, REOPEN_MS, signText } from "./voice.outside.ts";

// This computer's voice keys, for its own dashboard and for the ones its browser has open through a tunnel
// (docs/plans/voice-shortcuts-outside-t2496.md, P6). Here is decided which dashboard a press goes to; that dashboard picks the page.
// The other side: voice.outside.linked.ts.

const RETRY_MIN_MS = 5000;
const RETRY_MAX_MS = 60_000;
/** For the session, and again from there to `ready`. */
const READY_MS = 5000;
/** An event with no answer for this long: the line is dead. */
const EVENT_MS = 2000;
/** A browser keeps its connection for a while after the page is closed. */
const BROWSER_MS = 30_000;
const LSOF_MS = 5000;
const IOREG_MS = 5000;

export type LinkSocket = Pick<WebSocket, "onopen" | "onmessage" | "onclose" | "send" | "close">;

export interface LinksDeps {
  /** The rules for this computer's own dashboard. */
  own: Pick<Outside, "attach" | "event" | "busy" | "pages">;
  stream: typeof hostStream;
  fetch: (url: string, init: RequestInit) => Promise<Response>;
  socket: (url: string, headers: Record<string, string>) => LinkSocket;
  /** Whether a browser on this computer is connected to that port. */
  browser: (port: number) => Promise<boolean>;
  /** An id of this computer that no other one has and that stays the same after a restart. */
  computer: () => Promise<string>;
  openDashboard: (port: number) => void;
  now: () => number;
  /** Runs `fn` after `ms`; returns what cancels it. */
  later: (fn: () => void, ms: number) => () => void;
  log: (line: string) => void;
}

/** Whether lsof's answer (`-Fpcn`) names a process connected to `port` that is not claude-manager: the host asks through the tunnel too. */
export function browserIn(out: string, port: number, me = { pid: process.pid, name: basename(process.execPath) }): boolean {
  let mine = false;
  for (const line of out.split("\n")) {
    const value = line.slice(1);
    if (line[0] === "p") mine = Number(value) === me.pid;
    else if (line[0] === "c") mine ||= value === me.name;
    else if (line[0] === "n" && !mine && value.includes("->") && value.endsWith(`:${port}`)) return true;
  }
  return false;
}

async function browserOn(port: number): Promise<boolean> {
  const proc = Bun.spawn(["/usr/sbin/lsof", "-nP", `-iTCP:${port}`, "-sTCP:ESTABLISHED", "+c", "0", "-Fpcn"], { stdin: "ignore", stdout: "pipe", stderr: "ignore", timeout: LSOF_MS });
  const out = await new Response(proc.stdout).text();
  await proc.exited;
  if (proc.signalCode) throw new Error(`lsof for port ${port} was ended by ${proc.signalCode}`);
  return browserIn(out, port); // it also exits with 1 when nothing is connected
}

/** This Mac's lasting id from ioreg's answer; null when it names none. Only a hash: the hardware's own id is told to nobody. */
export function computerIn(out: string): string | null {
  const uuid = /"IOPlatformUUID" = "([\dA-F-]{36})"/i.exec(out)?.[1];
  return uuid ? new Bun.CryptoHasher("sha256").update(`claude-manager voice link ${uuid}`).digest("hex").slice(0, 32) : null;
}

/** From the hardware, not from a file: a copied or restored Mac has another one. */
async function computerId(): Promise<string> {
  const proc = Bun.spawn(["/usr/sbin/ioreg", "-rd1", "-c", "IOPlatformExpertDevice"], { stdin: "ignore", stdout: "pipe", stderr: "ignore", timeout: IOREG_MS });
  const id = computerIn(await new Response(proc.stdout).text());
  const code = await proc.exited;
  if (!id) throw new Error(`ioreg named no id (${proc.signalCode ?? `exit ${code}`})`); // never its output, which holds the hardware's ids
  return id;
}

const defaults = {
  stream: hostStream,
  fetch: (url, init) => fetch(url, init),
  socket: (url, headers) => new WebSocket(url, { headers } as unknown as string[]),
  browser: browserOn,
  computer: computerId,
  openDashboard: openInBrowser,
  now: () => performance.now(),
  later: (fn, ms) => { const h = setTimeout(fn, ms); return () => clearTimeout(h); },
  log: (line) => console.warn(line),
} satisfies Omit<LinksDeps, "own">;

/** One dashboard a press can go to. */
interface Side {
  busy(): boolean;
  pages(): PageFacts[];
  event(ev: KeysEvent): void;
  /** Opens it in the browser. */
  open(): void;
}

interface Told { sign(link: Side, sign: KeySign): void; open(link: Side): void; ready(link: Side): void; gone(link: Side): void }

const text = (err: unknown) => (err instanceof Error ? err.message : String(err));
const count = (v: unknown): v is number => Number.isSafeInteger(v) && (v as number) >= 0;
const KINDS: unknown[] = ["on", "note", "off"] satisfies KeySign["kind"][];

function frameOf(raw: unknown): Record<string, unknown> {
  try {
    return Object(JSON.parse(String(raw)));
  } catch {
    return {}; // not JSON: ignored like any other frame that is not well formed
  }
}

function pagesOf(v: unknown, now: number): PageFacts[] | null {
  if (!Array.isArray(v)) return null;
  const pages = v.map((x): PageFacts | null => {
    const p = Object(x) as Record<string, unknown>;
    const ago = p.ago === null || (typeof p.ago === "number" && p.ago >= 0) ? p.ago : undefined;
    return typeof p.mic === "boolean" && typeof p.talk === "boolean" && ago !== undefined ? { mic: p.mic, talk: p.talk, inputAt: ago === null ? NEVER : now - ago } : null;
  });
  return pages.every((p) => p !== null) ? pages : null;
}

/** The line to the dashboard behind one tunnel, made again when it breaks. `log`: says each kind of failure once. */
function createLink(d: LinksDeps, id: () => Promise<string>, port: number, told: Told, log: (kind: string, why: string) => void) {
  const base = `http://127.0.0.1:${port}`;
  let closed = false;
  let sock: LinkSocket | null = null;
  let turn = 0; // of the try that counts
  let readyAt: number | null = null;
  let pause = RETRY_MIN_MS;
  let sent = 0, seen = 0, pressed = 0; // the last event sent, the last one answered, the last press
  let busy = false;
  let pages: PageFacts[] = [];
  let tabs: number | null = null;
  let asking = false;
  let retry: (() => void) | null = null;
  let limit: (() => void) | null = null; // on `ready`, then on the answer to an event
  let ask: (() => void) | null = null;

  const say = (frame: LinkFrame) => sock?.send(JSON.stringify(frame));

  /** This try is over. */
  function end(kind?: string, why = "") {
    const [old, since] = [sock, readyAt];
    turn++;
    retry?.();
    limit?.();
    ask?.();
    retry = limit = ask = sock = readyAt = tabs = null;
    sent = seen = pressed = 0;
    busy = false;
    pages = [];
    old?.close();
    if (since !== null) told.gone(link);
    if (closed || !kind) return;
    log(kind, why);
    if (since !== null && d.now() - since > RETRY_MAX_MS) pause = RETRY_MIN_MS;
    retry = d.later(() => void connect(), pause);
    pause = Math.min(pause * 2, RETRY_MAX_MS);
  }

  /** The token to write there; null for a dashboard that takes no keys: an older version or a read-only one. */
  async function tokenOf(): Promise<string | null> {
    const res = await d.fetch(`${base}/api/session`, { redirect: "error", signal: AbortSignal.timeout(READY_MS) });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const s = Object(await res.json().catch(() => { throw new Error("the answer is not JSON"); })) as Record<string, unknown>; // the parser's words could hold the token
    return s.links === true && typeof s.token === "string" ? s.token : null;
  }

  async function connect() {
    const mine = ++turn;
    retry = null;
    let token: string | null;
    try {
      token = await tokenOf();
    } catch (err) {
      if (mine === turn) end("session", `read ${base}/api/session: ${text(err)}`);
      return;
    }
    if (mine !== turn) return;
    if (token === null) { // no keys taken there; it can be updated while the tunnel stays up
      retry = d.later(() => void connect(), RETRY_MAX_MS);
      return;
    }
    const page = await id();
    if (mine !== turn) return;
    const hello = JSON.stringify({ type: "hello", token, page });
    const s = d.socket(`ws://127.0.0.1:${port}${MANAGERS_WS_PATH}?link=keys`, { host: `127.0.0.1:${port}`, origin: base });
    sock = s;
    limit = d.later(() => end("ready", "no answer to the sign-in"), READY_MS);
    s.onopen = () => { if (sock === s) s.send(hello); };
    s.onmessage = (e) => { if (sock === s) onFrame(frameOf(e.data)); };
    s.onclose = (e) => { if (sock === s) end(readyAt === null ? "refused" : "closed", `the connection closed (${e.code})`); };
  }

  function onFrame(f: Record<string, unknown>) {
    if (f.type === "ready" && readyAt === null) {
      limit?.();
      limit = null;
      readyAt = d.now();
      return told.ready(link);
    }
    if (f.type !== "vlink" || readyAt === null) return;
    if (f.open === true) return told.open(link);
    if (f.sign !== undefined) {
      const sign = Object(f.sign) as Record<string, unknown>;
      if (KINDS.includes(sign.kind) && (sign.text === undefined || typeof sign.text === "string")) told.sign(link, { kind: sign.kind as KeySign["kind"], text: signText(sign.text) });
      return;
    }
    const next = pagesOf(f.pages, d.now());
    if (!next || !count(f.n) || f.n > sent || !count(f.tabs) || typeof f.busy !== "boolean") return;
    pages = next;
    busy = f.busy || f.n < pressed; // it does not know of the last press yet
    if (f.n > seen) {
      seen = f.n;
      limit?.();
      limit = null;
      if (seen < sent) wait();
    }
    if (f.tabs === tabs) return;
    tabs = f.tabs;
    void askBrowser();
  }

  const wait = () => { limit ??= d.later(() => end("silent", "no answer to a voice key"), EVENT_MS); };

  /** Tells whether a browser here is at this port. Asked again when pages came or went meanwhile: the answer may be about another one. */
  async function askBrowser() {
    if (asking) return;
    asking = true;
    ask?.();
    ask = null;
    const point = () => `${turn}:${tabs}`;
    for (let asked = ""; sock && tabs !== null && asked !== point(); ) {
      asked = point();
      const browser = await d.browser(port).catch((err: unknown) => {
        log("browser", `look for a browser on port ${port}: ${text(err)}`);
        return null; // not known: no key may go to a page there, of this computer or of another one
      });
      if (asked === point()) say({ type: "vlink", browser, tabs });
    }
    asking = false;
    if (sock) ask = d.later(() => void askBrowser(), BROWSER_MS);
  }

  const link = {
    ready: () => readyAt !== null,
    busy: () => busy,
    pages: () => pages,
    event(ev: KeysEvent) {
      if (readyAt === null) return;
      sent++;
      if (ev.ev === "key" && ev.down) {
        pressed = sent;
        busy = true;
      }
      wait();
      say({ type: "vlink", n: sent, ev });
    },
    open: () => d.openDashboard(port),
    close() {
      closed = true;
      end();
    },
  };
  void connect();
  return link;
}

/** The rules for this computer's key listener. With no tunnel, everything goes to `own` as if this were not here. */
export function createLinks(deps: Partial<LinksDeps> & Pick<LinksDeps, "own">): OutsideRules {
  const d: LinksDeps = { ...defaults, ...deps };
  const links = new Map<string, ReturnType<typeof createLink>>();
  const logged = new Set<string>();
  let line: KeysLine | null = null;
  let locked = false;
  let shown = false; // the listener says a sign shows
  let held: Side | null = null; // where the dictate key that is still down was sent
  let openedAt = -Infinity;
  let unfollow: (() => void) | null = null;

  const own: Side = { busy: () => d.own.busy(), pages: () => d.own.pages(), event: (ev) => d.own.event(ev), open: () => d.own.event({ ev: "open" }) };
  let target: Side = own; // got the last press: only it may show a sign

  const logOnce = (key: string, why: string) => {
    if (logged.has(key)) return;
    logged.add(key);
    d.log(`voice keys: ${why}`);
  };

  let asked: Promise<string> | null = null;
  /** Of this computer's lines: a dashboard knows by it whose open pages they are, also after a restart here or a line that died unnoticed. */
  const id = () => (asked ??= d.computer().catch((err: unknown) => {
    logOnce("computer", `read this computer's id: ${text(err)}`);
    return crypto.randomUUID(); // for this run
  }));

  function show(sign: KeySign) {
    if (sign.kind === "off") shown = false; // ahead of the listener, so its late "gone" is not taken for the next sign's
    line?.sign(sign);
  }
  /** The next sign is `to`'s. The other one is told that its own is gone, so an old note of it ends nothing. */
  function aim(to: Side) {
    if (to === target) return;
    target.event({ ev: "sign", on: false });
    target = to;
    to.event({ ev: "sign", on: shown });
  }

  const told: Told = {
    sign: (link, sign) => { if (link === target && !locked) show(sign); },
    open(link) {
      if (link !== target || locked || d.now() - openedAt < REOPEN_MS) return;
      openedAt = d.now();
      link.open();
    },
    ready: (link) => { if (locked) link.event({ ev: "locked", locked }); },
    gone(link) {
      if (held === link) held = null;
      if (target !== link) return;
      target = own;
      show({ kind: "off" });
    },
  };

  /** A press goes where an earlier one still runs, else to the best page of all; with no page anywhere this computer's dashboard opens. */
  function pick(action: OutsideAction): Side {
    const sides: Side[] = [own, ...[...links.values()].filter((l) => l.ready())];
    const busy = target.busy() ? target : sides.find((s) => s.busy());
    if (busy) return busy;
    const best = bestFirst(action);
    return sides.flatMap((side) => side.pages().map((p) => ({ side, ...p }))).sort(best)[0]?.side ?? own;
  }

  function key(ev: Extract<KeysEvent, { ev: "key" }>) {
    if (locked) return;
    if (!ev.down) {
      if (ev.id !== "dictate") return;
      held?.event(ev);
      held = null;
      return;
    }
    const to = pick(ev.id);
    aim(to);
    if (ev.id === "dictate") held = to;
    to.event(ev);
  }

  function lock(on: boolean) {
    locked = on;
    for (const side of [own, ...links.values()]) side.event({ ev: "locked", locked });
    if (!on) return;
    held = null;
    if (target !== own) show({ kind: "off" });
  }

  /** One line for each tunnel that is connected. */
  function sync(tunnels: TunnelView[]) {
    const now = new Map(tunnels.filter((t) => t.state === "connected").map((t) => [`${t.name}:${t.localPort}:${t.remotePort}`, t]));
    for (const [key, link] of [...links]) {
      if (now.has(key)) continue;
      links.delete(key);
      link.close();
    }
    for (const [key, t] of now) {
      if (!links.has(key)) links.set(key, createLink(d, id, t.localPort, told, (kind, why) => logOnce(`${key} ${kind}`, `${t.name}: ${why}`)));
    }
  }

  /** Follows the host's tunnels, also after it was stopped and started again. */
  function follow() {
    let pause = RETRY_MIN_MS;
    let cancel: (() => void) | null = null;
    let off = false;
    const start = () => {
      let over = false;
      let stop: (() => void) | null = null;
      const end = (err?: Error) => {
        if (over || off) return;
        over = true;
        stop?.();
        sync([]);
        if (err && !(err instanceof HostDownError)) logOnce("tunnels", `follow the tunnels: ${err.message}`);
        cancel = d.later(start, pause);
        pause = Math.min(pause * 2, RETRY_MAX_MS);
      };
      stop = d.stream({ verb: "remotes.subscribe", args: {} }, {
        onEvent(e) {
          if (over || off || e.type !== "remotes") return;
          pause = RETRY_MIN_MS;
          sync(e.remotes);
        },
        onError: end,
        onClose: () => end(),
      });
      if (over) stop();
      else cancel = stop;
    };
    start();
    return () => {
      off = true;
      cancel?.();
    };
  }

  return {
    attach(next) {
      unfollow?.();
      unfollow = null;
      sync([]);
      d.own.attach(next && { sign: (sign) => { if (target === own) show(sign); } });
      line = next;
      locked = shown = false;
      held = null;
      if (next) unfollow = follow();
    },
    event(ev) {
      if (ev.ev === "key") return key(ev);
      if (ev.ev === "locked") return lock(ev.locked);
      if (ev.ev === "taken") return own.event(ev);
      if (ev.ev === "open") return target === own ? own.open() : told.open(target);
      if (ev.ev === "sign") shown = ev.on;
      target.event(ev);
    },
  };
}
