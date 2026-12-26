import { Fragment, type ReactElement } from "react";
import { Hammer, MessageCircleWarning, TriangleAlert, type LucideIcon } from "lucide-react";
import { AgentAvatar } from "@/components/agent.avatar.tsx";
import { animalOf, ManagerAvatar } from "@/components/manager.avatar.tsx";
import { RelativeTime } from "@/components/relative.time.tsx";
import { StateBadge, type StateMotion } from "@/components/state.badge.tsx";
import { botIcon } from "@/lib/bot.persona.ts";
import { cn } from "@/lib/cn.ts";
import { TONE_CLASSES, type ToneKey } from "@/lib/color.tokens.ts";
import type { Markers } from "@/lib/workspace.sidebar.model.ts";
import { STATE_SAY, type Mark } from "@/lib/workspace.sidebar.words.ts";
import { words } from "../../lang/lang.ts";

const SAY = words(
  { spoken: { working: ", working", waiting: ", waiting on you", failed: ", stopped by an error" }, unread: "Unread", connected: "Connected" },
  { spoken: { working: ", bekerja", waiting: ", menunggu Anda", failed: ", berhenti karena error" }, unread: "Belum dibaca", connected: "Terhubung" },
);

// The marks of the left column. Three states get the shared state badge: working, waiting on the owner, failed; a project with a
// chat at hand and none of them has a faint green dot. Everything else is said in words under the title.

/** Tone, icon and motion as the request rows use them. */
const LOOK: Record<Mark, [ToneKey, LucideIcon, StateMotion?]> = { working: ["info", Hammer, "work"], waiting: ["warning", MessageCircleWarning, "nudge"], failed: ["danger", TriangleAlert] };

export const MARK_TEXT: Record<Mark, string> = { working: TONE_CLASSES[LOOK.working[0]].text, waiting: TONE_CLASSES[LOOK.waiting[0]].text, failed: TONE_CLASSES[LOOK.failed[0]].text };

/** A mark; `alone` when no words stand beside it, so it is named for screen readers. */
export function StateMark({ mark, alone }: { mark: Mark; alone?: boolean }) {
  const name = alone ? { role: "img", "aria-label": STATE_SAY()[mark] } : { "aria-hidden": true };
  const [tone, Icon, motion] = LOOK[mark];
  return <span data-mark={mark} {...name} className="inline-flex flex-none"><StateBadge tone={tone} Icon={Icon} motion={motion} size="sm" /></span>;
}

/** The mark a group header, a strip tile or the bell shows for many chats: the most urgent. */
export const markOfAll = (m: Markers): Mark | null => (m.needs ? "waiting" : m.failed ? "failed" : m.working ? "working" : null);
/** Its words, for names: ", waiting on you". */
export const spoken = (mark: Mark | null): string => (mark ? SAY().spoken[mark] : "");

export const UnreadDot = () => <span role="img" aria-label={SAY().unread} className="size-1.5 flex-none rounded-full bg-primary" />;
/** A project with a chat at hand and nothing to say about it. */
export const ReadyDot = () => <span role="img" aria-label={SAY().connected} title={SAY().connected} className="size-1.5 flex-none rounded-full bg-tone-success/50" />;

type Who = { animal?: string; name: string; /** Draws the face where no animal is known. */ role?: string };

/** Whose a row is: face and name. */
export const WhoMark = ({ who }: { who: Who }) => <span data-slot="who" className="flex max-w-full flex-none">{who.role && !animalOf(who.animal) && <AgentAvatar role={who.role} icon={botIcon(who.role)} size={16} decorative className="mr-1.5" />}<ManagerAvatar animal={who.animal} call={who.name} size={16} name className="min-w-0 truncate text-foreground" /></span>;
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
export function RowMeta({ who, mark, words, facts = [], at, bare, tail }: { who?: Who; mark: Mark | null; words: string; facts?: readonly (string | undefined | null | false)[]; at: string | null; bare?: boolean; /** A short fact that is never cut. */ tail?: ReactElement | false }) {
  const rest = facts.filter((f): f is string => !!f).join(" · ");
  const parts = [
    who && <WhoMark key="who" who={who} />,
    words && <StateWords key="state" mark={mark} words={words} bare={bare} />,
    rest && <span key="facts" className="min-w-0 shrink-[9999] truncate">{rest}</span>,
    tail,
    at && <span key="at" className="flex-none"><RelativeTime iso={at} /></span>,
  ].filter(Boolean);
  if (!parts.length) return null;
  return <span data-slot="meta" className="flex min-w-0 flex-wrap items-center gap-x-1 overflow-hidden text-xs text-muted-foreground">{parts.map((p, n) => <Fragment key={n}>{n > 0 && <span aria-hidden className="flex-none">·</span>}{p}</Fragment>)}</span>;
}
