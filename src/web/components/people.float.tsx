import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { MessagesSquare } from "lucide-react";
import { lazyPage } from "@/lib/lazy.page.tsx";
import { IconButton } from "@/components/ui/icon.button.tsx";
import { FloatPanel, HeaderBadge } from "@/components/workspace.float.shell.tsx";
import { cn } from "@/lib/cn.ts";
import { parseHash } from "@/lib/hash.route.ts";
import { CODE_HREF, INVITE_HREF, personHref } from "@/lib/inbox.conversations.ts";
import { usePeopleChat } from "@/lib/people.use.ts";
import { INBOX_PATH } from "@/lib/shell.routes.ts";
import { altShiftLabel, chatMark, chatWords, FLOAT_LABEL } from "@/lib/workspace.floats.ts";
import { useFloatOpen } from "@/lib/workspace.floats.use.ts";

// Seen only once the panel is open: downloaded right after first paint (lazy.page.tsx).
const PeopleView = lazyPage("PeopleView", () => import("@/components/people.view.tsx").then((m) => m.PeopleView));

const TRIGGER_ID = "chat-float-toggle";
const PANEL_ID = "chat-float";
export const CHAT_SHORTCUT = altShiftLabel("C", typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform));

/** Window event: open the panel on the chat with `detail.device`. */
const CHAT_PANEL_EVENT = "cm:chat-panel";
interface PanelRequest { device: string; handled?: boolean }
const inInbox = (): boolean => parseHash(location.hash).path === INBOX_PATH;

/** Opens the chat with `device` over the page the owner is on; in the Inbox, in the Inbox. */
export function openPeopleChat(device: string): void {
  const detail: PanelRequest = { device };
  if (!inInbox()) window.dispatchEvent(new CustomEvent<PanelRequest>(CHAT_PANEL_EVENT, { detail }));
  if (!detail.handled) location.hash = personHref(device);
}

/**
 * The Messages button with its unread count, and its floating panel. Beside Notes in the Workspace header, where phones have it in the
 * Panels menu; every other page has it in the top bar (`always`: at every width, there is no Panels menu).
 */
export function ChatFloat({ always = false }: { always?: boolean }) {
  const { unread } = usePeopleChat();
  const { open, setOpen, toggle, close } = useFloatOpen("chat", "C", TRIGGER_ID);
  const [device, setDevice] = useState<string | null>(null);
  useEffect(() => {
    const ask = (e: Event) => { const d = (e as CustomEvent<PanelRequest>).detail; d.handled = true; setDevice(d.device); setOpen(true); };
    // The full page and the People panel are in the Inbox: the panel would only cover them.
    const moved = () => { if (inInbox()) setOpen(false); };
    addEventListener(CHAT_PANEL_EVENT, ask);
    addEventListener("hashchange", moved);
    return () => { removeEventListener(CHAT_PANEL_EVENT, ask); removeEventListener("hashchange", moved); };
  }, [setOpen]);
  return (
    <>
      <IconButton id={TRIGGER_ID} label={chatWords(unread)} kbd={CHAT_SHORTCUT} pressed={open} aria-expanded={open} aria-controls={PANEL_ID} onClick={toggle} className={cn("relative", always ? "max-sm:[&>[data-badge]]:top-0.5 max-sm:[&>[data-badge]]:right-0.5" : "max-sm:hidden")}>
        <MessagesSquare aria-hidden className="size-4" /><HeaderBadge mark={chatMark(unread)} />
      </IconButton>
      {open && createPortal(
        <FloatPanel id={PANEL_ID} icon={MessagesSquare} label={FLOAT_LABEL.chat}fullHref={personHref(device)} close={close} bare>
          <div data-companion-clear="beside" className="flex min-h-0 flex-1 flex-col">
            <PeopleView device={device} onOpen={setDevice} inviteHref={INVITE_HREF} codeHref={CODE_HREF} />
          </div>
        </FloatPanel>, document.body)}
    </>
  );
}
