import { OUTSIDE_ACTIONS } from "../shortcuts/shortcuts.defaults.ts";
import type { KeysEvent } from "./keys.types.ts";
import type { TermWs as Ws } from "./managers.term.ts";
import type { VoiceFrame } from "./managers.types.ts";
import { createOutside, NEVER, type Outside, type OutsideDeps } from "./voice.outside.ts";

// The laptops that send their voice keys here, for the pages they have open through their tunnel (docs/plans/voice-shortcuts-outside-t2496.md,
// P6). Each gets the rules of a listener of its own, which see only the pages on its port. The laptop's side: voice.outside.links.ts.

const PAGE_ID = /^[\w-]{1,64}$/;

export type LinkedDeps = Pick<OutsideDeps, "sockets" | "port" | "send" | "page" | "silent" | "lang" | "now" | "later">;

/** `browser`: a browser on that laptop is connected to its port, as asked since the last page came; null while that is not known. */
interface Link { ws: Ws; id: string | null; port: number; rules: Outside; n: number; browser: boolean | null; told: string }

const count = (v: unknown): v is number => Number.isSafeInteger(v) && (v as number) >= 0;

/** An event a laptop may send; null for anything else. */
function eventOf(v: unknown): KeysEvent | null {
  const ev = Object(v) as Record<string, unknown>;
  const id = OUTSIDE_ACTIONS.find((a) => a === ev.id);
  if (ev.ev === "key") return id && typeof ev.down === "boolean" ? { ev: "key", id, down: ev.down } : null;
  if (ev.ev === "locked") return typeof ev.locked === "boolean" ? { ev: "locked", locked: ev.locked } : null;
  if (ev.ev === "sign") return typeof ev.on === "boolean" ? { ev: "sign", on: ev.on } : null;
  return ev.ev === "stop" ? { ev: "stop" } : null;
}

export function createLinked(d: LinkedDeps) {
  const now = d.now ?? (() => performance.now());
  const later = d.later ?? ((fn, ms) => { const h = setTimeout(fn, ms); return () => clearTimeout(h); });
  const links = new Map<Ws, Link>();
  const tabs = new Map<number, number>(); // per port, up whenever a page comes or goes there
  /** Pages that may be of a laptop whose link is gone, with the ids of those links: nobody's until all of them are back. */
  const orphans = new WeakMap<Ws, Set<string | null>>();

  /** Through a tunnel at this port. On the dashboard's own port the pages of this computer look the same, so there none is. */
  const through = (ws: Ws, port: number) => port !== d.port && ws.data.own === undefined && ws.data.hostPort === port;
  /** Two laptops can use one port, and their pages look alike: one has them only while every other one says that it has no browser there. */
  const counts = (link: Link) => link.browser === true && [...links.values()].every((l) => l === link || l.port !== link.port || l.browser === false);

  /** Tells the laptop how it stands, when that changed or an event wants its answer. */
  function tell(link: Link, answer = false) {
    if (links.get(link.ws) !== link) return;
    const [busy, pages] = [link.rules.busy(), link.rules.pages()];
    const told = JSON.stringify([busy, pages, tabs.get(link.port)]);
    if (told === link.told && !answer) return;
    link.told = told;
    const view = pages.map((p) => ({ mic: p.mic, talk: p.talk, ago: p.inputAt === NEVER ? null : Math.max(0, Math.round(now() - p.inputAt)) }));
    d.send(link.ws, { type: "vlink", n: link.n, busy, tabs: tabs.get(link.port) ?? 0, pages: view });
  }
  const tellAll = () => { for (const link of links.values()) tell(link); };

  function drop(link: Link) {
    links.delete(link.ws);
    link.rules.attach(null); // its page is told to end what runs
    link.rules.stop();
  }

  return {
    /** A laptop said hello. `page`: the same after a reconnect, so a line that died unnoticed makes room for the new one. */
    join(ws: Ws, page: unknown) {
      const port = ws.data.hostPort ?? 0;
      const id = typeof page === "string" && PAGE_ID.test(page) ? page : null;
      for (const old of [...links.values()]) {
        if (id === null || old.id !== id || old.port !== port) continue;
        drop(old);
        old.ws.close();
      }
      for (const p of d.sockets) {
        const of = through(p, port) && id !== null ? orphans.get(p) : undefined;
        if (of?.delete(id) && of.size === 0) orphans.delete(p);
      }
      const link: Link = {
        ws, id, port, n: 0, browser: null, told: "",
        rules: createOutside({
          ...d, off: false, here: (p) => through(p, port) && counts(link) && !orphans.has(p), openDashboard: () => d.send(ws, { type: "vlink", open: true }),
          later: (fn, ms) => later(() => { fn(); tell(link); }, ms),
        }),
      };
      links.set(ws, link);
      link.rules.attach({ sign: (sign) => d.send(ws, { type: "vlink", sign }) });
      tellAll(); // another one on its port counts no more
    },
    /** A laptop's socket closed. */
    leave(ws: Ws) {
      const link = links.get(ws);
      if (!link) return;
      drop(link);
      if (link.browser !== false) {
        for (const p of d.sockets) if (through(p, link.port)) orphans.set(p, (orphans.get(p) ?? new Set()).add(link.id));
      }
      tellAll(); // the other one on its port may count now
    },
    /** What a laptop said; a frame that is not well formed is ignored. */
    onFrame(ws: Ws, f: Record<string, unknown>) {
      const link = links.get(ws);
      if (!link) return;
      if (typeof f.browser === "boolean" || f.browser === null) {
        if (f.tabs !== (tabs.get(link.port) ?? 0)) return; // asked before the last page came: that one may be another laptop's
        link.browser = f.browser;
        return tellAll();
      }
      const ev = eventOf(f.ev);
      if (!ev || !count(f.n) || f.n <= link.n) return;
      link.n = f.n;
      link.rules.event(ev);
      tell(link, true);
    },
    /** A page's socket said hello (`came`) or closed. */
    page(ws: Ws, came: boolean) {
      const port = ws.data.hostPort;
      const its = [...links.values()].filter((l) => through(ws, l.port));
      if (!came) for (const link of its) link.rules.leave(ws);
      if (port !== undefined && its.length > 0) tabs.set(port, (tabs.get(port) ?? 0) + 1);
      if (came) for (const link of its) link.browser = null; // until its laptop says whether the new page may be its own
      tellAll();
    },
    /** A page answered a press. */
    keyed(ws: Ws, f: Extract<VoiceFrame, { type: "vkeyed" }>) {
      for (const link of links.values()) link.rules.onFrame(ws, f);
      tellAll();
    },
    /** A page said what runs in it, that it was used, or anything after it had been silent. */
    changed: tellAll,
    stop() {
      for (const link of links.values()) link.rules.stop();
      links.clear();
    },
  };
}
