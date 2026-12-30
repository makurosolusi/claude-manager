import { useEffect, useState } from "react";
import { words } from "../../lang/lang.ts";
import { useCompanionMode } from "@/components/companion.layer.tsx";
import { useSubtitlesPref } from "@/components/subtitle.bar.tsx";
import { Toast } from "@/components/toaster.tsx";
import { centralHref, centralOf, isCentralRow } from "@/lib/central.ts";
import { hashHref, isChatPath, type Route } from "@/lib/hash.route.ts";
import { callNameOf } from "@/lib/manager.callname.ts";
import { useManagerRows } from "@/lib/managers.list.store.ts";
import { plainReply, showsReplyNotice } from "@/lib/reply.notice.ts";
import { useSubtitle } from "@/lib/subtitle.store.ts";
import { browserVoiceOn, PREF_EVENT, soundBlocked, TOAST_MS, type VoiceToast } from "@/lib/voice.browser.ts";
import type { ManagerRow } from "../../server/managers.types.ts";

// The floating notice of a manager's spoken reply: who speaks, the sentence, and a way into that chat. It stays away while the
// owner already sees the reply (lib/reply.notice.ts).

const SAY = words({ unnamed: "New reply", open: "Open chat" }, { unnamed: "Jawaban baru", open: "Buka chat" });

/** Redraws when the voice switch turns or the browser blocks sound. */
function useVoicePref(): void {
  const [, redraw] = useState(0);
  useEffect(() => {
    const again = () => redraw((n) => n + 1);
    window.addEventListener(PREF_EVENT, again);
    return () => window.removeEventListener(PREF_EVENT, again);
  }, []);
}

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
  const mode = useCompanionMode();
  const subsOn = useSubtitlesPref();
  const { hidden } = useSubtitle();
  useVoicePref();
  const chat = isChatPath(route.path) ? route.params.get("chat") : null;
  // Central's page without a chat in its address shows Central's chat; another view over a chat hides it.
  const openChat = route.params.has("view") ? null : chat ?? (route.path === "/central" && rows ? centralOf(rows)?.id ?? null : null);
  const opened = openChat !== null && openChat === toast.managerId;
  const now = showsReplyNotice({
    openChat,
    managerId: toast.managerId,
    playsHere: !toast.elsewhere && browserVoiceOn() && !soundBlocked(),
    subtitlesOn: subsOn && !hidden,
    bubbleUp: mode === "on" && !chat && subsOn && !hidden, // the companion counts any chat in the address as open
  });
  // Once up it stays, so it does not go as a blocked sound starts to play.
  const [wasUp, setWasUp] = useState(now);
  if (now && !wasUp) setWasUp(true);
  const up = !opened && (now || wasUp);

  useEffect(() => { if (opened) onClose(); }, [opened, onClose]);
  // A reply he saw elsewhere on the page is let go after the notice's own time, not shown much later.
  useEffect(() => {
    if (up) return;
    const timer = setTimeout(onClose, TOAST_MS);
    return () => clearTimeout(timer);
  }, [up, onClose]);

  return up ? <ReplyNoticeView toast={toast} row={rows?.find((m) => m.id === toast.managerId)} onClose={onClose} /> : null;
}
