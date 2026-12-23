import { useEffect, useRef, useState } from "react";
import type { PendingSend } from "@/components/manager.session.actions.tsx";
import type { ManagerRecord } from "../../host/host.types.ts";
import { ManagersApiError, NotConfirmedError, sendUntilLanded, takeBack, whyOf } from "./managers.client.ts";
import type { DraftImage } from "./chat.draft.ts";
import { takeFocusLine } from "./companion.focus.ts";
import { sendWorkspaceMessage } from "./workspace.client.ts";
import { words } from "../../lang/lang.ts";

/** In place of the server's words, which name a socket path. */
const SAY = words({ hostOff: "Claude is not running.", notStarted: "It did not start." }, { hostOff: "Claude tidak berjalan.", notStarted: "Belum sempat dimulai." });

/** A sent image as the composer had it: its staged id and its name, enough to put it back. */
export type SentImage = DraftImage;

/**
 * Sends from this tab with "sending…" shown until the host echoes the message (same uuid). Like `useSessionActions.send`, plus
 * attachments. A failed one stays in the list: `retry` sends it again under the same uuid, `take` hands it back for editing.
 * `onHostOff`: it was not taken because the service that runs Claude is off.
 * `rec`: the chat's record; his messages waiting there for a free place (`line`) are listed too, after a reload as well.
 */
export function useWorkspaceSend(id: string, onHostOff?: (key: string) => void, rec?: Pick<ManagerRecord, "status" | "line" | "waitsBefore">) {
  const [pending, setPending] = useState<PendingSend[]>([]);
  const hostOff = useRef(onHostOff);
  hostOff.current = onHostOff;
  /** How to send each listed message again, by key; `busy` while an ask is out, so a double click sends once. */
  const sends = useRef(new Map<string, { text: string; uuid: string; attachments?: SentImage[]; busy: boolean; go: () => Promise<boolean> }>());
  /** Messages he asked back, while the answer is out. */
  const asking = useRef(new Set<string>());
  const patch = (key: string, p: Partial<PendingSend>) => setPending((l) => l.map((x) => (x.key === key ? { ...x, ...p } : x)));
  const dismiss = (key: string) => { sends.current.delete(key); setPending((l) => l.filter((x) => x.key !== key)); };
  /**
   * Resolves true once the host accepted the message (or its outcome stayed unknown: it may have arrived), false when the send
   * failed. `landed` runs when a later `retry` gets it through (the composer's saved draft goes then). `uuid`: the id it was tried under before.
   */
  const send = (text: string, attachments?: SentImage[], now = false, question = false, dictated = false, landed?: () => void, uuid: string = crypto.randomUUID()): Promise<boolean> => {
    const key = crypto.randomUUID();
    setPending((l) => [...l, { key, text, ...(attachments?.length ? { imageCount: attachments.length } : {}) }]);
    return entryFor(key, uuid, text, attachments, now, question, dictated, landed).go();
  };
  /** How `key` is sent; `uuid` is kept across asks and retries: the host files one message per uuid, so it is never sent twice. */
  const entryFor = (key: string, uuid: string, text: string, attachments?: SentImage[], now = false, question = false, dictated = false, landed?: () => void) => {
    const context = takeFocusLine(text, dictated); // what the owner points at, taken once for every retry
    let retried = false;
    const go = () => sendUntilLanded(() => sendWorkspaceMessage(id, text, attachments, now, question, entry.uuid, dictated, context)).then((r) => {
      patch(key, { uuid: r.uuid, ...(r.images ? { images: r.images } : {}) });
      if (retried) landed?.();
      return true;
    }, (e: unknown) => {
      retried = true;
      entry.busy = false;
      // Unconfirmed: keep the uuid so the message drops out of the list once the host echoes it.
      if (e instanceof NotConfirmedError) { patch(key, { uuid: entry.uuid, error: whyOf(e), unconfirmed: true }); return true; } // true: the saved draft goes too, or it would come back and be sent a second time
      const off = e instanceof ManagersApiError && e.startHost;
      patch(key, { error: off ? SAY().hostOff : whyOf(e) });
      if (off) hostOff.current?.(key);
      return false;
    });
    const entry = { text, uuid, attachments, busy: true, go };
    sends.current.set(key, entry);
    return entry;
  };
  // A message that leaves the line stays listed: the chat hides it once its echo (same uuid) is there. A chat still asleep
  // never read it (stopped, taken back elsewhere, or it could not start), so it says so and may go again under a new id.
  useEffect(() => {
    const line = rec?.line ?? [];
    if (!line.length && !pending.some((p) => p.before !== undefined)) return;
    const known = new Set([...sends.current.values()].map((s) => s.uuid));
    const fresh = line.filter((t) => !known.has(t.uuid)).map((t): PendingSend => {
      Object.assign(entryFor(t.uuid, t.uuid, t.text), { busy: false });
      return { key: t.uuid, uuid: t.uuid, text: t.text, ...(t.images ? { bare: true } : {}) };
    });
    const places = new Map(line.map((t, i) => [t.uuid, (rec?.waitsBefore ?? 0) + i]));
    const asleep = rec?.status === "suspended" || rec?.status === "exited";
    const changes = new Map<string, Partial<PendingSend>>();
    for (const p of [...pending, ...fresh]) {
      const s = sends.current.get(p.key);
      if (!s) continue;
      const before = places.get(s.uuid);
      if (before !== undefined) changes.set(p.key, { uuid: s.uuid, before });
      else if (p.before !== undefined) {
        const lost = asleep && !p.back && !p.error;
        if (lost) Object.assign(s, { uuid: crypto.randomUUID(), busy: false });
        changes.set(p.key, { before: undefined, ...(lost ? { error: SAY().notStarted } : {}) });
      }
    }
    setPending((l) => [...l, ...fresh].map((p) => ({ ...p, ...changes.get(p.key) })));
  }, [rec?.line, rec?.waitsBefore, rec?.status]);
  const retry = (key: string) => {
    const s = sends.current.get(key);
    if (!s || s.busy) return;
    s.busy = true;
    patch(key, { error: undefined, unconfirmed: false });
    void s.go();
  };
  /** The failed message as it was, taken off the list (to be edited and sent as a new one). */
  const take = (key: string): { text: string; images: SentImage[]; uuid: string } | null => {
    const s = sends.current.get(key);
    if (!s || s.busy) return null;
    dismiss(key);
    return { text: s.text, images: s.attachments ?? [], uuid: s.uuid };
  };
  /** Asks the host for a sent message back. Resolves true once it will not run (then `take` works); else it stays in the list as it is. */
  const back = async (key: string): Promise<boolean> => {
    const s = sends.current.get(key);
    if (!s || asking.current.has(key)) return false;
    asking.current.add(key);
    patch(key, { back: "asking" });
    // Nobody answered: it may be gone or not, so neither is said and he can ask again.
    const got = await takeBack(id, s.uuid).then((yes) => (yes ? "done" as const : "read" as const), () => "failed" as const);
    asking.current.delete(key);
    if (got === "done") s.busy = false;
    patch(key, { back: got });
    return got === "done";
  };
  return { pending, send, dismiss, retry, take, back };
}
