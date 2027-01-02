import type { ReactNode } from "react";
import { MessageSquarePlus } from "lucide-react";
import type { PoolAgent } from "../../server/divisions.types.ts";
import { FoldLine } from "@/components/answer.parts.tsx";
import { ReadAloud } from "@/components/read.aloud.tsx";
import { Popover } from "@/components/ui/popover.tsx";
import { Tooltip } from "@/components/ui/tooltip.tsx";
import { closeMenu, MENU_ITEM } from "@/components/workspace.header.tsx";
import { ACTION, CopyText, RetryReply } from "@/components/workspace.message.tsx";
import { Face } from "@/components/workspace.team.tsx";
import { words } from "../../lang/lang.ts";
import { fmtInt, fmtUsd, plural } from "@/lib/format.ts";
import type { ReadPart } from "@/lib/voice.client.ts";
import { modelShort } from "@/lib/workspace.model.ts";
import { personaFor } from "@/lib/workspace.persona.ts";
import { fmtSpan, followUp } from "@/lib/workspace.turn.ts";

/** `tools`: what a tool's calls are called, by kind. */
const SAY = words(
  {
    askLabel: "Ask a bot to follow up", askTip: "Ask a bot to follow up…", details: "Answer details", more: "Details",
    tools: {
      read: (n: number) => plural(n, "file read"), edit: (n: number) => plural(n, "edit"), written: (n: number) => plural(n, "file written", "files written"),
      command: (n: number) => plural(n, "command"), search: (n: number) => plural(n, "search", "searches"), webSearch: (n: number) => plural(n, "web search", "web searches"),
      webPage: (n: number) => plural(n, "web page"), helper: (n: number) => plural(n, "helper"), planUpdate: (n: number) => plural(n, "plan update"), question: (n: number) => plural(n, "question"),
      other: (n: number, tool: string) => plural(n, `${tool} call`),
    },
  },
  {
    askLabel: "Minta bot menindaklanjuti", askTip: "Minta bot menindaklanjuti…", details: "Rincian jawaban", more: "Rincian",
    tools: {
      read: (n) => `${fmtInt(n)} file dibaca`, edit: (n) => `${fmtInt(n)} suntingan`, written: (n) => `${fmtInt(n)} file ditulis`,
      command: (n) => `${fmtInt(n)} perintah`, search: (n) => `${fmtInt(n)} pencarian`, webSearch: (n) => `${fmtInt(n)} pencarian web`,
      webPage: (n) => `${fmtInt(n)} halaman web`, helper: (n) => `${fmtInt(n)} helper`, planUpdate: (n) => `${fmtInt(n)} pembaruan rencana`, question: (n) => `${fmtInt(n)} pertanyaan`,
      other: (n, tool) => `${fmtInt(n)} panggilan ${tool}`,
    },
  },
);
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
  /** What Read aloud reads: the same texts as Copy, by message. */
  read?: { managerId: string; parts: ReadPart[] };
  onRetry?: () => void;
  /** Retry keeps its place but cannot be pressed for now. */
  retryOff?: boolean;
  /** Retry puts the message back in the box instead of sending it (the answer changed files). */
  refill?: boolean;
  /** The team's bots, for "Ask a bot to follow up…"; empty for plain Claude. */
  bots: readonly string[];
  pool?: readonly PoolAgent[];
  onAsk?: (text: string) => void;
  /** The reply's changes pill ("3 files changed +12 −4"), which opens them. */
  changes?: ReactNode;
  /** Reply and Discuss again for the reply's last message. */
  reply?: ReactNode;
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

/** Under a reply: the changes, Copy, Read aloud, Retry, ask a bot, Reply, Discuss again; then the model, time and cost (both of the whole reply), which open to the tools used in words. */
export function ReplyFooter({ model, ms, costUsd, tools, copyText, read, onRetry, retryOff, refill, bots, pool, onAsk, changes, reply }: Props) {
  const meta = [model ? modelShort(model) : "", ms !== undefined ? fmtSpan(ms) : "", costUsd ? fmtUsd(costUsd) : ""].filter(Boolean).join(" · ");
  return (
    // The first icon starts where the answer's text does: a button reaches left of it by its own padding, 8 px at 32 and 14 px at 44.
    <div data-companion-row="" className="-ml-2 flex min-w-0 flex-wrap items-center gap-x-1 gap-y-1 max-sm:-ml-3.5 [@media(hover:none)]:-ml-3.5">
      {/* First: the buttons after it only show on hover under an older answer, and would leave a gap in front. */}
      {changes && <div className="pl-2 empty:hidden max-sm:pl-3.5 [@media(hover:none)]:pl-3.5">{changes}</div>}
      {copyText && <CopyText text={copyText} />}
      {read && <ReadAloud {...read} />}
      {onRetry && <RetryReply onRetry={onRetry} refill={refill} off={retryOff} />}
      {onAsk && bots.length > 0 && <AskBot bots={bots} pool={pool} onAsk={onAsk} />}
      {reply}
      {tools.length > 0 ? (
        <FoldLine label={SAY().details} className="ml-auto pl-2 tabular-nums" line={<span className="truncate">{meta || SAY().more}</span>}>
          <p className="text-xs text-muted-foreground">{toolWords(tools)}</p>
        </FoldLine>
      ) : meta && <p className="ml-auto min-w-0 truncate pl-2 text-xs text-muted-foreground tabular-nums">{meta}</p>}
    </div>
  );
}
