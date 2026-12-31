// The upper part of the Messages card: the owner's chat apps with their unread numbers, each a click away.
import { useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import { Ellipsis, EyeOff, TriangleAlert } from "lucide-react";
import { TAP, TAP_SPACE } from "@/components/card.actions.tsx";
import { Pager, usePager } from "@/components/pager.tsx";
import { MenuRows } from "@/components/people.menu.tsx";
import { SHOW_MORE_WIDGET } from "@/components/show.more.tsx";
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
const FORBIDDEN = 403;
const HIDDEN_KEY = "cm-messages-hidden";
const DESKTOP_HREF = hashHref("/desktop");
const KNOWN = new Map(CHAT_APPS.map((a) => [a.id, a]));
/** "99+": more than the icon can say. */
const OVER = /^\d[\d.,]*\+$/;

const SAY = words(
  {
    unread: (n: string) => `${n} unread`, atLeast: (n: string) => `at least ${n} unread`, fresh: "New messages", none: "No unread badge", unreadable: "Couldn't be read",
    one: "unread message", many: "unread messages",
    off: ["Turn on Mouse & keyboard", " to see unread numbers."], permission: ["Accessibility is off", ", so the numbers can't be read."],
    since: (at: string) => `Not known since ${at}.`, never: "Not read yet.", noApps: "No chat app is running on this Mac.",
    list: "Chat apps", apps: "your chat apps", onMac: "Open it on the Mac", again: "Open again", open: (name: string) => `Open ${name}`,
    blocked: "Your browser blocked the window.", failed: (name: string) => `Couldn't open ${name}. Try again, or open it on the Mac itself.`,
    actions: (name: string) => `Actions for ${name}`, hide: "Hide", hidden: (n: number) => `${n} hidden · Show`,
  },
  {
    unread: (n) => `${n} belum dibaca`, atLeast: (n) => `sedikitnya ${n} belum dibaca`, fresh: "Ada pesan baru", none: "Tidak ada tanda baru", unreadable: "Belum diketahui",
    one: "pesan belum dibaca", many: "pesan belum dibaca",
    off: ["Nyalakan Mouse dan keyboard", " untuk melihat angka belum dibaca."], permission: ["Accessibility mati", ", jadi angkanya tidak bisa dibaca."],
    since: (at) => `Tidak diketahui sejak ${at}.`, never: "Belum terbaca.", noApps: "Tidak ada aplikasi chat yang berjalan di Mac ini.",
    list: "Aplikasi chat", apps: "aplikasi chat Anda", onMac: "Buka di Mac-nya", again: "Buka lagi", open: (name) => `Buka ${name}`,
    blocked: "Browser memblokir jendelanya.", failed: (name) => `${name} tidak bisa dibuka. Coba lagi, atau buka langsung di Mac-nya.`,
    actions: (name) => `Aksi untuk ${name}`, hide: "Sembunyikan", hidden: (n) => `${fmtInt(n)} disembunyikan · Tampilkan`,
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
export const isUnread = (a: MessagesApp): boolean => !!a.count || unnumbered(a);
const nameOf = (a: MessagesApp): string => a.name.trim() || a.id;
/** What puts an app above the others: its number, and a badge without one above none. */
const rank = (a: MessagesApp): number => a.count ?? (unnumbered(a) ? Number.parseInt(a.badge!, 10) || 0.5 : 0);

export function tallyOf(apps: readonly MessagesApp[], hidden: readonly string[]): Tally {
  const rows = apps.filter((a) => !hidden.includes(a.id)).sort((a, b) => rank(b) - rank(a) || nameOf(a).localeCompare(nameOf(b)));
  return {
    rows, hidden: apps.filter((a) => hidden.includes(a.id)).map((a) => a.id),
    sum: rows.reduce((n, a) => n + (a.count ?? 0), 0), least: rows.some((a) => a.badge === null || unnumbered(a)),
  };
}

export function badgeText(a: MessagesApp): string {
  const t = SAY();
  if (a.badge === null) return t.unreadable;
  if (a.count) return t.unread(fmtInt(a.count));
  if (unnumbered(a)) return OVER.test(a.badge) ? t.unread(a.badge) : t.fresh;
  return t.none;
}

/** The closed card's words about the apps; `news`: they come before what the bot says. */
export function tallyText({ state, apps }: MessagesAnswer, { rows, sum, least }: Tally): { text: string; news: boolean } {
  const t = SAY();
  if (sum) return { text: least ? t.atLeast(fmtInt(sum)) : t.unread(fmtInt(sum)), news: true };
  const told = rows.find(unnumbered) ?? rows.find((a) => a.badge === null);
  if (told) return { text: badgeText(told), news: true };
  if (!apps.length && (state === "failed" || state === "permission")) return { text: t.unreadable, news: true };
  return { text: rows.length ? t.none : "", news: false };
}

export const tallyCount = ({ sum, least }: Tally): CardCount | undefined => cardCount(sum, SAY().one, SAY().many, { more: least });

/** A page that may not read them (read-only, or not the owner's) has none, which is no error. */
async function readMessages(): Promise<MessagesAnswer> {
  try {
    return await apiJson<MessagesAnswer>("GET", "/api/messages");
  } catch (e) {
    if (e instanceof FilesError && e.status === FORBIDDEN) return { state: "unsupported", at: null, here: false, apps: [] };
    throw e;
  }
}

export interface Messages extends DockRead<MessagesAnswer> { tally: Tally | null }

export function useMessages(on: boolean): Messages {
  const read = useDockRead(readMessages, { on, ms: MESSAGES_POLL_MS, name: "card:messages" });
  const hidden = useSyncExternalStore(watchHidden, readHidden, readHidden);
  return { ...read, tally: read.data && tallyOf(read.data.apps, hidden.split(",")) };
}

const QUIET = "text-xs text-muted-foreground";
const LINK = "focus-ring rounded-sm underline underline-offset-4";

function StateLine({ state, at, apps }: MessagesAnswer) {
  const t = SAY();
  if (state === "off" || state === "permission") return <p className={QUIET}><a href={DESKTOP_HREF} className={LINK}>{t[state][0]}</a>{t[state][1]}</p>;
  if (state === "failed") {
    const today = at !== null && new Date(at).toDateString() === new Date().toDateString();
    return <p className={QUIET}>{at === null ? t.never : t.since(today ? clockAt(at) : fmtTime(at))}</p>;
  }
  return apps.length ? null : <p className={QUIET}>{t.noApps}</p>;
}

const ROW = "focus-ring flex min-h-8 min-w-0 flex-1 items-center gap-2 rounded px-1 py-1 text-left max-sm:min-h-11 pointer-coarse:min-h-11";
const PRESS = cn(ROW, "hover:bg-accent");

function AppRow({ app, here, main, onHide }: { app: MessagesApp; here: boolean; /** Gets the row's main part, which can take the focus. */ main: (el: HTMLElement | null) => void; onHide: () => void }) {
  const t = SAY();
  const name = nameOf(app);
  const { web = null, phone = null } = KNOWN.get(app.id) ?? {};
  const [again, setAgain] = useState(() => wasOpened(app.id));
  const [wrong, setWrong] = useState<{ text: string; link?: boolean } | null>(null);
  const opening = useRef(false);

  const openHere = async () => {
    if (opening.current) return;
    opening.current = true;
    try {
      await apiJson("POST", "/api/messages/open", { json: { id: app.id } });
      setWrong(null);
    } catch (e) {
      console.warn(`messages card: opening an app failed: ${whyFailed(e)}`);
      setWrong({ text: t.failed(name) });
    } finally {
      opening.current = false;
    }
  };
  const openWindow = (address: string) => {
    const blocked = showWindow(app.id, address) === "blocked";
    setWrong(blocked ? { text: t.blocked, link: true } : null);
    setAgain(wasOpened(app.id));
  };

  const touch = touchScreen();
  const link = here || !touch ? null : phone ?? web;
  const press = here ? () => void openHere() : !touch && web ? () => openWindow(web) : null;
  const under = !press && !link ? t.onMac : again && press && !here ? t.again : null;
  const face = (
    <>
      <span aria-hidden className="flex size-5 shrink-0 items-center justify-center rounded bg-muted text-xs text-muted-foreground">{[...name][0]!.toUpperCase()}</span>
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="truncate text-sm">{name}</span>
        {under && <span className={cn(QUIET, "truncate")}>{under}</span>}
      </span>
      <span className={cn("shrink-0 text-xs tabular-nums", isUnread(app) ? "font-medium" : "text-muted-foreground")}>{badgeText(app)}</span>
    </>
  );
  return (
    <li className="min-w-0">
      <div className="flex min-w-0 items-center">
        {press ? <button ref={main} type="button" title={name} onClick={press} className={PRESS}>{face}</button>
          : link ? <a ref={main} href={link} title={name} {...(link === phone ? {} : { target: "_blank", rel: "noopener noreferrer" })} className={PRESS}>{face}</a>
          : <div ref={main} tabIndex={-1} title={name} className={ROW}>{face}</div>}
        <Popover label={t.actions(name)} align="end" trigger={(p) => <button {...p} type="button" aria-label={t.actions(name)} className={cn(CONTROL_BTN, "shrink-0")}><Ellipsis aria-hidden className="size-3.5" /></button>}>
          <MenuRows label={t.actions(name)} items={[{ label: t.hide, icon: EyeOff, onClick: onHide }]} />
        </Popover>
      </div>
      {wrong && (
        <p role="alert" className="px-1 text-xs break-words text-tone-danger-fg">
          <Mark icon={TriangleAlert} />{wrong.text}
          {wrong.link && web && <>{" "}<a href={web} target="_blank" rel="noopener noreferrer" className={LINK}>{t.open(name)}</a></>}
        </p>
      )}
    </li>
  );
}

/** Whether this computer can have the numbers at all; until that is known, nothing is said. */
export const hasApps = (m: Messages): boolean => !!m.data && m.data.state !== "unsupported";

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
  const { data: { apps, here }, tally: { rows, hidden } } = m;
  const hide = (id: string) => {
    const at = rows.findIndex((a) => a.id === id);
    next.current = { row: (rows[at + 1] ?? rows[at - 1])?.id ?? null };
    writeHidden([...hiddenIds(), id]);
  };
  const showAll = () => {
    const left = hiddenIds().filter((id) => !hidden.includes(id));
    const all = tallyOf(apps, left).rows;
    const first = all.findIndex((a) => hidden.includes(a.id));
    next.current = { row: all[first]!.id };
    pager.onPage(Math.floor(first / pager.size));
    writeHidden(left);
  };
  return (
    <div className="flex min-w-0 flex-col gap-1">
      {stale}
      <StateLine {...m.data} />
      {visible.length > 0 && <ul aria-label={t.list} className="flex min-w-0 flex-col">{visible.map((a) => (
        <AppRow key={a.id} app={a} here={here} onHide={() => hide(a.id)} main={(el) => { if (el) mains.current.set(a.id, el); else mains.current.delete(a.id); }} />
      ))}</ul>}
      <Pager {...pager} label={t.list} />
      {hidden.length > 0 && <button ref={showButton} type="button" onClick={showAll} className={cn(QUIET, LINK, TAP, TAP_SPACE, "self-start")}>{t.hidden(hidden.length)}</button>}
    </div>
  );
}
