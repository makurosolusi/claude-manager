import { useEffect, useRef, useState } from "react";
import type { PendingSend } from "@/components/manager.session.actions.tsx";
import type { ManagerRecord } from "../../host/host.types.ts";
import { stripRef } from "../../tasks/reply.line.ts";
import { dropUnsent, sendCalled } from "./call.unsent.ts";
import { ManagersApiError, NotConfirmedError, sendUntilLanded, takeBack, whyOf } from "./managers.client.ts";
import type { DraftImage } from "./chat.draft.ts";
import { splitPointing, takeFocusLine } from "./companion.focus.ts";
import { sendWorkspaceMessage, type Spoken } from "./workspace.client.ts";
import { withNote } from "./quick.client.ts";
import { words } from "../../lang/lang.ts";

/** In place of the server's words, which name a socket path. */
const SAY = words(
  { hostOff: "Claude is not running.", notStarted: "It did not start.", kept: "Not read yet. It goes with your next message." },
  { hostOff: "Claude tidak berjalan.", notStarted: "Belum sempat dimulai.", kept: "Belum dibaca. Ikut bersama pesan Anda berikutnya." },
);

/** A sent image as the composer had it: its staged id and its name, enough to put it back. */
export type SentImage = DraftImage;

/**
 * Sends from this tab with "sending…" shown until the host echoes the message (same uuid). Like `useSessionActions.send`, plus
 * attachments. A failed one stays in the list: `retry` sends it again under the same uuid, `take` hands it back for editing.
 * `onHostOff`: it was not taken because the service that runs Claude is off.
 * `rec`: the chat's record; his messages waiting there to be read (`waiting`) or for a free place (`line`) are listed too, so they
 * are still there after he left the page, after a reload and on another device.
 */
export function useWorkspaceSend(id: string, onHostOff?: (key: string) => void, rec?: Pick<ManagerRecord, "status" | "line" | "waitsBefore" | "waiting" | "unread">) {
  const [pending, setPending] = useState<PendingSend[]>([]);
  const hostOff = useRef(onHostOff);
  hostOff.current = onHostOff;
  /** How to send each listed message again, by key; `busy` while an ask is out, so a double click sends once. */
  const sends = useRef(new Map<string, { text: string; uuid: string; attachments?: SentImage[]; busy: boolean; go: () => Promise<boolean> }>());
  /** Messages he asked back, while the answer is out. */
  const asking = useRef(new Set<string>());
  /** Rows made from the record, not sent from this mount (by key), and the ids it has listed as not read yet. */
  const built = useRef(new Set<string>());
  const unreadIds = useRef(new Set<string>());
  const patch = (key: string, p: Partial<PendingSend>) => setPending((l) => l.map((x) => (x.key === key ? { ...x, ...p } : x)));
  const dismiss = (key: string) => { sends.current.delete(key); setPending((l) => l.filter((x) => x.key !== key)); };
  /**
   * Resolves true once the host accepted the message (or its outcome stayed unknown: it may have arrived), false when the send
   * failed. Words after a call are asked for much longer (call.unsent.ts), and there an unknown outcome is false. `landed` runs when a later `retry` gets it through (the composer's saved draft goes then). `uuid`: the id it was tried under before.
   */
  const send = (text: string, attachments?: SentImage[], now = false, question = false, dictated: Spoken = false, landed?: () => void, uuid: string = crypto.randomUUID(), named = false): Promise<boolean> => {
    const key = crypto.randomUUID();
    setPending((l) => [...l, { key, text, at: Date.now(), ...(attachments?.length ? { imageCount: attachments.length } : {}) }]);
    return entryFor(key, uuid, text, attachments, now, question, dictated, landed, named).go();
  };
  /** Lists a message that cannot go yet as on its way; the returned call takes it off, for `send` to list it again. Its `took`
   *  marks it as done on screen. */
  const hold = (text: string, imageCount = 0): (() => void) & { took(): void } => {
    const key = crypto.randomUUID();
    setPending((l) => [...l, { key, text, at: Date.now(), held: true, ...(imageCount ? { imageCount } : {}) }]);
    return Object.assign(() => dismiss(key), { took: () => patch(key, { screen: true }) });
  };
  /**
   * How `key` is sent; `uuid` is kept across asks and retries: the host files one message per uuid, so it is never sent twice.
   * `named`: it ends with the ref line of the uuid it goes under (reply.line.ts).
   */
  const entryFor = (key: string, uuid: string, text: string, attachments?: SentImage[], now = false, question = false, dictated: Spoken = false, landed?: () => void, named = false) => {
    // What the owner points at, taken once for every retry. A row made from the record has it in its words: what he points at now stays his.
    // A quick answer's note (T-2373) travels the same way.
    const context = built.current.has(key) ? undefined : withNote(id, text, takeFocusLine(text, !!dictated, undefined, id));
    if (context) patch(key, { context });
    let retried = false;
    const ask = () => sendWorkspaceMessage(id, text, attachments, now, question, entry.uuid, dictated, context, named);
    const called = dictated === "called";
    const go = () => (called ? sendCalled({ id, text, uuid: entry.uuid, context, named, at: Date.now() }, ask) : sendUntilLanded(ask)).then((r) => {
      patch(key, { uuid: r.uuid, ...(r.images ? { images: r.images } : {}) });
      if (retried) landed?.();
      return true;
    }, (e: unknown) => {
      retried = true;
      entry.busy = false;
      if (called) dropUnsent(entry.uuid); // the row keeps them from here on
      // Unconfirmed: keep the uuid so the message drops out of the list once the host echoes it.
      if (e instanceof NotConfirmedError) { patch(key, { uuid: entry.uuid, error: whyOf(e), unconfirmed: true }); return !called; } // true: the saved draft goes too, or it would come back and be sent a second time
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
  // One listed as not read that leaves the list was read (the chat then has it) or taken back elsewhere: the row made for it goes.
  useEffect(() => {
    const line = rec?.line ?? [], waiting = rec?.waiting ?? [];
    if (!line.length && !waiting.length && !pending.length) return;
    const known = new Set([...sends.current.values()].map((s) => s.uuid));
    const fresh = [...waiting, ...line].filter((t) => !known.has(t.uuid)).map((t): PendingSend => {
      built.current.add(t.uuid);
      const text = stripRef(t.text); // he never sees it; a send from here adds it again under the uuid it goes with
      Object.assign(entryFor(t.uuid, t.uuid, text, undefined, false, false, false, undefined, text !== t.text), { busy: false });
      return { key: t.uuid, uuid: t.uuid, text, ...(t.images ? { bare: true } : {}), ...(typeof t.images === "number" ? { imageCount: t.images } : {}) };
    });
    const places = new Map(line.map((t, i) => [t.uuid, (rec?.waitsBefore ?? 0) + i]));
    const unread = new Set(waiting.map((t) => t.uuid));
    const asleep = rec?.status === "suspended" || rec?.status === "exited";
    const changes = new Map<string, Partial<PendingSend>>();
    const gone = new Set<string>();
    for (const p of [...pending, ...fresh]) {
      const s = sends.current.get(p.key);
      if (!s) continue;
      const before = places.get(s.uuid);
      if (before !== undefined) changes.set(p.key, { uuid: s.uuid, before });
      else if (unread.has(s.uuid)) {
        unreadIds.current.add(s.uuid);
        // In the note of a chat that ended: it goes with his next message, so it is not offered to be sent again.
        const kept = rec?.unread?.uuids.includes(s.uuid);
        changes.set(p.key, { uuid: s.uuid, before: undefined, ...(kept ? { error: SAY().kept, unconfirmed: true, bare: true } : p.unconfirmed ? { error: undefined, unconfirmed: false } : {}) });
      } else if (unreadIds.current.has(s.uuid)) {
        if ((built.current.has(p.key) || p.error === SAY().kept) && (!p.back || p.back === "read")) gone.add(p.key);
      } else if (p.before !== undefined) {
        const lost = asleep && !p.back && !p.error;
        if (lost) Object.assign(s, { uuid: crypto.randomUUID(), busy: false });
        changes.set(p.key, { before: undefined, ...(lost ? { error: SAY().notStarted } : {}) });
      }
    }
    setPending((l) => [...l, ...fresh].filter((p) => !gone.has(p.key)).map((p) => ({ ...p, ...changes.get(p.key) })));
  }, [rec?.line, rec?.waitsBefore, rec?.status, rec?.waiting, rec?.unread]);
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
    return { text: built.current.has(key) ? splitPointing(s.text).text : s.text, images: s.attachments ?? [], uuid: s.uuid };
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
  return { pending, send, hold, dismiss, retry, take, back };
}
