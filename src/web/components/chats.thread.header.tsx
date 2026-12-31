import { ArrowLeft, ExternalLink, Maximize2 } from "lucide-react";
import { ChatFace } from "@/components/chats.face.tsx";
import { IconButton } from "@/components/ui/icon.button.tsx";
import { Tooltip } from "@/components/ui/tooltip.tsx";
import { CHATS_SAY } from "@/lib/chats.say.ts";
import type { ChatsStore, ChatsView } from "@/lib/chats.store.ts";
import { chatTitle } from "@/lib/chats.words.ts";
import { cn } from "@/lib/cn.ts";
import { PEOPLE_SAY } from "@/lib/people.say.ts";
import { clock } from "@/lib/people.words.ts";

/** The quiet line under the name: that the connection is away, or that the chat is muted. Null: nothing to say. */
function quietLine({ state, thread }: ChatsView): string | null {
  if (state?.step === "connecting") return CHATS_SAY().connecting;
  if (state?.step === "ready" && state.since !== null) return CHATS_SAY().asOf(clock(state.since));
  return thread?.row?.muted ? PEOPLE_SAY().muted : null;
}

export interface ChatsHeaderProps { view: ChatsView; store: ChatsStore; onBack?: () => void; backClass?: string; onExpand?: () => void }

/** Whose conversation it is, the way back, the same chat in the real Telegram, and the larger view. */
export function ChatsHeader({ view, store, onBack, backClass, onExpand }: ChatsHeaderProps) {
  const t = CHATS_SAY();
  const row = view.thread?.row;
  const name = row ? chatTitle(row) : null;
  const quiet = quietLine(view);
  return (
    <header className="flex h-14 shrink-0 items-center gap-2 border-b bg-background px-2">
      {onBack && <IconButton label={t.back} onClick={onBack} className={cn("-mr-1", backClass)}><ArrowLeft aria-hidden className="size-5" /></IconButton>}
      {row && <ChatFace chat={row} faces={view.faces} store={store} size={36} />}
      <div className="min-w-0 flex-1">
        {name && <h2 dir="auto" className="truncate text-[15px] leading-5 font-semibold" title={name}>{name}</h2>}
        {quiet && <p role="status" className="truncate text-xs text-muted-foreground">{quiet}</p>}
      </div>
      <div className="flex items-center">
        {row && (
          <Tooltip side="bottom" content={t.openIn}>
            <a href={row.web} target="_blank" rel="noopener noreferrer" aria-label={t.openIn} className="focus-ring inline-flex size-hit flex-none items-center justify-center rounded-md text-muted-foreground hover:bg-accent hover:text-foreground max-sm:size-touch"><ExternalLink aria-hidden className="size-4" /></a>
          </Tooltip>
        )}
        {onExpand && <IconButton label={t.bigger} onClick={onExpand}><Maximize2 aria-hidden className="size-4" /></IconButton>}
      </div>
    </header>
  );
}
