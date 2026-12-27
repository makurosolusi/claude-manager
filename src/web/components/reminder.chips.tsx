import { Clock, FolderGit2, Globe, Lock, Play, TriangleAlert } from "lucide-react";
import { ActMark } from "@/components/act.mark.tsx";
import { AgentAvatar } from "@/components/agent.avatar.tsx";
import { Tooltip } from "@/components/ui/tooltip.tsx";
import { TONE_CLASSES } from "@/lib/color.tokens.ts";
import { cn } from "@/lib/cn.ts";
import { hashHref } from "@/lib/hash.route.ts";
import type { Reminder } from "@/lib/reminders.client.ts";
import { dueChip, projectName, type Author } from "@/lib/reminders.view.ts";
import { words } from "../../lang/lang.ts";

const SAY = words(
  { everywhere: "Shows in every project", global: "Global", fromChat: "from chat", ownerOnly: "Only you can change this. Managers can read it, but not complete, snooze, edit or delete it.", initial: "Y" },
  { everywhere: "Tampil di semua proyek", global: "Global", fromChat: "dari chat", ownerOnly: "Hanya Anda yang bisa mengubahnya. Manager bisa membacanya, tetapi tidak bisa menyelesaikan, menunda, mengedit, atau menghapus.", initial: "A" },
);
const CHIP ="inline-flex h-6 max-w-full min-w-0 items-center overflow-hidden gap-1 rounded-full px-2 text-xs font-medium whitespace-nowrap";
const PLAIN = "bg-foreground/[0.04] text-muted-foreground";

/** Due as a coloured chip (red overdue, amber today), with the exact time on hover or focus. */
export function DueChip({ r, now }: { r: Pick<Reminder, "due" | "status">; now: number }) {
  const c = dueChip(r, now);
  const Icon = c.tone === "info" ? Play : c.tone === "danger" ? TriangleAlert : Clock;
  return (
    // Bounded by its column (not by its content) so the chip itself can shrink in a narrow docked column.
    <Tooltip content={c.exact} className="max-w-full min-w-0">
      <span className={cn(CHIP, c.tone === "neutral" ? PLAIN : TONE_CLASSES[c.tone].badge)}>
        {r.status === "snoozed" ? <ActMark act="asleep" still /> : <Icon aria-hidden className="size-3.5 shrink-0" />}
        {c.tone === "info" ? c.label : <time dateTime={r.due}>{c.label}</time>}
        <span className="sr-only">, {c.exact}</span>
      </span>
    </Tooltip>
  );
}

/** Project name with the project's picture (full path on hover), or Global. */
export function ScopeChip({ r }: { r: Pick<Reminder, "scope" | "project"> }) {
  const global = r.scope === "global";
  return (
    <span title={global ? SAY().everywhere : r.project} className={cn(CHIP, PLAIN, "max-w-48")}>
      {global ? <Globe aria-hidden className="size-3.5 shrink-0" /> : <FolderGit2 aria-hidden className="size-3.5 shrink-0" />}
      <span className="truncate">{global ? SAY().global : projectName(r.project)}</span>
    </span>
  );
}

/** The owner's own face: a round initial, so "You" reads like a person next to the managers' bots. */
function OwnerFace() {
  return <span aria-hidden className="inline-flex size-5 shrink-0 items-center justify-center rounded-full bg-primary text-[10px] font-semibold text-primary-foreground">{SAY().initial}</span>;
}

/** A face plus a plain name; a manager's reminder links to its chat in the Workspace. */
export function AuthorChip({ a }: { a: Author }) {
  const face = a.kind === "owner" ? <OwnerFace /> : <AgentAvatar role="manager" manager size={20} decorative />;
  return (
    <span className="inline-flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground">
      {face}
      <span className="truncate font-medium text-foreground/80">{a.name}</span>
      {a.session && (
        <a href={hashHref("/workspace", { chat: a.session })} onClick={(e) => e.stopPropagation()}
          className="rounded-sm underline-offset-2 hover:underline focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring max-sm:inline-flex max-sm:min-h-11 max-sm:items-center">
          {SAY().fromChat}
        </a>
      )}
    </span>
  );
}

/** Lock with an explanation: an action this dashboard may not take, or a reminder only the owner may change. */
export function LockTip({ text, label }: { text: string; label?: string }) {
  return (
    <Tooltip content={text} focusable>
      <span className="inline-flex items-center gap-1 text-xs text-muted-foreground" aria-label={label ?? text}>
        <Lock aria-hidden className="size-3.5" />{label && <span aria-hidden>{label}</span>}
      </span>
    </Tooltip>
  );
}

/** Lock text on a reminder the owner wrote. */
export const ownerOnly = (): string => SAY().ownerOnly;
