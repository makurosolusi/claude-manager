import { flushSync } from "react-dom";
import { resetSession } from "../src/web/lib/api.write.ts";
import { SLOW_MS } from "../src/web/lib/media.link.ts";

// A page whose <audio> and <video> elements play nothing but do what a browser's do, and a server that hands out links. Call after installTinyDom().

/** How long "nothing new for 8 s" takes here. */
export const SLOW_HERE_MS = 40;

type Listener = (event?: object) => void;
export interface FakeMedia {
  nodeName: string;
  currentTime: number; duration: number; paused: boolean; volume: number; muted: boolean;
  playbackRate: number; defaultPlaybackRate: number; preservesPitch: boolean;
  error: { message: string } | null;
  getAttribute(k: string): string | null;
  hasAttribute(k: string): boolean;
  emit(name: string): void;
  /** The first data arrives: its length is known and it sounds. */
  data(length: number): void;
  /** It has played to second `s`. */
  tick(s: number): void;
  /** It played to its end. */
  end(): void;
  /** Its link ran out, or the file can't be played. */
  breaks(): void;
}

export interface FakePage {
  /** Every media element made, oldest first. */
  made: FakeMedia[];
  /** The paths a link was asked for, and all other addresses asked. */
  links: string[];
  asked: string[];
  /** Paths that are gone; the status of every other link request; the next `play()` is refused. */
  gone: Set<string>;
  status: number;
  refuse: boolean;
  restore: () => void;
}

export function fakeMediaPage(): FakePage {
  const make = document.createElement.bind(document);
  const { fetch: realFetch, setTimeout: realTimeout } = globalThis;
  const page: FakePage = {
    made: [], links: [], asked: [], gone: new Set(), status: 200, refuse: false,
    restore: () => { document.createElement = make; Object.assign(globalThis, { fetch: realFetch, setTimeout: realTimeout }); resetSession(); },
  };
  const media = (name: string) => {
    const el = make(name) as unknown as FakeMedia & { removeAttribute(k: string): void };
    const heard = new Map<string, Set<Listener>>();
    const own = {
      currentTime: 0, duration: NaN, paused: true, volume: 1, muted: false, playbackRate: 1, defaultPlaybackRate: 1, preservesPitch: false, error: null,
      addEventListener: (type: string, fn: Listener) => { heard.set(type, (heard.get(type) ?? new Set()).add(fn)); },
      removeEventListener: (type: string, fn: Listener) => { heard.get(type)?.delete(fn); },
      emit: (type: string) => { for (const fn of heard.get(type) ?? []) fn({ type, target: el, timeStamp: 1 }); flushSync(() => {}); }, // React listens too, and wants an event
      load: () => Object.assign(el, { currentTime: 0, duration: NaN, paused: true, playbackRate: el.defaultPlaybackRate, error: null }),
      pause: () => { if (!el.paused) { el.paused = true; queueMicrotask(() => el.emit("pause")); } },
      play: async () => {
        if (page.refuse) { page.refuse = false; throw Object.assign(new Error("press first"), { name: "NotAllowedError" }); }
        el.paused = false;
        el.emit("play");
      },
      data: (length: number) => { el.duration = length; el.emit("loadedmetadata"); el.emit("progress"); el.emit("playing"); },
      tick: (s: number) => { el.currentTime = s; el.emit("timeupdate"); },
      end: () => { el.currentTime = el.duration; el.paused = true; for (const e of ["timeupdate", "pause", "ended"]) el.emit(e); },
      breaks: () => { el.error = { message: "no data" }; el.emit("error"); },
    };
    Object.assign(el, own);
    page.made.push(el);
    return el;
  };
  document.createElement = ((name: string) => (name === "audio" || name === "video" ? media(name) : make(name))) as typeof document.createElement;
  resetSession();
  const answer = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const url = new URL(String(input), "http://localhost");
    if (url.pathname === "/api/session") return Response.json({ token: "t", write: true });
    if (url.pathname !== "/api/files/media") {
      const path = url.searchParams.get("path")!;
      page.asked.push(path);
      return page.gone.has(path) ? new Response("missing", { status: 404 }) : new Response("bytes");
    }
    const { path } = JSON.parse(String(init!.body)) as { path: string };
    page.links.push(path);
    if (page.gone.has(path)) return Response.json({ error: "missing" }, { status: 404 });
    return page.status === 200 ? Response.json({ url: `/api/files/media/${page.links.length}`, type: "x", size: 1 }) : Response.json({ error: "no" }, { status: page.status });
  };
  const soon = (fn: Listener, ms?: number, ...rest: unknown[]) => realTimeout(fn, ms === SLOW_MS ? SLOW_HERE_MS : ms, ...rest);
  Object.assign(globalThis, { fetch: answer, setTimeout: Object.assign(soon, realTimeout) });
  return page;
}

type Node = { childNodes: Node[]; nodeName: string; textContent: string; getAttribute?: (k: string) => string | null };
/** Every element called `name` in the box. */
export const allIn = (box: unknown, name: string): Node[] => { const n = box as Node; return [...(n.nodeName === name ? [n] : []), ...n.childNodes.flatMap((c) => allIn(c, name))]; };
/** The element with this name for a screen reader. */
export const named = (box: unknown, label: string): Node => {
  const look = (n: Node): Node | undefined => (n.getAttribute?.("aria-label") === label ? n : n.childNodes.map(look).find(Boolean));
  const found = look(box as Node);
  if (!found) throw new Error(`nothing is called "${label}"`);
  return found;
};
/** The handlers React keeps on an element. */
export const propsOf = (n: unknown) => Object.entries(n as object).find(([k]) => k.startsWith("__reactProps$"))![1] as Record<string, unknown> & { onClick: (e: object) => void; onChange: (e: object) => void; onKeyDown: (e: object) => void };
export const settle = async () => { for (let i = 0; i < 6; i++) await Bun.sleep(1); flushSync(() => {}); };
