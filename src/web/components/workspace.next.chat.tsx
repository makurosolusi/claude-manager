import { useCallback, useState } from "react";
import type { ManagerRecord } from "../../host/host.types.ts";
import { Toast } from "@/components/toaster.tsx";
import { FOCUS } from "@/components/workspace.header.tsx";
import { hashHref } from "@/lib/hash.route.ts";
import { goOnInNewChat, whyOf } from "@/lib/managers.client.ts";
import { refreshInbox } from "@/lib/use.managers.ts";
import { keepNames, removeChats, restoreChats } from "@/lib/workspace.recents.ts";
import { taskText } from "@/lib/workspace.team.ts";
import { words } from "../../lang/lang.ts";

// A chat goes on in a new one (host/chat.next.ts) from its menu, with the way back. A chat getting full is never announced.

const SAY = words(
  {
    stillListed: (why: string) => `The old chat could not be archived, so it is still in the list: ${why}`, undo: "Undo", noUndo: (why: string) => `Could not bring the old chat back: ${why}`,
    archived: "The old chat is archived. Its open requests and questions are here now.", from: "Goes on from", earlier: "an earlier chat",
  },
  {
    stillListed: (why) => `Chat lama tidak bisa diarsipkan, jadi masih ada di daftar: ${why}`, undo: "Batalkan", noUndo: (why) => `Chat lama tidak bisa dikembalikan: ${why}`,
    archived: "Chat lama sudah diarsipkan. Permintaan dan pertanyaan yang masih terbuka sekarang ada di sini.", from: "Lanjutan dari", earlier: "chat sebelumnya",
  },
);

/** The chat just left, for the Undo the new one offers; the page draws the new chat from scratch. */
let justLeft: { to: string; session: string; failed?: string } | null = null;

interface Deps { goOn: typeof goOnInNewChat; archive: typeof removeChats }
const LIVE: Deps = { goOn: goOnInNewChat, archive: removeChats };

/** Hands the chat over, then puts it in the archive. A failed archive leaves it in the list, and says so in the new chat. */
export async function handOver(old: Pick<ManagerRecord, "id" | "sessionId" | "title" | "name">, d: Deps = LIVE): Promise<string> {
  const next = await d.goOn(old.id);
  const session = old.sessionId ?? old.id;
  const pick = { id: old.id, live: true, sessionId: session, ...(old.title ? { title: old.title } : {}), ...(old.name ? { name: old.name } : {}) };
  justLeft = { to: next.id, session };
  try { await d.archive([pick]); keepNames([pick]); } catch (e) { justLeft.failed = whyOf(e); }
  return next.id;
}

/** In the new chat: that the old one is archived, with Undo. */
export function LeftToast({ chat }: { chat: string }) {
  const [left, setLeft] = useState(() => (justLeft?.to === chat ? justLeft : null));
  const [error, setError] = useState<string | null>(null);
  const close = useCallback(() => { justLeft = null; setLeft(null); }, []);
  if (error) return <Toast tone="danger" onClose={() => setError(null)}>{error}</Toast>;
  if (!left) return null;
  const t = SAY();
  if (left.failed) return <Toast tone="warning" onClose={close}>{t.stillListed(left.failed)}</Toast>;
  return <Toast tone="success" onClose={close} action={{ label: t.undo, onClick: () => { restoreChats([left.session]).then(refreshInbox, (e: unknown) => setError(SAY().noUndo(whyOf(e)))); } }}>{t.archived}</Toast>;
}

/** At the start of the new chat: where it came from. */
export function GoesOnFrom({ from, hidePaths }: { from: ManagerRecord["continuedFrom"]; hidePaths?: boolean }) {
  if (!from) return null;
  return (
    <p className="pb-6 text-center text-xs text-muted-foreground">
      {SAY().from} <a href={hashHref(`/sessions/${encodeURIComponent(from.session)}`)} className={`inline-flex items-center rounded font-medium text-foreground underline underline-offset-2 max-sm:min-h-11 ${FOCUS}`}>{from.title ? taskText(from.title, hidePaths) : SAY().earlier}</a>
    </p>
  );
}
