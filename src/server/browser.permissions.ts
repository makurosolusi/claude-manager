import { askBinding } from "../browser/browser.ask.script.ts";
import { rememberPermission, sitePermissions } from "../browser/browser.permissions.ts";
import { askText, deviceProblem, isPermissionName, originOf, type PermissionAnswer, type PermissionName, type PermissionSetting } from "../browser/browser.permissions.text.ts";
import { readSession, updateSession, type StoredSession } from "../browser/browser.registry.ts";
import type { Runner } from "../browser/browser.runner.ts";
import type { BrowserAsk } from "../browser/browser.types.ts";
import type { ChromeSetting, linkPermissions, PermissionLink } from "./browser.permissions.cdp.ts";

// The site permissions of every open browser, while the dashboard runs: what is remembered for its profile is set as soon
// as it is open, a page that asks for something undecided shows up as the session's `ask` (live view, needs-you), and the
// owner's answer (browser.permissions.api.ts, the only way to give one) is set in Chrome. The page itself waits
// (browser.ask.script.ts) and goes on when Chrome says the permission changed.

const RETRY_FIRST_MS = 1000;
const RETRY_MAX_MS = 30_000;
/** Questions kept per browser; a page that asks for more is not heard until one is answered. */
const ASKS_MAX = 10;
const CHROME: Record<PermissionSetting, ChromeSetting> = { allow: "granted", block: "denied" };
/** Outcomes that say the computer, not the site or the page's own request, is why there is no device. */
const DEVICE_OUTCOMES = ["waiting", "NotAllowedError", "NotFoundError", "NotReadableError"];

export interface PermissionHooks {
  run: () => Runner;
  cdpUrlOf: (run: Runner, id: string) => Promise<string>;
  link: typeof linkPermissions;
  /** This computer's name, as the owner knows it. */
  computer: string;
  platform: string;
  /** Tells the owner that session `id` needs them (the host's browser.needsYou). */
  notify: (id: string) => Promise<unknown>;
  /** A session file changed: push the list. */
  changed: () => void;
}

interface Ask {
  id: string;
  page: string;
  origin: string;
  wants: PermissionName[];
}
interface Watch {
  profile: string;
  link: PermissionLink | null;
  asks: Ask[];
  /** What "Allow once" gave: it ends with the tab's document. */
  once: { page: string; origin: string; name: PermissionName }[];
  timer: ReturnType<typeof setTimeout> | null;
  delay: number;
}

/** An answer that cannot be given: `status` is the HTTP one. */
export class PermissionError extends Error {
  constructor(readonly status: 404 | 409, message: string) {
    super(message);
  }
}

const opening = (s: StoredSession) => s.lastAction === "open" && !!s.acting;

export function createPermissionWatch(h: PermissionHooks) {
  const watches = new Map<string, Watch>();
  let lastAsk = 0;
  const live = (id: string, w: Watch) => watches.get(id) === w;

  /** Writes the first waiting question (or none) to the session; an agent's session also needs the owner then. */
  function publish(id: string, w: Watch) {
    const a = w.asks[0];
    const ask: BrowserAsk | null = a ? { id: a.id, origin: a.origin, wants: a.wants, at: Date.now(), computer: h.computer } : null;
    let tell = false;
    updateSession(id, (s) => {
      if ((s.ask?.id ?? null) === (ask?.id ?? null)) return;
      const mine = !!s.ask && s.attention === askText(s.ask.origin, s.ask.wants);
      if (mine) [s.attention, s.needsYouAt] = [null, null];
      s.ask = ask;
      if (!ask || s.attention || (s.control === "owner" && !s.attached)) return;
      [s.attention, s.needsYouAt] = [askText(ask.origin, ask.wants), ask.at];
      tell = true;
    });
    h.changed();
    if (tell) h.notify(id).catch((e: Error) => console.warn(`dashboard: browser ${id}: the owner was not notified of a site's question: ${e.message}`));
  }

  function note(id: string, text: string | null) {
    if ((readSession(id)?.deviceNote ?? null) === text) return;
    updateSession(id, (s) => void (s.deviceNote = text));
    h.changed();
  }

  const settingOf = (w: Watch, origin: string, name: PermissionName) => sitePermissions(w.profile).find((p) => p.origin === origin && p.name === name)?.setting ?? null;

  function onAsk(id: string, w: Watch, page: string, origin: string, wants: PermissionName[]) {
    const same = (a: Ask) => a.page === page && a.origin === origin && a.wants.join() === wants.join();
    if (!wants.length || w.asks.length >= ASKS_MAX || w.asks.some(same)) return;
    w.asks.push({ id: `${id}-p${++lastAsk}`, page, origin, wants });
    if (w.asks.length === 1) publish(id, w);
  }

  /** One message of the page script. Everything in it is the page's word, so the site is taken from Chrome and names are checked. */
  function onMessage(id: string, w: Watch, page: string, url: string, text: string) {
    const origin = originOf(url);
    if (!origin) return;
    let m: { ask?: unknown; device?: unknown; outcome?: unknown };
    try {
      m = JSON.parse(text) as typeof m;
    } catch {
      return; // not from our script
    }
    const names = (v: unknown) => (Array.isArray(v) ? [...new Set(v.filter(isPermissionName))] : []);
    if (m.ask) return onAsk(id, w, page, origin, names(m.ask));
    const devices = names(m.device);
    const given = devices.length > 0 && devices.every((n) => settingOf(w, origin, n) === "allow" || w.once.some((o) => o.origin === origin && o.name === n));
    if (!given) return;
    if (m.outcome === "ok") note(id, null);
    else if (DEVICE_OUTCOMES.includes(String(m.outcome))) note(id, deviceProblem(devices, String(m.outcome), h.computer, h.platform));
  }

  /** The tab shows another document or closed: its questions and its "Allow once" end. */
  function onLeft(id: string, w: Watch, page: string) {
    const ended = w.once.filter((o) => o.page === page);
    w.once = w.once.filter((o) => o.page !== page);
    for (const o of ended) {
      if (w.once.some((x) => x.origin === o.origin && x.name === o.name)) continue; // another tab still has its own
      const setting = settingOf(w, o.origin, o.name);
      w.link?.set(o.origin, o.name, setting ? CHROME[setting] : "prompt").catch((e: Error) => {
        // Never leave "once" on: without the connection Chrome drops everything it was given.
        console.warn(`dashboard: browser ${id}: ending "Allow once": ${e.message}`);
        w.link?.close();
        retry(id, w, e.message);
      });
    }
    const before = w.asks[0];
    w.asks = w.asks.filter((a) => a.page !== page);
    if (w.asks[0] !== before) publish(id, w);
    note(id, null);
  }

  function retry(id: string, w: Watch, why: string) {
    if (!live(id, w) || w.timer) return;
    w.link = null;
    w.once = [];
    if (w.asks.length) (w.asks = []), publish(id, w); // the pages ask again on the next connection
    const first = w.delay === RETRY_FIRST_MS;
    w.timer = setTimeout(() => {
      w.timer = null;
      if (!readSession(id)) return stop(id); // it was closed, not lost
      if (first) console.warn(`dashboard: browser ${id}: site permissions not followed, trying again: ${why}`);
      connect(id, w);
    }, w.delay);
    w.delay = Math.min(w.delay * 2, RETRY_MAX_MS);
  }

  /** Remembered answers are set before any tab is listened to, so a site that has one never asks. */
  async function open(id: string, w: Watch) {
    const url = await h.cdpUrlOf(h.run(), id);
    if (!live(id, w)) return;
    const link = await h.link(id, url, askBinding(), {
      message: (page, at, text) => live(id, w) && onMessage(id, w, page, at, text),
      left: (page) => live(id, w) && onLeft(id, w, page),
      error: (e) => retry(id, w, e.message),
    });
    if (!live(id, w)) return link.close();
    w.link = link;
    try {
      for (const p of sitePermissions(w.profile)) await link.set(p.origin, p.name, CHROME[p.setting]);
    } catch (e) {
      link.close();
      throw e;
    }
    w.delay = RETRY_FIRST_MS;
    link.listen();
  }

  const connect = (id: string, w: Watch) => void open(id, w).catch((e: Error) => retry(id, w, e.message));

  function stop(id: string) {
    const w = watches.get(id);
    watches.delete(id);
    if (w?.timer) clearTimeout(w.timer);
    w?.link?.close();
  }

  /** Takes answered permissions out of the waiting questions of a site; a blocked one ends the whole question. */
  function settle(id: string, w: Watch, origin: string, names: readonly PermissionName[], blocked: boolean) {
    const before = w.asks[0]?.id;
    w.asks = w.asks.flatMap((a) => {
      if (a.origin !== origin || !a.wants.some((n) => names.includes(n))) return [a];
      const wants = a.wants.filter((n) => !names.includes(n));
      return blocked || !wants.length ? [] : [{ ...a, id: `${id}-p${++lastAsk}`, wants }];
    });
    if (w.asks[0]?.id !== before) publish(id, w);
  }

  return {
    /** The open sessions now: starts on new ones once they are open, ends with closed ones. */
    sync(sessions: readonly StoredSession[]) {
      const ids = new Set(sessions.map((s) => s.id));
      for (const id of [...watches.keys()]) if (!ids.has(id)) stop(id);
      for (const s of sessions) {
        if (watches.has(s.id) || opening(s)) continue;
        const w: Watch = { profile: s.profile, link: null, asks: [], once: [], timer: null, delay: RETRY_FIRST_MS };
        watches.set(s.id, w);
        // A question left by a dashboard that has since gone: its page asks again by itself.
        if (s.ask) publish(s.id, w);
        connect(s.id, w);
      }
    },
    /** The owner's answer to the question `askId` of session `id`. */
    async answer(id: string, askId: string, answer: PermissionAnswer): Promise<{ origin: string; wants: PermissionName[] }> {
      const w = watches.get(id);
      const ask = w?.asks[0];
      if (!w || !ask || ask.id !== askId) throw new PermissionError(409, "that question is no longer open; the page may have moved on");
      if (!w.link) throw new PermissionError(409, `${id} is not connected right now; try again in a moment`);
      for (const name of ask.wants) await w.link.set(ask.origin, name, answer === "block" ? "denied" : "granted");
      if (answer === "once") w.once.push(...ask.wants.map((name) => ({ page: ask.page, origin: ask.origin, name })));
      else for (const name of ask.wants) rememberPermission(w.profile, ask.origin, name, answer);
      settle(id, w, ask.origin, ask.wants, answer === "block");
      return { origin: ask.origin, wants: ask.wants };
    },
    /** The owner changed or forgot (null) a remembered answer: kept, and set in every open browser of the profile. */
    async change(profile: string, origin: string, name: PermissionName, setting: PermissionSetting | null): Promise<void> {
      rememberPermission(profile, origin, name, setting);
      for (const [id, w] of watches) {
        if (w.profile !== profile || !w.link) continue;
        w.once = w.once.filter((o) => o.origin !== origin || o.name !== name);
        await w.link.set(origin, name, setting ? CHROME[setting] : "prompt");
        if (setting) settle(id, w, origin, [name], setting === "block");
      }
    },
    stop: () => [...watches.keys()].forEach(stop),
  };
}

export type PermissionWatch = ReturnType<typeof createPermissionWatch>;
