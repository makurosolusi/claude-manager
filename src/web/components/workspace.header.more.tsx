import { useCallback, useEffect, useLayoutEffect, useState, useSyncExternalStore, type ReactNode } from "react";
import { Activity, BellRing, Bot, Check, Clock, Ellipsis, ListChecks, MessagesSquare, MoonStar, NotebookPen, PanelRight, Timer, Users, type LucideIcon } from "lucide-react";
import { REQUESTS_NAME, requestsShown, requestsToggleHref } from "@/components/requests.toggle.tsx";
import { parseHash } from "@/lib/hash.route.ts";
import { NAV_ICON } from "@/lib/icon.map.ts";
import { tasksPlace, toggleHref } from "@/lib/tasks.route.ts";
import { ActMark } from "@/components/act.mark.tsx";
import { BreakButton } from "@/components/break.button.tsx";
import { ToneSign } from "@/components/workspace.composer.menu.tsx";
import { COMPANION_DOCK_ATTR, setCompanionMinimized, useCompanionMode } from "@/components/companion.layer.tsx";
import { InstallEntry } from "@/components/install.app.tsx";
import { JobsFloat } from "@/components/jobs.float.tsx";
import { LiveDot, type LiveTone } from "@/components/live.dot.tsx";
import { NotesFloat } from "@/components/notes.float.tsx";
import { ChatFloat } from "@/components/people.float.tsx";
import { WorkingMenu } from "@/components/presence.menu.tsx";
import { presenceSummary } from "@/components/presence.pill.tsx";
import { RemindersFloat } from "@/components/reminders.float.tsx";
import { TalkPill } from "@/components/talk.pill.tsx";
import { WakePill } from "@/components/wake.pill.tsx";
import { SleepPanel } from "@/components/sleep.panel.tsx";
import { sleepOffReason } from "@/components/sleep.toggle.tsx";
import { IconButton } from "@/components/ui/icon.button.tsx";
import { Popover } from "@/components/ui/popover.tsx";
import { Tooltip } from "@/components/ui/tooltip.tsx";
import { ChatMenuItems, DeleteChatDialog, type ChatActions } from "@/components/workspace.chat.menu.tsx";
import { HeaderBadge } from "@/components/workspace.float.shell.tsx";
import { closeMenu, ICON_BTN, MENU_ITEM, type ChatHead } from "@/components/workspace.header.tsx";
import { PANEL_ID, PANEL_TOGGLE_ID } from "@/components/workspace.panel.ui.tsx";
import { useWriteMode } from "@/lib/agent.write.ts";
import { cn } from "@/lib/cn.ts";
import { TONE_CLASSES } from "@/lib/color.tokens.ts";
import { fmtInt, plural } from "@/lib/format.ts";
import { words } from "../../lang/lang.ts";
import { useManagerRows, useManagersUnread } from "@/lib/managers.list.store.ts";
import { usePhone } from "@/lib/phone.use.ts";
import { isAsleep } from "@/lib/policy.status.ts";
import { isRunning, WORKING_TRIGGER_ATTR } from "@/lib/presence.menu.ts";
import { useSleep } from "@/lib/sleep.live.ts";
import { watchWidth } from "@/lib/workspace.layout.ts";
import { badgeText, chatWords, FLOAT_LABEL, FLOAT_STATE_EVENT, jobsWords, notesWords, remindersWords, type FloatName, type FloatState } from "@/lib/workspace.floats.ts";
import { toggleFloat, useFloatBadges, type FloatBadges } from "@/lib/workspace.floats.use.ts";
import { ariaKeys, useKeyLabel, type ActionId } from "@/lib/shortcuts.keys.ts";

const SAY = words(
  {
    files: "Files and tools", more: "More", moreOf: (what: string) => `More: ${what}`, open: "Open", page: "Page",
    note: (n: number) => plural(n, "changed note"), due: (n: number) => plural(n, "due reminder"), reminder: (n: number) => plural(n, "open reminder"),
    chatWorks: "this chat is working", unread: (n: number) => plural(n, "unread message"), jobs: (n: number) => plural(n, "running job"), jobFailed: "a job failed", asleep: "sleep mode is on",
    notes: "Notes", reminders: "Reminders", overview: "Overview", working: "Working now", sleep: "Sleep mode", companion: "Show companion",
    panel: "open", shown: "shown", hidden: "hidden", on: "on", off: "off", tasks: "Tasks", notesWord: "@4xl:[&_button]:after:content-['Notes']", remindersWord: "@4xl:[&_button]:after:content-['Reminders']",
  },
  {
    files: "File dan tool", more: "Lainnya", moreOf: (what) => `Lainnya: ${what}`, open: "Buka", page: "Halaman",
    note: (n) => `${fmtInt(n)} catatan berubah`, due: (n) => `${fmtInt(n)} pengingat jatuh tempo`, reminder: (n) => `${fmtInt(n)} pengingat terbuka`,
    chatWorks: "chat ini sedang bekerja", unread: (n) => `${fmtInt(n)} pesan belum dibaca`, jobs: (n) => `${fmtInt(n)} jadwal berjalan`, jobFailed: "ada jadwal yang gagal", asleep: "mode tidur aktif",
    notes: "Notes", reminders: "Reminders", overview: "Overview", working: "Sedang berjalan", sleep: "Mode tidur", companion: "Tampilkan pendamping",
    panel: "terbuka", shown: "tampil", hidden: "tersembunyi", on: "aktif", off: "mati", tasks: "Tasks", notesWord: "@4xl:[&_button]:after:content-['Notes']", remindersWord: "@4xl:[&_button]:after:content-['Reminders']",
  },
);

/** The name of the side panel and of its button. */
export const filesName = (): string => SAY().files;
const MORE_ID = "workspace-more";
const WORKING_ID = "workspace-working-toggle";
const SLEEP_ID = "workspace-sleep-toggle";
const WORKING_ICON_ID = "workspace-working-icon";
const SLEEP_ICON_ID = "workspace-sleep-icon";
/** Header width from which the five icons stand beside Notes, Reminders, Files and More with about 280 px left for the title. */
const ICONS_MIN_PX = 660;
const focusMore = () => document.getElementById(MORE_ID)?.focus();
const press = (id: string) => document.getElementById(id)?.click();

/** What the More button and its entries tell. */
export interface MoreFacts {
  /** The chat on screen works. */
  live: boolean;
  /** Who works across all projects, in words ("1 working · 2 workers"), and whether anyone does. */
  presence: string;
  busy: boolean;
  badges: FloatBadges;
  /** Null until the sleep state is known: no entry yet. */
  asleep: boolean | null;
  /** He put the companion away: an entry brings it back. His choice, so never news. */
  companionAway: boolean;
  /** Notes, Reminders and the side panel are entries too. */
  phone: boolean;
  /** The header has room: the Overview, who works, Messages, Schedule and Sleep are icons there and no entries here. */
  icons?: boolean;
  /** Managers at work, for the number on their icon. */
  atWork: number;
}
type MarkId = "notes" | "reminders" | "overview" | "working" | "messages" | "jobs" | "sleep";
export interface MoreMark { id: MarkId; words: string; tone: LiveTone }

/** The entries with news, in menu order: each gets a dot, and together they put one on the More button. */
export function moreMarks({ live, presence, busy, badges: b, asleep, phone, icons }: MoreFacts): MoreMark[] {
  if (icons) return []; // each is told on its own icon
  const t = SAY();
  const all: (MoreMark | false)[] = [
    phone && b.notes > 0 && { id: "notes", words: t.note(b.notes), tone: "neutral" },
    phone && b.open > 0 && { id: "reminders", words: b.due > 0 ? t.due(b.due) : t.reminder(b.open), tone: b.due > 0 ? "warning" : "neutral" },
    live && { id: "overview", words: t.chatWorks, tone: "info" },
    busy && { id: "working", words: presence, tone: "info" },
    b.chat > 0 && { id: "messages", words: t.unread(b.chat), tone: "info" },
    b.jobs.running > 0 ? { id: "jobs", words: t.jobs(b.jobs.running), tone: "info" } : b.jobs.failed && { id: "jobs", words: t.jobFailed, tone: "danger" },
    asleep === true && { id: "sleep", words: t.asleep, tone: "neutral" },
  ];
  return all.filter((m) => m !== false);
}

/** The More button's name: "More", then what is new behind it. */
export const moreLabel = (marks: readonly MoreMark[]): string => (marks.length ? SAY().moreOf(marks.map((m) => m.words).join(", ")) : SAY().more);

const TONE_ORDER: LiveTone[] = ["danger", "warning", "info"];
const worstTone = (marks: readonly MoreMark[]): LiveTone => TONE_ORDER.find((t) => marks.some((m) => m.tone === t)) ?? "neutral";

interface EntryProps { id: string; icon: LucideIcon; name: string; /** The state in words; read out with the name, and shown when `quiet` is not set. */ state?: string; quiet?: boolean; mark?: LiveTone; /** The action the entry does: its cap shows the key that works now. */ keyId?: ActionId; popup?: "dialog"; /** A view that is on or off: ticked while it shows. */ checked?: boolean; disabled?: boolean; onSelect: () => void }
/** The entries whose news in the info tone is work going on. */
const AT_WORK: ReadonlySet<string> = new Set(["overview", "working", "jobs"]);
/** The picture of an entry's news: work going on moves, a due reminder is a time, the rest follow their tone. */
function entrySign(id: string, tone: LiveTone): ReactNode {
  if (tone === "info" && AT_WORK.has(id)) return <ActMark act="think" />;
  if (tone === "warning" && id === "reminders") return <Clock aria-hidden className={cn("size-3.5 shrink-0", TONE_CLASSES.warning.text)} />;
  return <ToneSign tone={tone} />;
}
/** One entry of the More menu: icon, name, its state in words, a mark when it has news, its shortcut. */
export function MoreEntry({ id, icon: Icon, name, state, quiet, mark, keyId, popup, checked, disabled, onSelect }: EntryProps) {
  const key = useKeyLabel(keyId);
  return (
    <button type="button" role={checked === undefined ? "menuitem" : "menuitemradio"} aria-checked={checked} disabled={disabled} data-more={id} aria-haspopup={popup} aria-label={state ? `${name}: ${state}` : name} aria-keyshortcuts={keyId && ariaKeys(keyId)}
      className={cn(MENU_ITEM, "disabled:opacity-50")} onClick={(e) => closeMenu(e, onSelect)}>
      <Icon aria-hidden className="size-4 flex-none text-muted-foreground" />
      <span className="flex-none">{name}</span>
      <span className="min-w-0 flex-1 truncate text-right text-xs text-muted-foreground">{quiet ? "" : state}</span>
      {mark && <span data-more-dot="entry" className="flex flex-none">{entrySign(id, mark)}</span>}
      {checked && <Check aria-hidden className="size-4 flex-none" />}
      {key && <kbd className="flex-none font-sans text-xs text-muted-foreground max-sm:hidden [@media(pointer:coarse)]:hidden">{key}</kbd>}
    </button>
  );
}

const onHash = (fn: () => void) => (addEventListener("hashchange", fn), () => removeEventListener("hashchange", fn));
const hashNow = () => (typeof location === "undefined" ? "" : location.hash);

/** Tasks and My requests beside the chat: each opens its view and, chosen again, goes back to that chat, replacing the entry so Back does not reopen it. */
function BesideChat() {
  const { params } = parseHash(useSyncExternalStore(onHash, hashNow, hashNow));
  const go = (open: boolean, href: string) => () => { if (open) location.replace(href); else location.hash = href; };
  const tasks = tasksPlace(params) !== "off";
  const requests = requestsShown(params);
  return (
    <>
      <MoreEntry id="tasks" icon={ListChecks} name={SAY().tasks} checked={tasks} onSelect={go(tasks, toggleHref(params))} />
      <MoreEntry id="requests" icon={NAV_ICON.requests} name={REQUESTS_NAME().requests} checked={requests} onSelect={go(requests, requestsToggleHref(params))} />
    </>
  );
}

const Group = ({ label, children }: { label: string; children: ReactNode }) => <div role="group" aria-label={label} className="border-b py-1 empty:hidden last:border-b-0">{children}</div>;
/** "3 open" out of "Reminders: 3 open": the entry has the name already. */
const stateOf = (words: string) => words.slice(words.indexOf(": ") + 2);

export interface MoreProps extends Pick<ChatHead, "overview" | "openBoard"> {
  facts: MoreFacts;
  /** What can be done with the chat on screen; absent when there is none. */
  chat?: ChatActions;
  panel?: { open: boolean; toggle: () => void };
}

/** The header's More button and menu: what to look at, how the page behaves, then this chat. */
export function MoreMenu({ facts, overview, openBoard, chat, panel }: MoreProps) {
  const [asking, setAsking] = useState(false);
  const onDelete = chat?.onDelete;
  const { badges: b, phone, asleep, icons } = facts;
  const marks = moreMarks(facts);
  const mark = (id: MarkId) => marks.find((m) => m.id === id)?.tone;
  const label = moreLabel(marks);
  const open = (name: FloatName) => () => toggleFloat(name);
  const t = SAY();
  return (
    <>
      <Popover align="end" label={t.more} trigger={(p) => (
        <Tooltip side="bottom" content={label} suppressed={p["aria-expanded"]}>
          <button type="button" id={MORE_ID} aria-haspopup="menu" aria-label={label} {...p} {...{ [COMPANION_DOCK_ATTR]: "" }} className={cn(ICON_BTN, "relative @4xl:w-auto @4xl:gap-1.5 @4xl:px-2.5 @4xl:text-sm")}>
            <Ellipsis aria-hidden className="size-4" /><span aria-hidden className="hidden @4xl:inline">{t.more}</span>
            {marks.length > 0 && <span data-more-dot="button" className="absolute top-1 right-1 inline-flex rounded-full ring-2 ring-background max-sm:top-2 max-sm:right-2"><LiveDot tone={worstTone(marks)} label="" pulse={false} /></span>}
          </button>
        </Tooltip>
      )}>
        <div role="menu" aria-label={t.more} className="w-80 max-w-full">
          <Group label={t.open}>
            {phone && <MoreEntry id="notes" icon={NotebookPen} name={t.notes} state={stateOf(notesWords(b.notes))} quiet={!mark("notes")} mark={mark("notes")} onSelect={open("notes")} />}
            {phone && <MoreEntry id="reminders" icon={BellRing} name={t.reminders} state={stateOf(remindersWords(b))} quiet={!mark("reminders")} mark={mark("reminders")} onSelect={open("reminders")} />}
            {phone && panel && <MoreEntry id="files" icon={PanelRight} name={t.files} state={panel.open ? t.panel : undefined} onSelect={panel.toggle} />}
            {!icons && <>
            {overview && <MoreEntry id="overview" icon={Activity} name={t.overview} state={overview.open ? t.shown : t.hidden} mark={mark("overview")} popup={overview.docked ? undefined : "dialog"} onSelect={overview.toggle} />}
            <MoreEntry id="working" icon={Users} name={t.working} state={facts.presence} mark={mark("working")} keyId="working" popup="dialog" onSelect={() => press(WORKING_ID)} />
            <MoreEntry id="messages" icon={MessagesSquare} name={FLOAT_LABEL.chat} state={stateOf(chatWords(b.chat))} quiet={!mark("messages")} mark={mark("messages")} keyId="messages" onSelect={open("chat")} />
            <MoreEntry id="jobs" icon={Timer} name={FLOAT_LABEL.jobs} state={stateOf(jobsWords(b.jobs))} quiet={!mark("jobs")} mark={mark("jobs")} keyId="jobs" onSelect={open("jobs")} />
            </>}
            <BesideChat />
          </Group>
          <Group label={t.page}>
            {!icons && asleep !== null && <MoreEntry id="sleep" icon={MoonStar} name={t.sleep} state={asleep ? t.on : t.off} mark={mark("sleep")} popup="dialog" onSelect={() => press(SLEEP_ID)} />}
            {facts.companionAway && <MoreEntry id="companion" icon={Bot} name={t.companion} onSelect={() => setCompanionMinimized(false)} />}
            <InstallEntry />
          </Group>
          {(chat || openBoard) && <ChatMenuItems chat={{ ...chat, onBoard: openBoard, onDelete: onDelete && (() => setAsking(true)) }} />}
        </div>
      </Popover>
      {onDelete && <DeleteChatDialog open={asking} onCancel={() => setAsking(false)} onConfirm={() => { setAsking(false); onDelete(); }} />}
    </>
  );
}

/** The icons a roomy header shows beside the title: the Overview, who works, Messages, Schedule and Sleep, each with its number and its state by name. `working` and `sleep` are the panels that open under theirs. */
export function HeaderIcons({ facts, overview, messages, jobs, working, sleep }: Pick<MoreProps, "overview" | "facts"> & { messages: ReactNode; jobs: ReactNode; working: ReactNode; sleep: ReactNode }) {
  const t = SAY();
  const { asleep } = facts;
  return (
    <div data-header-icons="" className="contents">
      {overview && <IconButton label={`${t.overview}: ${overview.open ? t.shown : t.hidden}`} pressed={overview.open} onClick={overview.toggle} className="relative"><Activity aria-hidden className="size-4" />{facts.live && <><ActMark act="think" size={10} className="absolute top-0.5 right-0.5" /><span className="sr-only">{t.chatWorks}</span></>}</IconButton>}
      <span className="relative inline-flex">
        <IconButton id={WORKING_ICON_ID} label={`${t.working}: ${facts.presence}`} keyId="working" aria-haspopup="dialog" onClick={() => press(WORKING_ID)} className="relative"><Users aria-hidden className="size-4" /><HeaderBadge mark={facts.atWork > 0 ? { text: badgeText(facts.atWork), tone: "neutral" } : null} /></IconButton>
        {working}
      </span>
      {messages}
      {jobs}
      {asleep !== null && (
        <span className="relative inline-flex">
          <IconButton id={SLEEP_ICON_ID} label={`${t.sleep}: ${asleep ? t.on : t.off}`} aria-haspopup="dialog" onClick={() => press(SLEEP_ID)} className={cn("relative", asleep && "bg-tone-info-bg text-tone-info-fg")}><MoonStar aria-hidden className="size-4" /></IconButton>
          {sleep}
        </span>
      )}
    </div>
  );
}

/** Whether the header has room for its icons beside a readable title, measured on the header itself: the panels beside the chat take from it. */
function useRoomy(): [boolean, (el: HTMLElement | null) => void] {
  const [tools, ref] = useState<HTMLElement | null>(null);
  const [roomy, setRoomy] = useState(false);
  useLayoutEffect(() => { const bar = tools?.closest("header"); return bar ? watchWidth(bar, (px) => setRoomy(px >= ICONS_MIN_PX)) : undefined; }, [tools]);
  return [roomy, ref];
}

/** A panel that opens from an icon, from its entry in More or its shortcut. Its own trigger is an invisible spot there and hands the focus to the icon `back`, else to More. */
function Parked({ id, back, label, attrs, children }: { id: string; back: string; label: string; attrs?: Record<string, string>; children: ReactNode }) {
  return (
    <Popover align="end" label={label} trigger={(p) => (
      <button type="button" id={id} tabIndex={-1} aria-hidden="true" onFocus={() => (document.getElementById(back) ?? document.getElementById(MORE_ID))?.focus()} {...attrs} {...p} className="pointer-events-none absolute right-0 bottom-0 size-0 overflow-hidden" />
    )}>{children}</Popover>
  );
}

/** Gives the focus to More when a panel opened from it closes: its own button is not on screen to take it. */
function useFocusBack() {
  useEffect(() => {
    let last: FloatName | null = null;
    const on = (e: Event) => {
      const d = (e as CustomEvent<FloatState>).detail;
      if (d?.open) last = d.name;
      else if (d && last === d.name) {
        last = null;
        if (!document.activeElement || document.activeElement === document.body) focusMore();
      }
    };
    window.addEventListener(FLOAT_STATE_EVENT, on);
    return () => window.removeEventListener(FLOAT_STATE_EVENT, on);
  }, []);
}

/** The header's words beside Notes and Reminders, where the header is wide enough for them. */
const WORDED = "contents max-sm:[&>span]:hidden @4xl:[&_button]:w-auto @4xl:[&_button]:gap-1.5 @4xl:[&_button]:px-2.5 @4xl:[&_button]:text-sm";

/** The header beside the title: a running talk or call listener nothing else shows, with room the icons (`HeaderIcons`), then Notes, Reminders, Files and tools, More, which holds what is not there. On a phone only More. */
export function HeaderTools({ live, ...menu }: Omit<MoreProps, "facts"> & { live: boolean }) {
  const [version, setVersion] = useState(0);
  const refresh = useCallback(() => setVersion((v) => v + 1), []);
  const { badges, jobs, tick } = useFloatBadges(version);
  const managers = useManagerRows() ?? [];
  const who = presenceSummary(managers, Date.now(), useManagersUnread());
  const { state: sleep } = useSleep();
  const asleep = sleep ? isAsleep(sleep.sleep) : null;
  const writable = useWriteMode();
  const companionAway = useCompanionMode() === "min";
  const phone = usePhone();
  useFocusBack();
  const [wide, ref] = useRoomy();
  const icons = wide && !phone;
  const { panel } = menu;
  const facts: MoreFacts = { live, presence: who.text, busy: who.live, atWork: managers.filter((m) => isRunning(m, Date.now())).length, badges, asleep, companionAway, phone, icons };
  // The app hides its top bar here, so the working menu (and its shortcut) lives in this header.
  const working = <Parked id={WORKING_ID} back={WORKING_ICON_ID} label={SAY().working} attrs={{ [WORKING_TRIGGER_ATTR]: "" }}><WorkingMenu managers={managers} /></Parked>;
  const sleeping = sleep && asleep !== null && <Parked id={SLEEP_ID} back={SLEEP_ICON_ID} label={SAY().sleep}><SleepPanel state={sleep} asleep={asleep} blockedBy={sleepOffReason(writable, sleep.blocker)} /></Parked>;
  const messages = <ChatFloat />, schedule = <JobsFloat badge={badges.jobs} data={jobs} refresh={refresh} />;
  return (
    <div className="relative flex flex-none items-center gap-1 sm:[--spacing-hit:2.25rem]" ref={ref}>
      <TalkPill />
      <WakePill />
      {icons && <HeaderIcons facts={facts} overview={menu.overview} messages={messages} jobs={schedule} working={working} sleep={sleeping} />}
      <div className={`${WORDED} ${SAY().notesWord}`}><NotesFloat badge={badges.notes} /></div>
      <div className={`${WORDED} ${SAY().remindersWord}`}><RemindersFloat badge={badges} tick={tick} refresh={refresh} /></div>
      <BreakButton />
      {panel && !phone && (
        <IconButton id={PANEL_TOGGLE_ID} label={filesName()} keyId="files" pressed={panel.open} aria-expanded={panel.open} aria-controls={PANEL_ID} onClick={panel.toggle} className="@4xl:w-auto @4xl:gap-1.5 @4xl:px-2.5 @4xl:text-sm">
          <PanelRight aria-hidden className="size-4" /><span aria-hidden className="hidden @4xl:inline">{filesName()}</span>
        </IconButton>
      )}
      {/* Without room Messages and Schedule keep their panel and shortcut here; their buttons are entries in More. */}
      {!icons && <div data-parked="" className="contents [&>span]:hidden">{messages}{schedule}</div>}
      <MoreMenu {...menu} facts={facts} />
      {!icons && <>{working}{sleeping}</>}
    </div>
  );
}
