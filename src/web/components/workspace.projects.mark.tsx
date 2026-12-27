import { Fragment, type ReactElement } from "react";
import { Hammer, MessageCircleWarning, Pause, TriangleAlert, type LucideIcon } from "lucide-react";
import { ActMark } from "@/components/act.mark.tsx";
import { AgentAvatar } from "@/components/agent.avatar.tsx";
import { hasFace, isPerson, ManagerAvatar } from "@/components/manager.avatar.tsx";
import type { ManagerState } from "@/managers/manager.drawing.ts";
import { RelativeTime } from "@/components/relative.time.tsx";
import { StateBadge, type StateMotion } from "@/components/state.badge.tsx";
import { botIcon } from "@/lib/bot.persona.ts";
import { cn } from "@/lib/cn.ts";
import { TONE_CLASSES, type ToneKey } from "@/lib/color.tokens.ts";
import { familyOf, type Markers, type ProjectNode } from "@/lib/workspace.sidebar.model.ts";
import { MARKS, markOf, STATE_SAY, type Mark } from "@/lib/workspace.sidebar.words.ts";
import type { WorkView } from "../../board/work.state.ts";
import { words } from "../../lang/lang.ts";

const SAY = words(
  { spoken: { working: ", working", waiting: ", waiting for you", failed: ", stopped by an error", paused: ", paused" }, unread: "Unread", unreadN: (n: number) => `${n} unread ${n === 1 ? "chat" : "chats"}`, connected: "Connected" },
  { spoken: { working: ", bekerja", waiting: ", menunggu Anda", failed: ", berhenti karena error", paused: ", dijeda" }, unread: "Belum dibaca", unreadN: (n) => `${n} chat belum dibaca`, connected: "Terhubung" },
);

// The marks of the left column. Four states get the shared state badge: working, waiting on the owner, failed, paused; a project
// with a chat at hand and none of them has a green "idle" cup. Everything else is said in words under the title.

/** Tone, icon and motion as the request rows use them. */
const LOOK: Record<Mark, [ToneKey, LucideIcon, StateMotion?]> = { working: ["info", Hammer, "work"], waiting: ["warning", MessageCircleWarning, "nudge"], failed: ["danger", TriangleAlert], paused: ["warning", Pause] };

export const MARK_TEXT: Record<Mark, string> = { working: TONE_CLASSES[LOOK.working[0]].text, waiting: TONE_CLASSES[LOOK.waiting[0]].text, failed: TONE_CLASSES[LOOK.failed[0]].text, paused: TONE_CLASSES[LOOK.paused[0]].text };

const nameOf = (mark: Mark): string => (mark === "paused" ? STATE_SAY().pausedMark : STATE_SAY()[mark]);

/** A mark; `alone` when no words stand beside it, so it is named for screen readers. */
export function StateMark({ mark, alone }: { mark: Mark; alone?: boolean }) {
  const name = alone ? { role: "img", "aria-label": nameOf(mark) } : { "aria-hidden": true };
  const [tone, Icon, motion] = LOOK[mark];
  return <span data-mark={mark} {...name} className="inline-flex flex-none"><StateBadge tone={tone} Icon={Icon} motion={motion} size="sm" /></span>;
}

/** The mark a group header, a strip tile or the bell shows for many chats: the most urgent. */
export const markOfAll = (m: Markers): Mark | null => (m.needs ? "waiting" : m.failed ? "failed" : m.working ? "working" : null);
/** Its words, for names: ", waiting for you". */
export const spoken = (mark: Mark | null): string => (mark ? SAY().spoken[mark] : "");

export const UnreadDot = () => <span role="img" aria-label={SAY().unread} title={SAY().unread} className="size-1.5 flex-none rounded-full bg-primary" />;
/** How many chats of a project or group are unread: a number, not a bare dot. */
export const UnreadCount = ({ n }: { n: number }) => (n > 0
  ? <span role="img" aria-label={SAY().unreadN(n)} title={SAY().unreadN(n)} className="flex-none rounded-full bg-primary px-1.5 text-[10px] leading-4 font-semibold text-primary-foreground tabular-nums">{n}</span>
  : <UnreadDot />);

/** The unread chats of these projects, their worktrees included. */
export const unreadIn = (nodes: readonly ProjectNode[]): number => nodes.flatMap(familyOf).flatMap((n) => n.chats).filter((c) => c.unread).length;

/** Every state hidden in a closed group, the most urgent first, each with its number of chats. */
export function HiddenMarks({ states }: { states: readonly WorkView[] }) {
  return MARKS.map((mark) => {
    const n = states.filter((s) => markOf(s) === mark).length;
    return n > 0 && <span key={mark} className="inline-flex flex-none items-center gap-0.5 text-[11px] font-normal tabular-nums"><StateMark mark={mark} alone /><span className={MARK_TEXT[mark]}>{n}</span></span>;
  });
}
/** A project with a chat at hand and nothing to say about it. */
export const ReadyDot = () => <span role="img" aria-label={SAY().connected} title={SAY().connected} className="inline-flex flex-none"><ActMark act="idle" size={12} still className="text-tone-success-fg" /></span>;

type Who = { animal?: string; name: string; /** Draws the face where no animal is known. */ role?: string };

/** The row's mark as a person's face shows it; a paused one rests. */
const FACE_STATE: Record<Mark, ManagerState> = { working: "working", waiting: "waiting", failed: "failed", paused: "asleep" };

/** A chat's state as its manager's face shows it: one with nothing going on rests, as on the Team page. */
export function faceStateOf(view: WorkView): ManagerState {
  const mark = markOf(view);
  if (mark) return FACE_STATE[mark];
  return view.state === "idle" || view.state === "paused" ? "asleep" : "still";
}

/** Whose a row is: face and name. A person's face shows the chat's `state` when known, else the row's `mark`. */
export const WhoMark = ({ who, mark, state }: { who: Who; mark?: Mark | null; state?: WorkView }) => <span data-slot="who" className="flex max-w-full flex-none">{who.role && !hasFace(who.animal) && <AgentAvatar role={who.role} icon={botIcon(who.role)} size={16} decorative className="mr-1.5" />}<ManagerAvatar animal={who.animal} call={who.name} size={16} state={state ? faceStateOf(state) : mark ? FACE_STATE[mark] : "still"} name className="min-w-0 truncate text-foreground" /></span>;
/** What goes on, in words, with its mark; `bare` where the row already shows the mark. */
export const StateWords = ({ mark, words, bare }: { mark: Mark | null; words: string; bare?: boolean }) => <span className={cn("flex min-w-0 items-center gap-1", mark && MARK_TEXT[mark])}>{mark && !bare && <StateMark mark={mark} />}<span className="truncate">{words}</span></span>;

/** Parts of one line with a "·" between them, wrapping without ever leaving a dot dangling: each part carries its dot in front, and the dot of a part that wraps falls outside the box. */
export function DotLine({ slot, parts }: { slot: string; parts: readonly (ReactElement | undefined | null | false | "" | 0)[] }) {
  const shown = parts.filter((p): p is ReactElement => !!p);
  if (!shown.length) return null;
  return (
    <span data-slot={slot} className="block min-w-0 overflow-hidden text-xs text-muted-foreground">
      <span className="-ml-3 flex flex-wrap items-center">
        {shown.map((p, n) => <span key={p.key ?? n} className="flex min-w-0 max-w-full items-center"><span aria-hidden className="w-3 flex-none text-center">{n > 0 && "·"}</span>{p}</span>)}
      </span>
    </span>
  );
}

/** The small second line of a row: whose it is, what it does now, a few facts, and how long ago. What does not fit goes on a second line; the name is never cut. */
export function RowMeta({ who, state, mark, words, facts = [], at, bare, tail }: { who?: Who; /** The chat behind `who`. */ state?: WorkView; mark: Mark | null; words: string; facts?: readonly (string | undefined | null | false)[]; at: string | null; bare?: boolean; /** A short fact that is never cut. */ tail?: ReactElement | false }) {
  const rest = facts.filter((f): f is string => !!f).join(" · ");
  const parts = [
    who && <WhoMark key="who" who={who} mark={mark} state={state} />,
    words && <StateWords key="state" mark={mark} words={words} bare={bare || isPerson(who?.animal)} />,
    rest && <span key="facts" className="min-w-0 shrink-[9999] truncate">{rest}</span>,
    tail,
    at && <span key="at" className="flex-none"><RelativeTime iso={at} /></span>,
  ].filter(Boolean);
  if (!parts.length) return null;
  return <span data-slot="meta" className="flex min-w-0 flex-wrap items-center gap-x-1 overflow-hidden text-xs text-muted-foreground">{parts.map((p, n) => <Fragment key={n}>{n > 0 && <span aria-hidden className="flex-none">·</span>}{p}</Fragment>)}</span>;
}
