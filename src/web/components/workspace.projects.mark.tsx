import { Fragment } from "react";
import { Loader2 } from "lucide-react";
import { AgentAvatar } from "@/components/agent.avatar.tsx";
import { animalOf, ManagerAvatar } from "@/components/manager.avatar.tsx";
import { RelativeTime } from "@/components/relative.time.tsx";
import { botIcon } from "@/lib/bot.persona.ts";
import { cn } from "@/lib/cn.ts";
import type { Markers } from "@/lib/workspace.sidebar.model.ts";
import { STATE_SAY, type Mark } from "@/lib/workspace.sidebar.words.ts";
import { words } from "../../lang/lang.ts";

const SAY = words(
  { spoken: { working: ", working", waiting: ", waiting on you", failed: ", stopped by an error" }, unread: "Unread", connected: "Connected" },
  { spoken: { working: ", bekerja", waiting: ", menunggu Anda", failed: ", berhenti karena error" }, unread: "Belum dibaca", connected: "Terhubung" },
);

// The marks of the left column. Three states get one: working, waiting on the owner, failed; a project with a chat at hand and
// none of them has a green dot. Everything else is said in words under the title.

const DOT: Record<"waiting" | "failed", string> = { waiting: "bg-tone-warning", failed: "bg-tone-danger" };
export const MARK_TEXT: Record<Mark, string> = { working: "text-tone-info-fg", waiting: "text-tone-warning-fg", failed: "text-tone-danger-fg" };

/** A mark; `alone` when no words stand beside it, so it is named for screen readers. */
export function StateMark({ mark, alone }: { mark: Mark; alone?: boolean }) {
  const name = alone ? { role: "img", "aria-label": STATE_SAY()[mark] } : { "aria-hidden": true };
  return mark === "working" ? <Loader2 data-mark={mark} {...name} className="size-3 flex-none text-tone-info-fg motion-safe:animate-spin" />
    : <span data-mark={mark} {...name} className={cn("mx-0.5 size-2 flex-none rounded-full", DOT[mark])} />;
}

/** The mark a group header, a strip tile or the bell shows for many chats: the most urgent. */
export const markOfAll = (m: Markers): Mark | null => (m.needs ? "waiting" : m.failed ? "failed" : m.working ? "working" : null);
/** Its words, for names: ", waiting on you". */
export const spoken = (mark: Mark | null): string => (mark ? SAY().spoken[mark] : "");

export const UnreadDot = () => <span role="img" aria-label={SAY().unread} className="size-1.5 flex-none rounded-full bg-primary" />;
/** A project with a chat at hand and nothing to say about it. */
export const ReadyDot = () => <span role="img" aria-label={SAY().connected} title={SAY().connected} className="size-2 flex-none rounded-full bg-tone-success" />;

/** The small second line of a row: whose it is, what it does now, a few facts, and how long ago. What does not fit goes on a second line; the name is never cut. */
export function RowMeta({ who, mark, words, facts = [], at }: { who?: { animal?: string; name: string; /** Draws the face where no animal is known. */ role?: string }; mark: Mark | null; words: string; facts?: readonly (string | undefined | null | false)[]; at: string | null }) {
  const rest = facts.filter((f): f is string => !!f).join(" · ");
  const parts = [
    who && <span key="who" data-slot="who" className="flex max-w-full flex-none">{who.role && !animalOf(who.animal) && <AgentAvatar role={who.role} icon={botIcon(who.role)} size={16} decorative className="mr-1.5" />}<ManagerAvatar animal={who.animal} call={who.name} size={16} name className="min-w-0 truncate text-foreground" /></span>,
    words && <span key="state" className={cn("flex min-w-0 items-center gap-1", mark && MARK_TEXT[mark])}>{mark && <StateMark mark={mark} />}<span className="truncate">{words}</span></span>,
    rest && <span key="facts" className="min-w-0 shrink-[9999] truncate">{rest}</span>,
    at && <span key="at" className="flex-none"><RelativeTime iso={at} /></span>,
  ].filter(Boolean);
  if (!parts.length) return null;
  return <span data-slot="meta" className="flex min-w-0 flex-wrap items-center gap-x-1 overflow-hidden text-xs text-muted-foreground">{parts.map((p, n) => <Fragment key={n}>{n > 0 && <span aria-hidden className="flex-none">·</span>}{p}</Fragment>)}</span>;
}
