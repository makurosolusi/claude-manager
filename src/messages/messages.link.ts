// The hub of the Messages card links, in the host's memory only: who is asked for badge numbers and how long an
// answer counts (docs/plans/messages-card-t2609.md, "Step 2"). No name, id or number of an app is ever logged.

import { CliError } from "../cli.error.ts";
import type { HostHandlers } from "../host/host.socket.ts";
import type { RoleRecord } from "../nodes/nodes.types.ts";
import { requireDashboardKey } from "../telegram/telegram.dashkey.ts";
import type { EarsFrame } from "../voice/voice.ears.types.ts";
import { ICON_MAX_CHARS, type LinkFrame, type LinkPeer, type OtherMac, type SharedApp } from "./messages.apps.ts";

/** A card counts as open this long after the last `others()`. */
const CARD_MS = 30_000;
/** `watch: true` and unchanged numbers are repeated this often. */
const REPEAT_MS = 60_000;
/** A link's `watch: true` that is not repeated ends after this. */
const WATCH_MS = 150_000;
/** An own reading older than this is not sent to a link that starts to watch. */
const OWN_FRESH_MS = 30_000;
/** Another Mac's numbers are gone after this. */
const KEEP_MS = 30 * 60_000;
/** A line forgets which icons it was told after this: the other side may have lost them. */
const ICONS_AGAIN_MS = 5 * 60_000;

const MAX_APPS = 40;
const APP_ID = /^[\w.-]{1,155}$/;
const MAX_NAME = 60;
const MAX_BADGE = 12;
const CONTROL = /\p{Cc}/u;
/** Base64 that starts like a PNG. */
const PNG = /^iVBORw0KGgo[A-Za-z0-9+/]*={0,2}$/;
/** The icons of one list, together. */
const MAX_ICONS = 131_072;

const fits = (v: unknown, max: number): v is string => typeof v === "string" && v.length <= max && !CONTROL.test(v);

/** Apps from the wire: a bad entry is dropped, the rest stay; of the same id the first counts. */
export function parseShared(raw: unknown): SharedApp[] {
  const out = new Map<string, SharedApp>();
  let icons = 0;
  for (const entry of Array.isArray(raw) ? raw : []) {
    if (out.size === MAX_APPS) break;
    const { id, name, badge, icon } = (entry ?? {}) as Record<string, unknown>;
    if (typeof id !== "string" || !APP_ID.test(id) || out.has(id)) continue;
    if (!fits(name, MAX_NAME) || !name || !(badge === null || fits(badge, MAX_BADGE))) continue;
    const app: SharedApp = { id, name, badge };
    if (typeof icon === "string" && icon.length <= ICON_MAX_CHARS && icons + icon.length <= MAX_ICONS && PNG.test(icon)) {
      app.icon = icon;
      icons += icon.length;
    }
    out.set(id, app);
  }
  return [...out.values()];
}

/** An app that came without its icon keeps the one of the list before. */
function withKept(apps: SharedApp[], before: SharedApp[] = []): SharedApp[] {
  const icons = new Map(before.map((a) => [a.id, a.icon]));
  return apps.map((a) => {
    const icon = a.icon ?? icons.get(a.id);
    return icon ? { ...a, icon } : a;
  });
}

type Cancel = () => void;
interface Clock {
  now?: () => number;
  setTimer?: (fn: () => void, ms: number) => Cancel;
}
const unrefTimer = (fn: () => void, ms: number): Cancel => {
  const t = setTimeout(fn, ms);
  t.unref();
  return () => clearTimeout(t);
};

/** Takes the `ears` frames of every open line, unchecked. */
export interface EarsLines {
  open(who: string, name: string, say: (ears: EarsFrame) => void): void;
  hear(who: string, raw: unknown): void;
  close(who: string): void;
}

interface Line {
  name: string;
  tell: (frame: LinkFrame) => void;
  /** Set while the link watches: cancels the end of its `watch`. */
  unwatch?: Cancel;
  /** The own list this line got last, and the apps of it whose icon it was told, the first of them at `iconsAt`. */
  sent?: { json: string; at: number; icons: Set<string>; iconsAt?: number };
}

export function createLinkHub({ now = Date.now, setTimer = unrefTimer }: Clock = {}) {
  const lines = new Map<string, Line>();
  /** The last list of each link; stays after the link closes. */
  const heard = new Map<string, OtherMac>();
  const dashboards = new Set<(f: LinkFrame) => void>();
  /** `json` leaves the icons out: they alone make no new list. */
  let mine: { apps: SharedApp[]; json: string; at: number } | undefined;
  /** Both are set while a card is open here. */
  let endCard: Cancel | undefined;
  let beat: Cancel | undefined;
  let watched = false;
  let disposed = false;
  let ears: EarsLines | undefined;

  const openEars = (who: string, line: Line) => ears?.open(who, line.name, (frame) => line.tell({ ears: frame }));
  const tellLines = (watch: boolean) => {
    for (const line of lines.values()) line.tell({ watch });
  };
  const repeat = () => {
    beat = setTimer(() => { tellLines(true); repeat(); }, REPEAT_MS);
  };
  const noteWatched = () => {
    const any = [...lines.values()].some((l) => l.unwatch);
    if (any === watched) return;
    watched = any;
    for (const tell of dashboards) tell({ watch: any });
  };
  const sendOwn = (line: Line, own: NonNullable<typeof mine>) => {
    // An app that left the list is forgotten: the other side dropped its icon with it.
    const icons = new Set<string>();
    const at = now();
    const kept = line.sent?.iconsAt !== undefined && at - line.sent.iconsAt < ICONS_AGAIN_MS ? line.sent : undefined;
    let iconsAt = kept?.iconsAt;
    const badges = own.apps.map(({ icon, ...app }) => {
      const has = kept?.icons.has(app.id);
      if (has || icon) icons.add(app.id);
      if (!icon || has) return app;
      iconsAt ??= at;
      return { ...app, icon };
    });
    line.sent = { json: own.json, at, icons, iconsAt };
    line.tell({ badges });
  };
  const stopWatch = (line: Line) => {
    line.unwatch?.();
    delete line.unwatch;
    delete line.sent;
  };
  const startWatch = (line: Line) => {
    const already = line.unwatch !== undefined;
    line.unwatch?.();
    line.unwatch = setTimer(() => { stopWatch(line); noteWatched(); }, WATCH_MS);
    if (!already && mine && now() - mine.at < OWN_FRESH_MS) sendOwn(line, mine);
  };

  function open(who: string, tell: (frame: LinkFrame) => void, name = who): LinkPeer {
    if (disposed) return { hear: () => {}, close: () => {} };
    const old = lines.get(who);
    if (old) {
      stopWatch(old);
      ears?.close(who);
    }
    const line: Line = { name, tell };
    lines.set(who, line);
    noteWatched();
    if (endCard) tell({ watch: true });
    openEars(who, line);
    return {
      hear({ watch, badges, ears: raw }) {
        if (lines.get(who) !== line) return;
        if (raw !== undefined) ears?.hear(who, raw);
        if (Array.isArray(badges)) heard.set(who, { name, at: now(), apps: withKept(parseShared(badges), heard.get(who)?.apps) });
        if (watch === true) startWatch(line);
        else if (watch === false) stopWatch(line);
        noteWatched();
      },
      close() {
        if (lines.get(who) !== line) return;
        stopWatch(line);
        lines.delete(who);
        ears?.close(who);
        noteWatched();
      },
    };
  }

  function own(apps: SharedApp[]): void {
    if (disposed) return;
    const next = (mine = { apps, json: JSON.stringify(apps.map(({ icon, ...app }) => app)), at: now() });
    for (const line of lines.values()) {
      const { unwatch, sent } = line;
      if (unwatch && (sent?.json !== next.json || next.at - sent.at >= REPEAT_MS || apps.some((a) => a.icon && !sent.icons.has(a.id)))) sendOwn(line, next);
    }
  }

  function dashboard(tell: (f: LinkFrame) => void): Cancel {
    if (disposed) return () => {};
    dashboards.add(tell);
    tell({ watch: watched });
    return () => void dashboards.delete(tell);
  }

  function others(): OtherMac[] {
    if (disposed) return [];
    if (!endCard) {
      tellLines(true);
      repeat();
    } else endCard();
    endCard = setTimer(() => {
      endCard = undefined;
      beat?.();
      tellLines(false);
    }, CARD_MS);
    for (const [who, mac] of heard) if (now() - mac.at >= KEEP_MS) heard.delete(who);
    return [...heard.values()].sort((a, b) => b.at - a.at);
  }

  function dispose(): void {
    disposed = true;
    endCard?.();
    beat?.();
    for (const line of lines.values()) stopWatch(line);
    lines.clear();
    heard.clear();
    dashboards.clear();
  }

  /** The voice joins later than the first line may open: it hears of those too. */
  function onEars(to: EarsLines): void {
    ears = to;
    for (const [who, line] of lines) openEars(who, line);
  }

  return { open, own, dashboard, others, onEars, dispose };
}

export type LinkHub = ReturnType<typeof createLinkHub>;

type LinkVerbs = Required<Pick<HostHandlers, "messages.follow" | "messages.give" | "messages.others">>;

/** The three host verbs. `principal` = a laptop that follows this node; only one role.json lists now. */
export function linkVerbs(hub: LinkHub, key: string, readRole: () => RoleRecord | null): LinkVerbs {
  /** The open line of each following principal, for `messages.give`. */
  const peers = new Map<string, LinkPeer>();
  const find = (id: string) => readRole()?.principals.find((p) => p.id === id);
  const listed = (id: string) => {
    const principal = find(id);
    if (!principal) throw new CliError("this principal may not follow this machine", 403, "invalid", "not-a-principal");
    return principal;
  };

  return {
    "messages.follow": (args, ctx) => {
      requireDashboardKey(key, args);
      const id = args.principal;
      if (id === undefined) {
        ctx.onClose(hub.dashboard((frame) => ctx.push({ type: "messages", ...frame })));
        return { subscribed: true };
      }
      const { name } = listed(id);
      const peer = hub.open(id, (frame) => { if (find(id)) ctx.push({ type: "messages", ...frame }); }, name || id);
      peers.set(id, peer);
      ctx.onClose(() => {
        peer.close();
        if (peers.get(id) === peer) peers.delete(id);
      });
      return { subscribed: true };
    },
    "messages.give": (args) => {
      requireDashboardKey(key, args);
      if (args.principal === undefined) {
        if (Array.isArray(args.apps)) hub.own(parseShared(args.apps));
        return { ok: true };
      }
      const peer = peers.get(listed(args.principal).id);
      if (!peer) throw new CliError("no open messages.follow for this principal", 1, "conflict");
      peer.hear({ watch: args.watch, badges: args.apps, ears: args.ears });
      return { ok: true };
    },
    "messages.others": (args) => {
      requireDashboardKey(key, args);
      return { devices: hub.others() };
    },
  };
}
