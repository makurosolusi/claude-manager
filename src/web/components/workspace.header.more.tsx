import { useCallback, useEffect, useState, type ReactNode } from "react";
import { Activity, Bell, Bot, Ellipsis, ExternalLink, ListChecks, MessagesSquare, Minimize2, MoonStar, NotebookPen, PanelRight, Pencil, Timer, Trash2, Users, type LucideIcon } from "lucide-react";
import { COMPANION_DOCK_ATTR, setCompanionMinimized, useCompanionMode } from "@/components/companion.layer.tsx";
import { JOBS_SHORTCUT, JobsFloat } from "@/components/jobs.float.tsx";
import { LiveDot, type LiveTone } from "@/components/live.dot.tsx";
import { NOTES_SHORTCUT, NotesFloat } from "@/components/notes.float.tsx";
import { CHAT_SHORTCUT, ChatFloat } from "@/components/people.float.tsx";
import { WorkingMenu } from "@/components/presence.menu.tsx";
import { presenceSummary } from "@/components/presence.pill.tsx";
import { REMINDERS_SHORTCUT, RemindersFloat } from "@/components/reminders.float.tsx";
import { SleepPanel } from "@/components/sleep.panel.tsx";
import { sleepOffReason } from "@/components/sleep.toggle.tsx";
import { IconButton } from "@/components/ui/icon.button.tsx";
import { Popover } from "@/components/ui/popover.tsx";
import { Tooltip } from "@/components/ui/tooltip.tsx";
import { closeMenu, DeleteChatDialog, ICON_BTN, MENU_ITEM, type ChatHead } from "@/components/workspace.header.tsx";
import { PANEL_ID, PANEL_TOGGLE_ID } from "@/components/workspace.panel.tsx";
import { useWriteMode } from "@/lib/agent.write.ts";
import { TRAY_SHORTCUT } from "@/lib/chat.tray.ts";
import { cn } from "@/lib/cn.ts";
import { plural } from "@/lib/format.ts";
import { useManagerRows } from "@/lib/managers.list.store.ts";
import { usePhone } from "@/lib/phone.use.ts";
import { isAsleep } from "@/lib/policy.status.ts";
import { WORKING_TRIGGER_ATTR, workingShortcutLabel } from "@/lib/presence.menu.ts";
import { useSleep } from "@/lib/sleep.live.ts";
import { chatWords, FLOAT_STATE_EVENT, jobsWords, notesWords, remindersWords, type FloatName, type FloatState } from "@/lib/workspace.floats.ts";
import { toggleFloat, useFloatBadges, type FloatBadges } from "@/lib/workspace.floats.use.ts";

export const FILES_NAME = "Files and tools";
const FILES_KEY = "⌘B";
const WORKING_KEY = workingShortcutLabel(typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform));
const MORE_ID = "workspace-more";
const WORKING_ID = "workspace-working-toggle";
const SLEEP_ID = "workspace-sleep-toggle";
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
  companionAway: boolean;
  /** Notes, Reminders and the side panel are entries too. */
  phone: boolean;
}
type MarkId = "notes" | "reminders" | "overview" | "working" | "messages" | "jobs" | "sleep" | "companion";
export interface MoreMark { id: MarkId; words: string; tone: LiveTone }

/** The entries with news, in menu order: each gets a dot, and together they put one on the More button. */
export function moreMarks({ live, presence, busy, badges: b, asleep, companionAway, phone }: MoreFacts): MoreMark[] {
  const all: (MoreMark | false)[] = [
    phone && b.notes > 0 && { id: "notes", words: plural(b.notes, "changed note"), tone: "neutral" },
    phone && b.open > 0 && { id: "reminders", words: b.due > 0 ? plural(b.due, "due reminder") : plural(b.open, "open reminder"), tone: b.due > 0 ? "warning" : "neutral" },
    live && { id: "overview", words: "this chat is working", tone: "info" },
    busy && { id: "working", words: presence, tone: "info" },
    b.chat > 0 && { id: "messages", words: plural(b.chat, "unread message"), tone: "info" },
    b.jobs.running > 0 ? { id: "jobs", words: plural(b.jobs.running, "running job"), tone: "info" } : b.jobs.failed && { id: "jobs", words: "a job failed", tone: "danger" },
    asleep === true && { id: "sleep", words: "sleep mode is on", tone: "neutral" },
    companionAway && { id: "companion", words: "the companion is hidden", tone: "neutral" },
  ];
  return all.filter((m) => m !== false);
}

/** The More button's name: "More", then what is new behind it. */
export const moreLabel = (marks: readonly MoreMark[]): string => (marks.length ? `More: ${marks.map((m) => m.words).join(", ")}` : "More");

const TONE_ORDER: LiveTone[] = ["danger", "warning", "info"];
const worstTone = (marks: readonly MoreMark[]): LiveTone => TONE_ORDER.find((t) => marks.some((m) => m.tone === t)) ?? "neutral";

interface EntryProps { id: string; icon: LucideIcon; name: string; /** The state in words; read out with the name, and shown when `quiet` is not set. */ state?: string; quiet?: boolean; mark?: LiveTone; kbd?: string; danger?: boolean; popup?: "dialog"; onSelect: () => void }
/** One entry of the More menu: icon, name, its state in words, a dot when it has news, its shortcut. */
export function MoreEntry({ id, icon: Icon, name, state, quiet, mark, kbd, danger, popup, onSelect }: EntryProps) {
  return (
    <button type="button" role="menuitem" data-more={id} aria-haspopup={popup} aria-label={state ? `${name}: ${state}` : name} aria-keyshortcuts={kbd?.replace("⌘", "Meta+").replace("⌥", "Alt+").replace("⇧", "Shift+")}
      className={cn(MENU_ITEM, danger && "text-tone-danger-fg")} onClick={(e) => closeMenu(e, onSelect)}>
      <Icon aria-hidden className={cn("size-4 flex-none", !danger && "text-muted-foreground")} />
      <span className="flex-none">{name}</span>
      <span className="min-w-0 flex-1 truncate text-right text-xs text-muted-foreground">{quiet ? "" : state}</span>
      {mark && <span data-more-dot="entry" className="flex-none"><LiveDot tone={mark} label="" pulse={false} /></span>}
      {kbd && <kbd className="flex-none font-sans text-xs text-muted-foreground max-sm:hidden">{kbd}</kbd>}
    </button>
  );
}

const Group = ({ label, children }: { label: string; children: ReactNode }) => <div role="group" aria-label={label} className="border-b py-1 empty:hidden last:border-b-0">{children}</div>;
/** "3 open" out of "Reminders: 3 open": the entry has the name already. */
const stateOf = (words: string) => words.slice(words.indexOf(": ") + 2);

export interface MoreProps extends Pick<ChatHead, "overview" | "openBoard"> {
  facts: MoreFacts;
  /** Link to the manager page of this chat (the technical view). */
  details?: string;
  onRename?: () => void;
  onDelete?: () => void;
  minimize?: () => void;
  panel?: { open: boolean; toggle: () => void };
}

/** The header's More button and menu: what to look at, how the page behaves, then this chat. */
export function MoreMenu({ facts, overview, openBoard, details, onRename, onDelete, minimize, panel }: MoreProps) {
  const [asking, setAsking] = useState(false);
  const { badges: b, phone, asleep } = facts;
  const marks = moreMarks(facts);
  const mark = (id: MarkId) => marks.find((m) => m.id === id)?.tone;
  const label = moreLabel(marks);
  const open = (name: FloatName) => () => toggleFloat(name);
  return (
    <>
      <Popover align="end" label="More" trigger={(p) => (
        <Tooltip side="bottom" content={label} suppressed={p["aria-expanded"]}>
          <button type="button" id={MORE_ID} aria-haspopup="menu" aria-label={label} {...p} {...{ [COMPANION_DOCK_ATTR]: "" }} className={cn(ICON_BTN, "relative @4xl:w-auto @4xl:gap-1.5 @4xl:px-2.5 @4xl:text-sm")}>
            <Ellipsis aria-hidden className="size-4" /><span aria-hidden className="hidden @4xl:inline">More</span>
            {marks.length > 0 && <span data-more-dot="button" className="absolute top-1 right-1 inline-flex rounded-full ring-2 ring-background max-sm:top-2 max-sm:right-2"><LiveDot tone={worstTone(marks)} label="" pulse={false} /></span>}
          </button>
        </Tooltip>
      )}>
        <div role="menu" aria-label="More" className="w-80 max-w-full">
          <Group label="Open">
            {phone && <MoreEntry id="notes" icon={NotebookPen} name="Notes" state={stateOf(notesWords(b.notes))} quiet={!mark("notes")} mark={mark("notes")} onSelect={open("notes")} />}
            {phone && <MoreEntry id="reminders" icon={Bell} name="Reminders" state={stateOf(remindersWords(b))} quiet={!mark("reminders")} mark={mark("reminders")} onSelect={open("reminders")} />}
            {phone && panel && <MoreEntry id="files" icon={PanelRight} name={FILES_NAME} state={panel.open ? "open" : undefined} onSelect={panel.toggle} />}
            {overview && <MoreEntry id="overview" icon={Activity} name="Overview" state={overview.open ? "shown" : "hidden"} mark={mark("overview")} popup={overview.docked ? undefined : "dialog"} onSelect={overview.toggle} />}
            <MoreEntry id="working" icon={Users} name="Working now" state={facts.presence} mark={mark("working")} kbd={WORKING_KEY} popup="dialog" onSelect={() => press(WORKING_ID)} />
            <MoreEntry id="messages" icon={MessagesSquare} name="Messages" state={stateOf(chatWords(b.chat))} quiet={!mark("messages")} mark={mark("messages")} kbd={CHAT_SHORTCUT} onSelect={open("chat")} />
            <MoreEntry id="jobs" icon={Timer} name="Jobs" state={stateOf(jobsWords(b.jobs))} quiet={!mark("jobs")} mark={mark("jobs")} kbd={JOBS_SHORTCUT} onSelect={open("jobs")} />
          </Group>
          <Group label="Page">
            {asleep !== null && <MoreEntry id="sleep" icon={MoonStar} name="Sleep mode" state={asleep ? "on" : "off"} mark={mark("sleep")} popup="dialog" onSelect={() => press(SLEEP_ID)} />}
            {facts.companionAway && <MoreEntry id="companion" icon={Bot} name="Show companion" mark={mark("companion")} onSelect={() => setCompanionMinimized(false)} />}
          </Group>
          <Group label="This chat">
            {openBoard && <MoreEntry id="board" icon={ListChecks} name="Open Work board" onSelect={openBoard} />}
            {minimize && <MoreEntry id="minimize" icon={Minimize2} name="Minimize chat" kbd={TRAY_SHORTCUT} onSelect={minimize} />}
            {onRename && <MoreEntry id="rename" icon={Pencil} name="Rename" onSelect={onRename} />}
            {details && <a role="menuitem" data-more="details" href={details} className={MENU_ITEM}><ExternalLink aria-hidden className="size-4 text-muted-foreground" />Open technical view</a>}
            {onDelete && <MoreEntry id="delete" icon={Trash2} name="Delete" danger onSelect={() => setAsking(true)} />}
          </Group>
        </div>
      </Popover>
      {onDelete && <DeleteChatDialog open={asking} onCancel={() => setAsking(false)} onConfirm={() => { setAsking(false); onDelete(); }} />}
    </>
  );
}

/** A panel that opens under More, from its entry or its shortcut. Its own trigger is an invisible spot there and hands the focus to More. */
function UnderMore({ id, label, attrs, children }: { id: string; label: string; attrs?: Record<string, string>; children: ReactNode }) {
  return (
    <Popover align="end" label={label} trigger={(p) => (
      <button type="button" id={id} tabIndex={-1} aria-hidden="true" onFocus={focusMore} {...attrs} {...p} className="pointer-events-none absolute right-0 bottom-0 size-0 overflow-hidden" />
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

/** The header beside the title: Notes, Reminders, Files and tools, More. On a phone only More, which then holds the other three. */
export function HeaderTools({ live, ...menu }: Omit<MoreProps, "facts"> & { live: boolean }) {
  const [version, setVersion] = useState(0);
  const refresh = useCallback(() => setVersion((v) => v + 1), []);
  const { badges, jobs, tick } = useFloatBadges(version);
  const managers = useManagerRows() ?? [];
  const who = presenceSummary(managers, Date.now());
  const { state: sleep } = useSleep();
  const asleep = sleep ? isAsleep(sleep.sleep) : null;
  const writable = useWriteMode();
  const companionAway = useCompanionMode() === "min";
  const phone = usePhone();
  useFocusBack();
  const { panel } = menu;
  return (
    <div className="relative flex flex-none items-center gap-1 sm:[--spacing-hit:2.25rem]">
      <div className={`${WORDED} @4xl:[&_button]:after:content-['Notes']`}><NotesFloat badge={badges.notes} /></div>
      <div className={`${WORDED} @4xl:[&_button]:after:content-['Reminders']`}><RemindersFloat badge={badges} tick={tick} refresh={refresh} /></div>
      {panel && !phone && (
        <IconButton id={PANEL_TOGGLE_ID} label={FILES_NAME} kbd={FILES_KEY} pressed={panel.open} aria-expanded={panel.open} aria-controls={PANEL_ID} onClick={panel.toggle} className="@4xl:w-auto @4xl:gap-1.5 @4xl:px-2.5 @4xl:text-sm">
          <PanelRight aria-hidden className="size-4" /><span aria-hidden className="hidden @4xl:inline">{FILES_NAME}</span>
        </IconButton>
      )}
      {/* Messages and Jobs keep their panel and shortcut; their buttons are entries in More now. */}
      <div data-parked="" className="contents [&>span]:hidden">
        <ChatFloat />
        <JobsFloat badge={badges.jobs} data={jobs} refresh={refresh} />
      </div>
      <MoreMenu {...menu} facts={{ live, presence: who.text, busy: who.live, badges, asleep, companionAway, phone }} />
      {/* The app hides its top bar here, so the working menu (and its shortcut) lives in this header. */}
      <UnderMore id={WORKING_ID} label="Working now" attrs={{ [WORKING_TRIGGER_ATTR]: "" }}><WorkingMenu managers={managers} /></UnderMore>
      {sleep && asleep !== null && <UnderMore id={SLEEP_ID} label="Sleep mode"><SleepPanel state={sleep} asleep={asleep} blockedBy={sleepOffReason(writable, sleep.blocker)} /></UnderMore>}
    </div>
  );
}
