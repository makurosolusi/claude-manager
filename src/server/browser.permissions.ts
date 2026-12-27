import { askBinding } from "../browser/browser.ask.script.ts";
import { auditBrowser, driverOf, hostPath } from "../browser/browser.audit.ts";
import { rememberPermission, sitePermissions } from "../browser/browser.permissions.ts";
import { askText, deviceProblem, isPermissionName, originOf, REFUSED_FOR_AGENTS, type PermissionAnswer, type PermissionName, type PermissionSetting } from "../browser/browser.permissions.text.ts";
import { readSession, readSessions, updateSession, type StoredSession } from "../browser/browser.registry.ts";
import type { Runner } from "../browser/browser.runner.ts";
import type { BrowserAsk } from "../browser/browser.types.ts";
import type { ChromeSetting, linkPermissions, PermissionLink } from "./browser.permissions.cdp.ts";

// The site permissions of every open browser, while the dashboard runs: what is remembered for its profile is set as soon
// as it is open, a page that asks for something undecided shows up as the session's `ask` (live view, needs-you), and the
// owner's answer (browser.permissions.api.ts, the only way to give one) is set in Chrome. The page itself waits
// (browser.ask.script.ts) and goes on when Chrome says the permission changed. In an agent's browser some requests
// (REFUSED_FOR_AGENTS) are let go without a question: Chrome then refuses them by itself.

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
  /** Another dashboard runs on this home: a question already on a session may be its open one. */
  otherDashboard?: () => boolean;
}

interface Ask {
  id: string;
  page: string;
  origin: string;
  wants: PermissionName[];
  /** Lets the page's held calls go on, once the answer is set in Chrome. */
  release: (() => void)[];
}
interface Watch {
  profile: string;
  link: PermissionLink | null;
  asks: Ask[];
  /** What "Allow once" gave: it ends with the tab's document. */
  once: { page: string; origin: string; name: PermissionName }[];
  /** Per tab's document, the refusals already in the audit: a page may ask again and again. */
  refused: Map<string, Set<string>>;
  timer: ReturnType<typeof setTimeout> | null;
  delay: number;
}

/** An answer that cannot be given: `status` is the HTTP one. */
export class PermissionError extends Error {
  constructor(readonly status: 409 | 502, message: string, options?: ErrorOptions) {
    super(message, options);
  }
}

const opening = (s: StoredSession) => s.lastAction === "open" && !!s.acting;

export function createPermissionWatch(h: PermissionHooks) {
  const watches = new Map<string, Watch>();
  let lastAsk = 0;
  let stopped = false;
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

  /** What Chrome should hold for a site now: the remembered answer, else an "Allow once" that some tab still has. */
  function standing(w: Watch, origin: string, name: PermissionName): ChromeSetting {
    const setting = settingOf(w, origin, name);
    return setting ? CHROME[setting] : w.once.some((o) => o.origin === origin && o.name === name) ? "granted" : "prompt";
  }

  /** The connection cannot be trusted to hold what we think: ending it makes Chrome drop everything it was given. */
  function drop(id: string, w: Watch, why: string) {
    w.link?.close();
    retry(id, w, why);
  }

  function auditRefusal(id: string, w: Watch, page: string, origin: string, wants: PermissionName[], s: StoredSession) {
    const what = [...wants].sort().join(".");
    const seen = w.refused.get(page) ?? new Set<string>();
    if (seen.has(`${origin} ${what}`)) return;
    w.refused.set(page, seen.add(`${origin} ${what}`));
    const failed = auditBrowser({ verb: "permission", decision: "deny", session: id, profile: s.profile, agent: s.owner.agent, target: hostPath(origin), callerId: null, by: driverOf(s), note: `block:by-app:${what}` }); // no spaces: the audit drops such a note
    if (failed) console.warn(`dashboard: browser ${id}: refusing ${what} for ${origin}: ${failed}`);
  }

  /** A held call of this document: it goes on when all it wants is answered for it, else the owner is asked for the rest. */
  function onAsk(id: string, w: Watch, page: string, origin: string, names: PermissionName[], release: () => void) {
    if (!names.length) return;
    const own = (n: PermissionName) => settingOf(w, origin, n) ?? (w.once.some((o) => o.page === page && o.origin === origin && o.name === n) ? "allow" : null);
    const wants = names.filter((n) => own(n) === null);
    if (!wants.length || names.some((n) => own(n) === "block")) return release();
    const s = readSession(id);
    // "granted" here is another tab's "Allow once": letting the call go would hand it to this page, so the owner is asked.
    if (s?.control === "agent" && wants.every((n) => REFUSED_FOR_AGENTS.includes(n) && standing(w, origin, n) !== "granted")) {
      release(); // nothing is set in Chrome, which refuses what is not allowed
      return auditRefusal(id, w, page, origin, wants, s);
    }
    const same = w.asks.find((a) => a.page === page && a.origin === origin && a.wants.join() === wants.join());
    if (same) return void same.release.push(release);
    if (w.asks.length >= ASKS_MAX) return;
    w.asks.push({ id: `${id}-p${++lastAsk}`, page, origin, wants, release: [release] });
    if (w.asks.length === 1) publish(id, w);
  }

  /** One message of the page script. Everything in it is the page's word, so the site is taken from Chrome and names are checked. */
  function onMessage(id: string, w: Watch, page: string, url: string, text: string, release: (go: string, key: string) => void) {
    const origin = originOf(url);
    if (!origin) return;
    let m: { ask?: unknown; go?: unknown; key?: unknown; device?: unknown; outcome?: unknown };
    try {
      m = JSON.parse(text) as typeof m;
    } catch {
      return; // not from our script
    }
    const names = (v: unknown) => (Array.isArray(v) ? [...new Set(v.filter(isPermissionName))] : []);
    if (m.ask) return onAsk(id, w, page, origin, names(m.ask), () => release(String(m.go), String(m.key)));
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
    w.refused.delete(page);
    for (const o of ended) {
      if (w.once.some((x) => x.origin === o.origin && x.name === o.name)) continue; // another tab still has its own
      w.link?.set(o.origin, o.name, standing(w, o.origin, o.name)).catch((e: Error) => {
        console.warn(`dashboard: browser ${id}: ending "Allow once": ${e.message}`);
        drop(id, w, e.message);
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
      message: (page, at, text, release) => live(id, w) && onMessage(id, w, page, at, text, release),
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

  /** Takes answered permissions out of the waiting questions of a site (of one tab only for "once"); a blocked one ends the whole question. */
  function settle(id: string, w: Watch, origin: string, names: readonly PermissionName[], blocked: boolean, page?: string) {
    const before = w.asks[0]?.id;
    const done: Ask[] = [];
    w.asks = w.asks.flatMap((a) => {
      if (a.origin !== origin || (page !== undefined && a.page !== page) || !a.wants.some((n) => names.includes(n))) return [a];
      const wants = a.wants.filter((n) => !names.includes(n));
      if (!blocked && wants.length) return [{ ...a, id: `${id}-p${++lastAsk}`, wants }];
      done.push(a);
      return [];
    });
    if (w.asks[0]?.id !== before) publish(id, w);
    for (const a of done) for (const go of a.release) go();
  }

  /** Sets one answer for all of `ask.wants`, or none of them: what was set goes back to what it was, else the connection ends. */
  async function setAll(id: string, w: Watch, link: PermissionLink, ask: Ask, answer: PermissionAnswer) {
    const tried: PermissionName[] = [];
    try {
      for (const name of ask.wants) {
        tried.push(name); // before the call: one without an answer may have been taken all the same
        await link.set(ask.origin, name, answer === "block" ? "denied" : "granted");
      }
      if (!w.asks.some((a) => a.id === ask.id)) throw new PermissionError(409, "the page moved on while you answered; nothing was changed");
      if (answer === "once") w.once.push(...ask.wants.map((name) => ({ page: ask.page, origin: ask.origin, name })));
      else rememberPermission(w.profile, ask.origin, ask.wants, answer);
    } catch (e) {
      try {
        for (const name of tried) await link.set(ask.origin, name, standing(w, ask.origin, name));
      } catch (undo) {
        drop(id, w, `taking back a half-given answer: ${(undo as Error).message}`);
      }
      if (e instanceof PermissionError) throw e;
      throw new PermissionError(502, `Chrome did not take the answer, so nothing was changed; try again (${(e as Error).message})`, { cause: e });
    }
  }

  return {
    /** The open sessions now: starts on new ones once they are open, ends with closed ones. */
    sync(sessions: readonly StoredSession[]) {
      // The broker may still list once after its end (a socket that closes, a hand-back timer): starting again here would
      // clear the question a running watcher shows, and nobody would end this one.
      if (stopped) return;
      const ids = new Set(sessions.map((s) => s.id));
      for (const id of [...watches.keys()]) if (!ids.has(id)) stop(id);
      for (const s of sessions) {
        if (watches.has(s.id) || opening(s)) continue;
        const w: Watch = { profile: s.profile, link: null, asks: [], once: [], refused: new Map(), timer: null, delay: RETRY_FIRST_MS };
        watches.set(s.id, w);
        // A question left by a dashboard that has since gone: its page asks again by itself.
        if (s.ask && !h.otherDashboard?.()) publish(s.id, w);
        connect(s.id, w);
      }
    },
    /** The owner's answer to the question `askId` of session `id`. */
    async answer(id: string, askId: string, answer: PermissionAnswer): Promise<{ origin: string; wants: PermissionName[] }> {
      const w = watches.get(id);
      const ask = w?.asks[0];
      if (!w || !ask || ask.id !== askId) throw new PermissionError(409, "that question is no longer open; the page may have moved on");
      if (!w.link) throw new PermissionError(409, `${id} is not connected right now; try again in a moment`);
      await setAll(id, w, w.link, ask, answer);
      settle(id, w, ask.origin, ask.wants, answer === "block", answer === "once" ? ask.page : undefined);
      return { origin: ask.origin, wants: ask.wants };
    },
    /** The owner changed or forgot (null) a remembered answer: kept, and set in every open browser of the profile. */
    async change(profile: string, origin: string, name: PermissionName, setting: PermissionSetting | null): Promise<void> {
      rememberPermission(profile, origin, [name], setting);
      for (const [id, w] of watches) {
        if (w.profile !== profile || !w.link) continue;
        w.once = w.once.filter((o) => o.origin !== origin || o.name !== name);
        try {
          await w.link.set(origin, name, standing(w, origin, name));
        } catch (e) {
          drop(id, w, (e as Error).message); // the next connection starts from what is remembered now
          continue;
        }
        if (setting) settle(id, w, origin, [name], setting === "block");
      }
    },
    /**
     * An agent's browser that shows one of `hosts` now, or did a moment ago: `sure` is false when that cannot be told (not
     * connected yet). Asked from Chrome: the address in the session file is late when a page moves by itself.
     * A session `harmless` names does not count as "cannot tell"; a sure find of it still counts.
     */
    async agentShowing(hosts: Pick<ReadonlySet<string>, "has">, harmless?: (s: StoredSession) => boolean): Promise<{ id: string; sure: boolean } | null> {
      let unsure: string | null = null;
      for (const s of readSessions().filter((r) => r.control === "agent")) {
        if (hosts.has(s.url.split("/")[0]!)) return { id: s.id, sure: true };
        const shown = await (watches.get(s.id)?.link?.hosts() ?? Promise.reject(new Error("not connected"))).catch(() => null);
        if (shown?.some((h) => hosts.has(h))) return { id: s.id, sure: true };
        const current = shown ? null : readSession(s.id);
        if (current?.control === "agent" && !harmless?.(current)) unsure ??= s.id;
      }
      return unsure ? { id: unsure, sure: false } : null;
    },
    /** Ends for good: a later `sync` does nothing. */
    stop() {
      stopped = true;
      for (const id of [...watches.keys()]) stop(id);
    },
  };
}

export type PermissionWatch = ReturnType<typeof createPermissionWatch>;
