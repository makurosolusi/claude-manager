import { useEffect } from "react";
import { words } from "../../lang/lang.ts";
import { Toast } from "@/components/toaster.tsx";
import { centralHref, centralOf, isCentralRow } from "@/lib/central.ts";
import { hashHref, isChatPath, type Route } from "@/lib/hash.route.ts";
import { callNameOf } from "@/lib/manager.callname.ts";
import { useManagerRows } from "@/lib/managers.list.store.ts";
import { plainReply } from "@/lib/reply.notice.ts";
import { TOAST_MS, type VoiceToast } from "@/lib/voice.browser.ts";
import type { ManagerRow } from "../../server/managers.types.ts";

// The floating notice of a manager's spoken reply: who speaks, the sentence, and a way into that chat. It stays away while that chat is
// open: the message itself is marked there (reading.mark.tsx).

const SAY = words({ unnamed: "New reply", open: "Open chat" }, { unnamed: "Jawaban baru", open: "Buka chat" });

export function ReplyNoticeView({ toast, row, onClose }: { toast: VoiceToast; row?: ManagerRow; onClose: () => void }) {
  const t = SAY();
  const id = toast.managerId;
  const href = !id ? null : row && isCentralRow(row) ? centralHref(id) : hashHref("/workspace", { chat: id, root: row?.cwd });
  return (
    <Toast tone="info" autoDismissMs={TOAST_MS} onClose={onClose} action={href ? { label: t.open, onClick: () => { location.hash = href; } } : undefined}>
      <span className="block truncate font-medium">{row ? callNameOf(row) : t.unnamed}</span>
      <span className="line-clamp-2 break-words">{plainReply(toast.text)}</span>
    </Toast>
  );
}

/** Mount one per reply (`key={toast.id}`). */
export function ReplyNotice({ toast, route, onClose }: { toast: VoiceToast; route: Route; onClose: () => void }) {
  const rows = useManagerRows();
  const chat = isChatPath(route.path) ? route.params.get("chat") : null;
  // Central's page without a chat in its address shows Central's chat; another view over a chat hides it.
  const openChat = route.params.has("view") ? null : chat ?? (route.path === "/central" && rows ? centralOf(rows)?.id ?? null : null);
  const opened = openChat !== null && openChat === toast.managerId;
  useEffect(() => { if (opened) onClose(); }, [opened, onClose]);
  return opened ? null : <ReplyNoticeView toast={toast} row={rows?.find((m) => m.id === toast.managerId)} onClose={onClose} />;
}
