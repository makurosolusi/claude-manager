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
import { words } from "../../lang/lang.ts";
import { fmtInt, fmtUsd, plural } from "@/lib/format.ts";
import { modelShort } from "@/lib/workspace.model.ts";
import { personaFor } from "@/lib/workspace.persona.ts";
import { fmtSpan, followUp, type RecapItem, type RecapOutcome } from "@/lib/workspace.turn.ts";

/** `tools`: what a tool's calls are called, by kind. */
const SAY = words(
  {
    ok: "done", failed: "failed", retried: "done after a retry", stopped: "stopped",
    files: (n: number) => plural(n, "file"), open: (words: string, nick: string) => `${words}. Open ${nick}'s live view`,
    recap: "Team recap", recapLine: (tasks: number, failed: number) => `Team recap: ${plural(tasks, "task")}${failed ? `, ${failed} failed` : ""}`,
    askLabel: "Ask a bot to follow up", askTip: "Ask a bot to follow up…", details: "Answer details", more: "Details",
    tools: {
      read: (n: number) => plural(n, "file read"), edit: (n: number) => plural(n, "edit"), written: (n: number) => plural(n, "file written", "files written"),
      command: (n: number) => plural(n, "command"), search: (n: number) => plural(n, "search", "searches"), webSearch: (n: number) => plural(n, "web search", "web searches"),
      webPage: (n: number) => plural(n, "web page"), helper: (n: number) => plural(n, "helper"), planUpdate: (n: number) => plural(n, "plan update"), question: (n: number) => plural(n, "question"),
      other: (n: number, tool: string) => plural(n, `${tool} call`),
    },
  },
  {
    ok: "selesai", failed: "gagal", retried: "selesai setelah diulang", stopped: "dihentikan",
    files: (n) => `${fmtInt(n)} file`, open: (words, nick) => `${words}. Buka tampilan langsung ${nick}`,
    recap: "Rekap tim", recapLine: (tasks, failed) => `Rekap tim: ${fmtInt(tasks)} tugas${failed ? `, ${fmtInt(failed)} gagal` : ""}`,
    askLabel: "Minta bot menindaklanjuti", askTip: "Minta bot menindaklanjuti…", details: "Rincian jawaban", more: "Rincian",
    tools: {
      read: (n) => `${fmtInt(n)} file dibaca`, edit: (n) => `${fmtInt(n)} suntingan`, written: (n) => `${fmtInt(n)} file ditulis`,
      command: (n) => `${fmtInt(n)} perintah`, search: (n) => `${fmtInt(n)} pencarian`, webSearch: (n) => `${fmtInt(n)} pencarian web`,
      webPage: (n) => `${fmtInt(n)} halaman web`, helper: (n) => `${fmtInt(n)} pembantu`, planUpdate: (n) => `${fmtInt(n)} pembaruan rencana`, question: (n) => `${fmtInt(n)} pertanyaan`,
      other: (n, tool) => `${fmtInt(n)} panggilan ${tool}`,
    },
  },
);
const OUTCOME_TONE: Record<RecapOutcome, string> = { ok: "text-tone-success-fg", retried: "text-tone-success-fg", failed: "text-tone-danger-fg", stopped: "text-muted-foreground" };
const RECAP_ITEM = "flex min-w-0 max-w-full items-center gap-2 rounded-md px-2 py-1 text-left text-sm max-sm:min-h-11";

/** One bot's job in words: "Cody · Add login · done · 2 files". */
export const recapWords = (r: RecapItem): string => [r.nick, r.task, SAY()[r.outcome], r.files ? SAY().files(r.files) : ""].filter(Boolean).join(" · ");

/** "Team recap: 3 tasks, 1 failed", above the list. */
const recapLine = (items: readonly RecapItem[]): string => SAY().recapLine(items.length, items.filter((r) => r.outcome === "failed").length);

/** The team recap at the end of a reply: who, what task and how it ended; each item opens that worker when `onOpen` is given. */
export function TeamRecap({ items, onOpen }: { items: readonly RecapItem[]; onOpen?: (taskId: string) => void }) {
  const t = SAY();
  return (
    <section aria-label={t.recap} className="flex min-w-0 flex-col gap-1">
      <p className="flex items-center gap-1 text-xs text-muted-foreground"><Sparkles aria-hidden className="size-3.5 shrink-0 text-tone-info-fg" />{recapLine(items)}</p>
      <ul className="flex flex-col gap-1">
        {items.map((r) => {
          const body = (
            <>
              <span className="font-medium">{r.nick}</span>
              {r.task && <span className="min-w-0 truncate text-muted-foreground" title={r.task}>{r.task}</span>}
              <span className={cn("shrink-0 text-xs", OUTCOME_TONE[r.outcome])} data-outcome={r.outcome}>{t[r.outcome]}</span>
              {r.files > 0 && <span className="shrink-0 text-xs text-muted-foreground tabular-nums">{t.files(r.files)}</span>}
            </>
          );
          return (
            <li key={r.taskId} className="min-w-0">
              {onOpen ? <button type="button" aria-label={t.open(recapWords(r), r.nick)} onClick={() => onOpen(r.taskId)} className={cn(RECAP_ITEM, "motion-safe:transition-colors", CHIP_CLICKABLE)}>{body}</button> : <span className={RECAP_ITEM}>{body}</span>}
            </li>
          );
        })}
      </ul>
    </section>
  );
}

/** Ask one of the team's bots to pick the reply up: fills the composer, never sends. */
function AskBot({ bots, pool, onAsk }: { bots: readonly string[]; pool?: readonly PoolAgent[]; onAsk: (text: string) => void }) {
  const t = SAY();
  return (
    <Popover label={t.askLabel} trigger={(p) => (
      <Tooltip side="bottom" content={t.askTip}>
        <button type="button" aria-haspopup="menu" aria-label={t.askLabel}{...p} className={ACTION}><MessageSquarePlus aria-hidden className="size-4" /></button>
      </Tooltip>
    )}>
      <div role="menu" aria-label={t.askLabel} className="flex w-64 flex-col py-1">
        <p className="px-3 pt-1 pb-1.5 text-xs text-muted-foreground">{t.askTip}</p>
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

/** The kind of a tool's calls; another tool goes by its own name. */
type ToolKind = Exclude<keyof ReturnType<typeof SAY>["tools"], "other">;
const TOOL_KIND: Record<string, ToolKind> = {
  Read: "read", Edit: "edit", MultiEdit: "edit", Write: "written", Bash: "command", Grep: "search", Glob: "search",
  WebSearch: "webSearch", WebFetch: "webPage", Agent: "helper", TodoWrite: "planUpdate", AskUserQuestion: "question",
};
/** "3 file reads · 1 command": the tools a reply used, in words; kinds with one name are counted together. */
export function toolWords(tools: Props["tools"]): string {
  const say = SAY().tools;
  const n = new Map<string, { words: (count: number) => string; count: number }>();
  for (const t of tools) {
    const kind = TOOL_KIND[t.name];
    const own = t.name.split("__").at(-1)!;
    const key = kind ?? `other:${own}`;
    n.set(key, { words: kind ? say[kind] : (count) => say.other(count, own), count: (n.get(key)?.count ?? 0) + t.count });
  }
  return [...n.values()].map((v) => v.words(v.count)).join(" · ");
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
        <FoldLine label={SAY().details} className="ml-auto pl-2 tabular-nums" line={<span className="truncate">{meta || SAY().more}</span>}>
          <p className="text-xs text-muted-foreground">{toolWords(tools)}</p>
        </FoldLine>
      ) : meta && <p className="ml-auto min-w-0 truncate pl-2 text-xs text-muted-foreground tabular-nums">{meta}</p>}
    </div>
  );
}
