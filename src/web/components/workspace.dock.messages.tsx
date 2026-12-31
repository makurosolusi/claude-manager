// The upper part of the Messages card: the owner's chat apps with their unread numbers, each a click away.
import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import { ChevronRight, Ellipsis, EyeOff, TriangleAlert } from "lucide-react";
import { TAP, TAP_ROW, TAP_SPACE } from "@/components/card.actions.tsx";
import { Pager, usePager } from "@/components/pager.tsx";
import { MenuRows } from "@/components/people.menu.tsx";
import { SHOW_MORE_WIDGET } from "@/components/show.more.tsx";
import { buttonVariants } from "@/components/ui/button.tsx";
import { Popover } from "@/components/ui/popover.tsx";
import { cardCount, StaleNote, type CardCount } from "@/components/workspace.dock.cards.tsx";
import { Mark } from "@/components/workspace.dock.marks.tsx";
import { CONTROL_BTN } from "@/components/workspace.dock.menu.tsx";
import { cn } from "@/lib/cn.ts";
import { touchScreen } from "@/lib/first.field.ts";
import { fmtInt, fmtTime } from "@/lib/format.ts";
import { hashHref } from "@/lib/hash.route.ts";
import { showWindow, wasOpened } from "@/lib/messages.window.ts";
import { clockAt, useDockRead, type DockRead } from "@/lib/workspace.dock.read.ts";
import { apiJson, FilesError, whyFailed } from "@/lib/workspace.files.ts";
import { words } from "../../lang/lang.ts";
import { CHAT_APPS, type MessagesAnswer, type MessagesApp } from "../../messages/messages.apps.ts";

const MESSAGES_POLL_MS = 10_000;
/** The first read only starts the asking of the other Mac: its rows are there for one more read this soon after. */
const SECOND_READ_MS = 3000;
const FORBIDDEN = 403;
/** Apps the closed card names; the others are a number. */
const CLOSED_NAMES = 3;
const HIDDEN_KEY = "cm-messages-hidden";
const DESKTOP_HREF = hashHref("/desktop");
const KNOWN = new Map(CHAT_APPS.map((a) => [a.id, a]));
/** "99+": more than the icon can say. */
const OVER = /^\d[\d.,]*\+$/;
/** The Mac by its name, in Indonesian; an answer kept from before an update has none. */
const macId = (name: string): string => (name ? `Mac ${name}` : "Mac");

const SAY = words(
  {
    unread: (n: string) => `${n} unread`, fresh: "New messages", none: "No unread badge", unreadable: "Couldn't be read",
    one: "unread message", many: "unread messages",
    off: { line: "The numbers show while Mouse & keyboard is on.", go: "Open Mouse & keyboard" }, permission: { line: "This Mac doesn't allow reading the numbers yet.", away: (mac: string) => `${mac || "The Mac"} doesn't allow reading the numbers yet.`, go: "Open the permission", short: "Needs a permission" },
    since: (at: string) => `Not known since ${at}.`, never: "Not read yet.", noApps: "No chat app is running on this Mac.", noAppsAway: (mac: string) => `No chat app is running on ${mac || "the Mac"}.`,
    list: "Chat apps", apps: "your chat apps", onMac: (mac: string) => `Open it on ${mac || "the Mac"}`, again: "Open again", open: (name: string) => `Open ${name}`,
    blocked: "Your browser blocked the window.", failed: (name: string) => `Couldn't open ${name}.`, retry: "Try again",
    actions: (name: string) => `Actions for ${name}`, hide: "Hide", hidden: (n: number) => `${n} hidden · Show`,
    onOther: (mac: string) => `on ${mac || "the Mac"}`, asOf: (at: string) => `as of ${at}`, old: (at: string, apps: string) => `At ${at}: ${apps}`,
  },
  {
    unread: (n) => `${n} belum dibaca`, fresh: "Ada pesan baru", none: "Tidak ada tanda baru", unreadable: "Belum diketahui",
    one: "pesan belum dibaca", many: "pesan belum dibaca",
    off: { line: "Angka pesan terlihat saat Mouse dan keyboard menyala.", go: "Buka Mouse dan keyboard" }, permission: { line: "Mac ini belum mengizinkan angka pesan dibaca.", away: (mac) => `${macId(mac)} belum mengizinkan angka pesan dibaca.`, go: "Buka izinnya", short: "Perlu izin" },
    since: (at) => `Tidak diketahui sejak ${at}.`, never: "Belum terbaca.", noApps: "Tidak ada aplikasi chat yang berjalan di Mac ini.", noAppsAway: (mac) => `Tidak ada aplikasi chat yang berjalan di ${macId(mac)}.`,
    list: "Aplikasi chat", apps: "aplikasi chat Anda", onMac: (mac) => `Buka di ${macId(mac)}`, again: "Buka lagi", open: (name) => `Buka ${name}`,
    blocked: "Browser memblokir jendelanya.", failed: (name) => `${name} tidak bisa dibuka.`, retry: "Coba lagi",
    actions: (name) => `Aksi untuk ${name}`, hide: "Sembunyikan", hidden: (n) => `${fmtInt(n)} disembunyikan · Tampilkan`,
    onOther: (mac) => `di ${mac || "Mac"}`, asOf: (at) => `per ${at}`, old: (at, apps) => `Per ${at}: ${apps}`,
  },
);

/** The choice while the storage is blocked: it lasts until the page closes. */
let unsaved: string | null = null;
const watchers = new Set<() => void>();
function readHidden(): string {
  try { return unsaved ?? localStorage.getItem(HIDDEN_KEY) ?? ""; } catch { return ""; } // storage blocked: none hidden
}
function writeHidden(ids: readonly string[]): void {
  const value = ids.join(",");
  try { localStorage.setItem(HIDDEN_KEY, value); unsaved = null; } catch { unsaved = value; /* storage blocked: not remembered */ }
  for (const tell of watchers) tell();
}
const watchHidden = (tell: () => void) => { watchers.add(tell); return () => void watchers.delete(tell); };
const hiddenIds = (): string[] => readHidden().split(",").filter(Boolean);

export interface Tally {
  /** Shown apps, unread first. */ rows: MessagesApp[];
  /** Hidden apps that are there now. */ hidden: string[];
  sum: number;
  /** An app has more than `sum` knows of. */ least: boolean;
}

/** A badge that says something but no number, such as "99+" or a dot. */
const unnumbered = (a: MessagesApp): boolean => !!a.badge && a.count === null;
/** The other Mac has not told its number for a while: it is shown with its time, and counts as no news. */
const isOld = (a: MessagesApp): boolean => !!a.from && a.from.since !== null;
export const isUnread = (a: MessagesApp): boolean => !isOld(a) && (!!a.count || unnumbered(a));
const nameOf = (a: MessagesApp): string => a.name.trim() || a.id;
/** Two other Macs may both have the app. */
const rowKey = (a: MessagesApp): string => (a.from ? `${a.id} ${a.from.name}` : a.id);
/** What puts an app above the others: its number, and a badge without one above none. An old number keeps its place, so no row jumps as it gets old. */
const rank = (a: MessagesApp): number => a.count ?? (unnumbered(a) ? Number.parseInt(a.badge!, 10) || 0.5 : 0);
const PLACE = new Map(CHAT_APPS.map((a, at) => [a.id, at]));
const place = (a: MessagesApp): number => PLACE.get(a.id) ?? PLACE.size;

export function tallyOf(apps: readonly MessagesApp[], hidden: readonly string[]): Tally {
  const rows = apps.filter((a) => !hidden.includes(a.id)).sort((a, b) => rank(b) - rank(a) || place(a) - place(b) || nameOf(a).localeCompare(nameOf(b)));
  return {
    rows, hidden: apps.filter((a) => hidden.includes(a.id)).map((a) => a.id),
    sum: rows.reduce((n, a) => n + (isOld(a) ? 0 : a.count ?? 0), 0), least: rows.some((a) => !isOld(a) && (a.badge === null || unnumbered(a))),
  };
}

export function badgeText(a: MessagesApp): string {
  const t = SAY();
  if (a.badge === null) return t.unreadable;
  if (a.count) return t.unread(fmtInt(a.count));
  if (unnumbered(a)) return OVER.test(a.badge) ? t.unread(a.badge) : t.fresh;
  return t.none;
}

/** "Telegram 12"; a badge that is no number leaves the name alone. */
const withNumber = (a: MessagesApp): string => [nameOf(a), a.count ? fmtInt(a.count) : OVER.test(a.badge ?? "") ? a.badge : ""].filter(Boolean).join(" ");

/** The first few names with their numbers, the others as "+n". */
export function named(names: readonly string[]): string {
  const more = names.length - CLOSED_NAMES;
  return [...names.slice(0, CLOSED_NAMES), ...(more > 0 ? [`+${fmtInt(more)}`] : [])].join(" · ");
}

/** The closed card's words about the apps: who wrote, most first, after `chats` ("Ana 2"). `news`: they come before what the bot says. */
export function tallyText({ state, apps }: MessagesAnswer, { rows }: Tally, chats: readonly string[] = []): { text: string; news: boolean } {
  const t = SAY();
  const wrote = [...chats, ...rows.filter(isUnread).map(withNumber)];
  if (wrote.length) return { text: named(wrote), news: true };
  if (rows.some((a) => a.badge === null) || (apps.every((a) => a.from) && (state === "failed" || state === "permission"))) return { text: state === "permission" ? t.permission.short : t.unreadable, news: true };
  // An old number is not "nothing new": it is told after the time of the oldest one, which a narrow card must not cut.
  const old = rows.filter((a) => isOld(a) && (a.count || unnumbered(a)));
  if (old.length) return { text: t.old(stamp(Math.min(...old.map((a) => a.from!.since!))), named(old.map(withNumber))), news: false };
  return { text: rows.length ? t.none : "", news: false };
}

/** Why the closed card has no app to speak of; "" when all of them are hidden. */
export const noAppsText = ({ state, apps, here, mac }: MessagesAnswer): string => (apps.length ? "" : state === "off" ? SAY().off.line : here ? SAY().noApps : SAY().noAppsAway(mac ?? ""));

export const tallyCount = ({ sum, least }: Pick<Tally, "sum" | "least">): CardCount | undefined => cardCount(sum, SAY().one, SAY().many, { more: least, warn: true });

/** A page that may not read them (read-only, or not the owner's) has none, which is no error. */
async function readMessages(): Promise<MessagesAnswer> {
  try {
    return await apiJson<MessagesAnswer>("GET", "/api/messages");
  } catch (e) {
    if (e instanceof FilesError && e.status === FORBIDDEN) return { state: "unsupported", at: null, here: false, mac: "", apps: [] };
    throw e;
  }
}

export interface Messages extends DockRead<MessagesAnswer> { tally: Tally | null; /** His Telegram stands above as conversations: no app left is no news. */ linked?: boolean }

const TELEGRAM = new Set(CHAT_APPS.filter((a) => a.phone === "tg://").map((a) => a.id));
/** The apps beside his linked Telegram, whose own conversations say what its three apps would only count. */
export function withoutTelegram(m: Messages): Messages {
  if (!m.data || !m.tally) return { ...m, linked: true };
  const apps = m.data.apps.filter((a) => !TELEGRAM.has(a.id));
  return { ...m, linked: true, data: { ...m.data, apps }, tally: tallyOf(apps, m.tally.hidden) };
}

export function useMessages(on: boolean): Messages {
  const read = useDockRead(readMessages, { on, ms: MESSAGES_POLL_MS, name: "card:messages" });
  const hidden = useSyncExternalStore(watchHidden, readHidden, readHidden);
  const { reload } = read;
  useEffect(() => {
    if (!on) return;
    const timer = setTimeout(() => void reload(), SECOND_READ_MS);
    return () => clearTimeout(timer);
  }, [on, reload]);
  return { ...read, tally: read.data && tallyOf(read.data.apps, hidden.split(",")) };
}

const QUIET = "text-xs text-muted-foreground";
export const LINK = "focus-ring rounded-sm underline underline-offset-4";

/** The time of a reading, with its date when that was not today. */
const stamp = (at: number): string => (new Date(at).toDateString() === new Date().toDateString() ? clockAt(at) : fmtTime(at));

function StateLine({ state, at, apps, here, mac = "", linked }: MessagesAnswer & Pick<Messages, "linked">) {
  const t = SAY();
  if (state === "off" || state === "permission") return (
    <div className={cn("flex flex-wrap items-center gap-2 pb-1", TAP_ROW)}>
      <p className={QUIET}>{state === "permission" && !here ? t.permission.away(mac) : t[state].line}</p>
      <a href={DESKTOP_HREF} className={cn(buttonVariants({ size: "xs", variant: "outline" }), TAP)}>{t[state].go}</a>
    </div>
  );
  if (state === "failed") return <p className={QUIET}>{at === null ? t.never : t.since(stamp(at))}</p>;
  return apps.length || linked ? null : <p className={QUIET}>{here ? t.noApps : t.noAppsAway(mac)}</p>;
}

const ROW = "focus-ring flex min-h-8 min-w-0 flex-1 items-center gap-2 rounded px-1 py-1 text-left max-sm:min-h-11 pointer-coarse:min-h-11";
const PRESS = cn(ROW, "hover:bg-accent");
/** The right end of a row: the chevron, and with a mouse free room for the "⋯" to its left, so no text moves or is covered when that appears. A row without a chevron keeps the room too, so all texts end on one line. */
const END = "flex w-3.5 shrink-0 justify-end pointer-fine:w-10.5 pointer-fine:max-sm:w-14.5";
/** With a mouse the "⋯" stands left of the chevron, never over it: a click on the chevron must open the app, not the menu. For a finger it is always there, after the row. */
const MORE = "shrink-0 pointer-fine:absolute pointer-fine:right-4.5 pointer-fine:opacity-0 pointer-fine:group-focus-within/app:opacity-100 pointer-fine:group-hover/app:opacity-100";

/** The app's own icon; its first letter until that has loaded, and where there is none. `far`: the app is of another Mac that gave no icon, so none is asked for. */
function AppIcon({ id, name, far }: { id: string; name: string; far: boolean }) {
  const [state, setIcon] = useState<"waits" | "shown" | "none">("waits");
  const icon = far ? "none" : state;
  const shown = icon === "shown";
  return (
    <span aria-hidden className={cn("relative flex size-5 shrink-0 items-center justify-center rounded text-xs text-muted-foreground", !shown && "bg-muted")}>
      {!shown && [...name][0]!.toUpperCase()}
      {icon !== "none" && (
        <img src={`/api/messages/icon?id=${encodeURIComponent(id)}`} alt="" loading="lazy" onLoad={() => setIcon("shown")} onError={() => setIcon("none")}
          className={cn("absolute inset-0 size-full object-contain", !shown && "opacity-0")} />
      )}
    </span>
  );
}

function AppRow({ app, here, home, beside, unread, main, onHide }: { app: MessagesApp; /** The page is on the Mac that runs this app. */ here: boolean; /** The name of the dashboard's Mac. */ home: string; /** Apps of another Mac are listed too. */ beside: boolean;/** What its badge says; "" says nothing. */ unread: string; /** Gets the row's main part, which can take the focus. */ main: (el: HTMLElement | null) => void; onHide: () => void }) {
  const t = SAY();
  const name = nameOf(app);
  const { web = null, phone = null } = KNOWN.get(app.id) ?? {};
  const [again, setAgain] = useState(() => wasOpened(app.id));
  const [wrong, setWrong] = useState<"blocked" | "failed" | null>(null);
  const opening = useRef(false);
  const row = useRef<HTMLElement | null>(null);
  const retry = useRef<HTMLButtonElement>(null);
  const takeMain = (el: HTMLElement | null) => { row.current = el; main(el); };

  const openHere = async () => {
    if (opening.current) return;
    opening.current = true;
    try {
      await apiJson("POST", "/api/messages/open", { json: { id: app.id } });
      if (retry.current && retry.current === document.activeElement) row.current?.focus(); // it goes with the message
      setWrong(null);
    } catch (e) {
      console.warn(`messages card: opening an app failed: ${whyFailed(e)}`);
      setWrong("failed");
    } finally {
      opening.current = false;
    }
  };
  const openWindow = (address: string) => {
    setWrong(showWindow(app.id, address) === "blocked" ? "blocked" : null);
    setAgain(wasOpened(app.id));
  };

  const touch = touchScreen();
  const link = here || !touch ? null : phone ?? web;
  const press = here ? () => void openHere() : !touch && web ? () => openWindow(web) : null;
  const reopens = again && !!press && !here;
  // From elsewhere a click opens a web page, so beside another Mac's rows this Mac's own say which one they are of.
  const mac = app.from ? t.onOther(app.from.name) : !here && beside && web ? t.onOther(home) : null;
  const old = app.from && app.from.since !== null ? t.asOf(stamp(app.from.since)) : null;
  const under = mac ? null : !press && !link ? t.onMac(home) : reopens ? t.again : null;
  /** Where the second line says on which Mac it is, so what a click does is in the tooltip and the label. */
  const does = !mac || (!press && !link) ? [name] : reopens ? [name, t.again] : [t.open(name)];
  const title = [...does, mac, old].filter(Boolean).join(" · ");
  const label = mac ? [...does, unread, mac, old].filter(Boolean).join(" · ") : undefined;
  const second = mac
    ? <><span className="truncate">{mac}</span>{old && <span className="shrink-0 whitespace-pre"> · {old}</span>}</>
    : under && <span className="truncate">{under}</span>;
  const head = (
    <>
      {/* In a narrow column the words after the number give way first, then the name. */}
      <span className="min-w-0 flex-auto truncate text-sm">{name}</span>
      {unread && <span className={cn("min-w-0 shrink-999 truncate text-xs tabular-nums", isUnread(app) ? "font-medium" : "text-muted-foreground")}>{unread}</span>}
    </>
  );
  const face = (
    <>
      <AppIcon id={app.id} name={name} far={!!app.from && !app.from.icon} />
      {second ? (
        // As wide as the name and the number together: a long number cuts nothing of it, and beside a long name of the Mac the time stays in view.
        <span className="flex min-w-0 flex-1 flex-col">
          <span className="flex min-w-0 items-center gap-2">{head}</span>
          <span className={cn(QUIET, "flex min-w-0")}>{second}</span>
        </span>
      ) : head}
      <span aria-hidden className={END}>{(press || link) && <ChevronRight className="size-3.5 text-muted-foreground" />}</span>
    </>
  );
  return (
    <li className="min-w-0">
      <div className="group/app relative flex min-w-0 items-center">
        {press ? <button ref={takeMain} type="button" title={title} aria-label={label} onClick={press} className={PRESS}>{face}</button>
          : link ? <a ref={takeMain} href={link} title={title} aria-label={label} {...(link === phone ? {} : { target: "_blank", rel: "noopener noreferrer" })} className={PRESS}>{face}</a>
          : <div ref={takeMain} tabIndex={-1} title={title} className={ROW}>{face}</div>}
        <Popover label={t.actions(name)} align="end" trigger={(p) => <button {...p} type="button" aria-label={t.actions(name)} className={cn(CONTROL_BTN, MORE)}><Ellipsis aria-hidden className="size-3.5" /></button>}>
          <MenuRows label={t.actions(name)} items={[{ label: t.hide, icon: EyeOff, onClick: onHide }]} />
        </Popover>
      </div>
      {wrong && (
        <p role="alert" className="px-1 text-xs break-words text-tone-danger-fg">
          <Mark icon={TriangleAlert} />{wrong === "failed" ? t.failed(name) : t.blocked}{" "}
          {wrong === "failed" ? <button ref={retry} type="button" onClick={() => void openHere()} className={cn(LINK, TAP)}>{t.retry}</button>
            : web && <a href={web} target="_blank" rel="noopener noreferrer" className={LINK}>{t.open(name)}</a>}
        </p>
      )}
    </li>
  );
}

/** Whether there can be numbers at all, of this Mac or of his other one; until that is known, nothing is said. */
export const hasApps = (m: Messages): boolean => !!m.data && (m.data.state !== "unsupported" || m.data.apps.length > 0);

/** The apps, or nothing where no computer of his can read them. */
export function MessagesApps({ messages: m }: { messages: Messages }) {
  const t = SAY();
  const { visible, pager } = usePager(m.tally?.rows ?? [], SHOW_MORE_WIDGET);
  const mains = useRef(new Map<string, HTMLElement>());
  const showButton = useRef<HTMLButtonElement>(null);
  /** The row that takes the focus once it is drawn, as what he pressed is gone then; null: the button that brings rows back. */
  const next = useRef<{ row: string | null } | null>(null);
  useLayoutEffect(() => {
    if (!next.current) return;
    const { row } = next.current;
    next.current = null;
    (row === null ? showButton.current : mains.current.get(row))?.focus();
  });
  const stale = <StaleNote what={t.apps} facts={m} onRetry={() => void m.reload()} />;
  if (!m.data || !m.tally || !hasApps(m)) return stale;
  const { data: { apps, here, state, mac = "" }, tally: { rows, hidden } } = m;
  const beside = apps.some((a) => a.from);
  // Nothing of this Mac could be read, and the line above the rows says why: not once more in every row of its own.
  const mute = (state === "permission" || state === "failed") && apps.every((a) => a.from || a.badge === null);
  const hide = (app: MessagesApp) => {
    const at = rows.indexOf(app);
    const stays = (a: MessagesApp) => a.id !== app.id;
    const to = rows.slice(at).find(stays) ?? rows.slice(0, at).findLast(stays);
    next.current = { row: to ? rowKey(to) : null };
    writeHidden([...hiddenIds(), app.id]);
  };
  const showAll = () => {
    const left = hiddenIds().filter((id) => !hidden.includes(id));
    const all = tallyOf(apps, left).rows;
    const first = all.findIndex((a) => hidden.includes(a.id));
    next.current = { row: rowKey(all[first]!) };
    pager.onPage(Math.floor(first / pager.size));
    writeHidden(left);
  };
  return (
    <div className="flex min-w-0 flex-col gap-1">
      {stale}
      <StateLine {...m.data} linked={m.linked} />
      {visible.length > 0 && <ul aria-label={t.list} className="flex min-w-0 flex-col">{visible.map((a) => (
        <AppRow key={rowKey(a)} app={a} here={here && !a.from} home={mac} beside={beside} unread={mute && !a.from ? "" : badgeText(a)} onHide={() => hide(a)} main={(el) => { if (el) mains.current.set(rowKey(a), el); else mains.current.delete(rowKey(a)); }} />
      ))}</ul>}
      <Pager {...pager} label={t.list} />
      {hidden.length > 0 && <button ref={showButton} type="button" onClick={showAll} className={cn(QUIET, LINK, TAP, TAP_SPACE, "self-start")}>{t.hidden(hidden.length)}</button>}
    </div>
  );
}
