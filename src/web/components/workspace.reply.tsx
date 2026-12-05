import type { ReactNode } from "react";
import { MessageSquarePlus, Sparkles } from "lucide-react";
import type { PoolAgent } from "../../server/divisions.types.ts";
import { Popover } from "@/components/ui/popover.tsx";
import { Tooltip } from "@/components/ui/tooltip.tsx";
import { closeMenu, MENU_ITEM } from "@/components/workspace.header.tsx";
import { ACTION, CopyReply, RetryReply } from "@/components/workspace.message.tsx";
import { Face } from "@/components/workspace.team.tsx";
import { fmtTokens, fmtUsd } from "@/lib/format.ts";
import { toolIcon } from "@/lib/icon.map.ts";
import { modelShort } from "@/lib/workspace.model.ts";
import { personaFor } from "@/lib/workspace.persona.ts";
import { fmtSpan, followUp } from "@/lib/workspace.turn.ts";

/** "Cody wrote 2 files · Tess reported back ✓" at the end of a reply the team worked on. */
export const RecapChip = ({ text }: { text: string }) => (
  <p className="inline-flex w-fit max-w-full items-center gap-1.5 rounded-full border bg-card px-2.5 py-1 text-xs text-muted-foreground">
    <Sparkles aria-hidden className="size-3.5 shrink-0 text-tone-info-fg" /><span className="font-medium text-foreground">Team recap</span><span className="truncate">{text}</span>
  </p>
);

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
  tokens?: number;
  tools: { name: string; count: number }[];
  copyText?: string;
  onRetry?: () => void;
  /** The team's bots, for "Ask a bot to follow up…"; empty for plain Claude. */
  bots: readonly string[];
  pool?: readonly PoolAgent[];
  onAsk?: (text: string) => void;
  /** The reply's changes pill ("3 files changed +12 −4"), which opens them. */
  changes?: ReactNode;
}

/** Under a reply: Copy, Retry, ask a bot, the changes; then the model, time, tokens, cost and the tools used as icons. */
export function ReplyFooter({ model, ms, costUsd, tokens, tools, copyText, onRetry, bots, pool, onAsk, changes }: Props) {
  const meta = [model ? modelShort(model) : "", ms !== undefined ? fmtSpan(ms) : "", tokens ? `${fmtTokens(tokens)} tokens` : "", costUsd ? fmtUsd(costUsd) : ""].filter(Boolean);
  return (
    <div className="-ml-2 flex min-w-0 flex-wrap items-center gap-x-1 gap-y-1">
      {copyText && <CopyReply text={copyText} />}
      {onRetry && <RetryReply onRetry={onRetry} />}
      {onAsk && bots.length > 0 && <AskBot bots={bots} pool={pool} onAsk={onAsk} />}
      {changes}
      {(meta.length > 0 || tools.length > 0) && (
        <p className="ml-auto flex min-w-0 items-center gap-1.5 pl-2 text-xs text-muted-foreground tabular-nums">
          <span className="truncate">{meta.join(" · ")}</span>
          {tools.length > 0 && (
            <span className="flex items-center gap-0.5" aria-label={`Tools used: ${tools.map((t) => `${t.name} ${t.count}`).join(", ")}`}>
              {tools.slice(0, 6).map((t) => {
                const Icon = toolIcon(t.name);
                return (
                  <Tooltip key={t.name} side="bottom" content={`${t.name} × ${t.count}`}>
                    <span aria-hidden className="inline-flex size-5 items-center justify-center rounded text-muted-foreground"><Icon className="size-3.5" /></span>
                  </Tooltip>
                );
              })}
            </span>
          )}
        </p>
      )}
    </div>
  );
}
