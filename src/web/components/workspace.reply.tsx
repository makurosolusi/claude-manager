import type { ReactNode } from "react";
import { MessageSquarePlus, Sparkles } from "lucide-react";
import type { PoolAgent } from "../../server/divisions.types.ts";
import { FoldLine } from "@/components/answer.parts.tsx";
import { CHIP_CLICKABLE } from "@/components/shell.chip.tsx";
import { Popover } from "@/components/ui/popover.tsx";
import { Tooltip } from "@/components/ui/tooltip.tsx";
import { closeMenu, MENU_ITEM } from "@/components/workspace.header.tsx";
import { ACTION, CopyText, RetryReply } from "@/components/workspace.message.tsx";
import { Face } from "@/components/workspace.team.tsx";
import { cn } from "@/lib/cn.ts";
import { fmtUsd, plural } from "@/lib/format.ts";
import { modelShort } from "@/lib/workspace.model.ts";
import { personaFor } from "@/lib/workspace.persona.ts";
import { fmtSpan, followUp, type RecapItem, type RecapOutcome } from "@/lib/workspace.turn.ts";

const OUTCOME_WORDS: Record<RecapOutcome, string> = { ok: "done", failed: "failed", retried: "done after a retry", stopped: "stopped" };
const OUTCOME_TONE: Record<RecapOutcome, string> = { ok: "text-tone-success-fg", retried: "text-tone-success-fg", failed: "text-tone-danger-fg", stopped: "text-muted-foreground" };
const RECAP_ITEM = "flex min-w-0 max-w-full items-center gap-2 rounded-md px-2 py-1 text-left text-sm max-sm:min-h-11";

/** One bot's job in words: "Cody · Add login · done · 2 files". */
export const recapWords = (r: RecapItem): string => [r.nick, r.task, OUTCOME_WORDS[r.outcome], r.files ? plural(r.files, "file") : ""].filter(Boolean).join(" · ");

/** "Team recap: 3 tasks, 1 failed", the closed line. */
const recapLine = (items: readonly RecapItem[]): string => {
  const failed = items.filter((r) => r.outcome === "failed").length;
  return `Team recap: ${plural(items.length, "task")}${failed ? `, ${failed} failed` : ""}`;
};

/** The team recap at the end of a reply, one line until opened: who, what task and how it ended; each item opens that worker when `onOpen` is given. */
export function TeamRecap({ items, onOpen }: { items: readonly RecapItem[]; onOpen?: (taskId: string) => void }) {
  return (
    <FoldLine label="Team recap" line={<><Sparkles aria-hidden className="size-3.5 shrink-0 text-tone-info-fg" />{recapLine(items)}</>}>
      <ul className="flex flex-col gap-1">
        {items.map((r) => {
          const body = (
            <>
              <span className="font-medium">{r.nick}</span>
              {r.task && <span className="min-w-0 truncate text-muted-foreground" title={r.task}>{r.task}</span>}
              <span className={cn("shrink-0 text-xs", OUTCOME_TONE[r.outcome])} data-outcome={r.outcome}>{OUTCOME_WORDS[r.outcome]}</span>
              {r.files > 0 && <span className="shrink-0 text-xs text-muted-foreground tabular-nums">{plural(r.files, "file")}</span>}
            </>
          );
          return (
            <li key={r.taskId} className="min-w-0">
              {onOpen ? <button type="button" aria-label={`${recapWords(r)}. Open ${r.nick}'s live view`} onClick={() => onOpen(r.taskId)} className={cn(RECAP_ITEM, "motion-safe:transition-colors", CHIP_CLICKABLE)}>{body}</button> : <span className={RECAP_ITEM}>{body}</span>}
            </li>
          );
        })}
      </ul>
    </FoldLine>
  );
}

/** Ask one of the team's bots to pick the reply up: fills the composer, never sends. */
function AskBot({ bots, pool, onAsk }: { bots: readonly string[]; pool?: readonly PoolAgent[]; onAsk: (text: string) => void }) {
  return (
    <Popover label="Ask a bot to follow up" trigger={(p) => (
      <Tooltip side="bottom" content="Ask a bot to follow up…">
        <button type="button" aria-haspopup="menu" aria-label="Ask a bot to follow up" {...p} className={ACTION}><MessageSquarePlus aria-hidden className="size-4" /></button>
      </Tooltip>
    )}>
      <div role="menu" aria-label="Ask a bot to follow up" className="flex w-64 flex-col py-1">
        <p className="px-3 pt-1 pb-1.5 text-xs text-muted-foreground">Ask a bot to follow up…</p>
        {bots.map((b) => {
          const nick = personaFor(b, pool).nickname;
          return (
            <button key={b} type="button" role="menuitem" className={MENU_ITEM} onClick={(e) => closeMenu(e, () => onAsk(followUp(b)))}>
              <Face role={b} size={22} /><span className="font-medium">{nick}</span>{nick !== b && <span className="text-xs text-muted-foreground">{b}</span>}
            </button>
          );
        })}
      </div>
    </Popover>
  );
}

interface Props {
  model?: string;
  ms?: number;
  costUsd?: number;
  /** The last turn's tokens only, so not shown: time and cost cover the whole reply. */
  tokens?: number;
  tools: { name: string; count: number }[];
  copyText?: string;
  onRetry?: () => void;
  /** Retry puts the message back in the box instead of sending it (the answer changed files). */
  refill?: boolean;
  /** The team's bots, for "Ask a bot to follow up…"; empty for plain Claude. */
  bots: readonly string[];
  pool?: readonly PoolAgent[];
  onAsk?: (text: string) => void;
  /** The reply's changes pill ("3 files changed +12 −4"), which opens them. */
  changes?: ReactNode;
}

/** What a tool's calls are called; another tool goes by its own name. */
const TOOL_NOUN: Record<string, string> = {
  Read: "file read", Edit: "edit", MultiEdit: "edit", Write: "file written", Bash: "command", Grep: "search", Glob: "search",
  WebSearch: "web search", WebFetch: "web page", Agent: "helper", TodoWrite: "plan update", AskUserQuestion: "question",
};
const MANY: Record<string, string> = { "file written": "files written", search: "searches", "web search": "web searches" };
/** "3 file reads · 1 command": the tools a reply used, in words; kinds with one name are counted together. */
export function toolWords(tools: Props["tools"]): string {
  const n = new Map<string, number>();
  for (const t of tools) { const noun = TOOL_NOUN[t.name] ?? `${t.name.split("__").at(-1)} call`; n.set(noun, (n.get(noun) ?? 0) + t.count); }
  return [...n].map(([noun, count]) => plural(count, noun, MANY[noun])).join(" · ");
}

/** Under a reply: the changes, Copy, Retry, ask a bot; then the model, time and cost (both of the whole reply), which open to the tools used in words. */
export function ReplyFooter({ model, ms, costUsd, tools, copyText, onRetry, refill, bots, pool, onAsk, changes }: Props) {
  const meta = [model ? modelShort(model) : "", ms !== undefined ? fmtSpan(ms) : "", costUsd ? fmtUsd(costUsd) : ""].filter(Boolean).join(" · ");
  return (
    <div className="-ml-2 flex min-w-0 flex-wrap items-center gap-x-1 gap-y-1">
      {/* First: the buttons after it only show on hover under an older answer, and would leave a gap in front. */}
      {changes && <div className="pl-2 empty:hidden">{changes}</div>}
      {copyText && <CopyText text={copyText} />}
      {onRetry && <RetryReply onRetry={onRetry} refill={refill} />}
      {onAsk && bots.length > 0 && <AskBot bots={bots} pool={pool} onAsk={onAsk} />}
      {tools.length > 0 ? (
        <FoldLine label="Answer details" className="ml-auto pl-2 tabular-nums" line={<span className="truncate">{meta || "Details"}</span>}>
          <p className="text-xs text-muted-foreground">{toolWords(tools)}</p>
        </FoldLine>
      ) : meta && <p className="ml-auto min-w-0 truncate pl-2 text-xs text-muted-foreground tabular-nums">{meta}</p>}
    </div>
  );
}
