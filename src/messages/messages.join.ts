import { CHAT_APPS, countOf, type MessagesApp, type OtherMac, type SharedApp } from "./messages.apps.ts";

// The card's rows: this Mac's apps joined with the last numbers of the owner's other Macs.

/** Another Mac's number is old after this. */
const FRESH_MS = 150_000;
/** A badge that is no number, like "•": more than none, less than one. */
const DOT_RANK = 0.5;
const ORDER = new Map(CHAT_APPS.map((a, i) => [a.id, i]));
const NAMES = new Map(CHAT_APPS.map((a) => [a.id, a.name]));

interface Theirs {
  app: SharedApp;
  mac: OtherMac;
  fresh: boolean;
}

const rank = (badge: string | null): number => countOf(badge) ?? (badge ? DOT_RANK : 0);

const better = (a: Theirs, b: Theirs): boolean => {
  if (a.fresh !== b.fresh) return a.fresh;
  return (rank(a.app.badge) - rank(b.app.badge) || a.mac.at - b.mac.at) > 0;
};

export function joinApps(own: MessagesApp[], others: OtherMac[], now: number): MessagesApp[] {
  const theirs = new Map<string, Theirs>();
  const drawn = new Set<string>();
  for (const mac of others) {
    const fresh = now - mac.at <= FRESH_MS;
    for (const app of mac.apps) {
      if (app.icon) drawn.add(app.id);
      const found = { app, mac, fresh };
      const kept = theirs.get(app.id);
      if (!kept || better(found, kept)) theirs.set(app.id, found);
    }
  }
  const ours = own.map((row): MessagesApp => {
    const other = theirs.get(row.id);
    theirs.delete(row.id);
    if (!other?.fresh || rank(other.app.badge) <= rank(row.badge)) return row;
    return { ...row, badge: other.app.badge, count: countOf(other.app.badge) };
  });
  const rest = [...theirs.values()].map(({ app, mac, fresh }): MessagesApp => ({
    id: app.id,
    name: NAMES.get(app.id) ?? app.name,
    badge: app.badge,
    count: countOf(app.badge),
    from: { name: mac.name, since: fresh ? null : mac.at, ...(drawn.has(app.id) && { icon: true as const }) },
  }));
  const place = (a: MessagesApp) => ORDER.get(a.id) ?? CHAT_APPS.length;
  return [...ours, ...rest.sort((a, b) => place(a) - place(b) || a.name.localeCompare(b.name))];
}

const textIcon = ({ icon, ...app }: SharedApp): SharedApp => (typeof icon === "string" ? { ...app, icon } : app);

/** The host's answer to `messages.others`, unchecked: what has another shape is left out. */
export function otherMacs(raw: unknown): OtherMac[] {
  const devices = (raw as { devices?: unknown } | null)?.devices;
  if (!Array.isArray(devices)) return [];
  const isApp = (a: any): a is SharedApp => typeof a?.id === "string" && a.id !== "" && typeof a.name === "string" && (a.badge === null || typeof a.badge === "string");
  return devices.flatMap((d: any) => (typeof d?.name === "string" && Number.isFinite(d.at) && Array.isArray(d.apps) ? [{ name: d.name, at: d.at, apps: d.apps.filter(isApp).map(textIcon) }] : []));
}
