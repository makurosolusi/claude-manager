import { SkipForward } from "lucide-react";
import { words } from "../../lang/lang.ts";
import { Tooltip } from "@/components/ui/tooltip.tsx";
import { ICON_BTN } from "@/components/workspace.header.tsx";
import { nextWaiting, waitingChats, waitingHref } from "@/lib/chat.next.ts";
import { parseHash } from "@/lib/hash.route.ts";
import { useNeeds } from "@/lib/needs.store.ts";
import { KeyHint } from "@/components/ui/key.hint.tsx";
import { ariaKeys, useKeyLabel } from "@/lib/shortcuts.keys.ts";

const SAY = words({ next: "Next chat that needs you" }, { next: "Chat berikutnya yang menunggu Anda" });

/** Beside the bell, only while more than one chat waits: each click opens the next one. */
export function NextChatButton({ onNavigate }: { onNavigate: () => void }) {
  useKeyLabel("nextNeeds"); // draws the button again when the key changes
  const chats = waitingChats(useNeeds().view?.items ?? []);
  if (chats.length < 2) return null;
  const go = () => { const to = nextWaiting(chats, parseHash(location.hash).params.get("chat") ?? undefined); if (to) { location.hash = waitingHref(to); onNavigate(); } };
  const name = SAY().next;
  return (
    <Tooltip side="bottom" content={<span className="flex items-center gap-2">{name}<KeyHint id="nextNeeds" /></span>}>
      <button type="button" aria-label={name} aria-keyshortcuts={ariaKeys("nextNeeds")} onClick={go} className={ICON_BTN}><SkipForward aria-hidden className="size-4" /></button>
    </Tooltip>
  );
}
