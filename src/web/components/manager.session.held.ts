import { useEffect, useRef } from "react";
import type { ManagerRecord } from "../../host/host.types.ts";
import type { UiMessage } from "../../managers/transcript.read.ts";
import { emptyView, olderThanLive, type ChatView } from "@/components/manager.session.model.tsx";
import { heldKey, hold, peek } from "@/lib/api.store.ts";
import { rememberedManagers } from "@/lib/managers.list.shared.ts";
import type { ChatMessage } from "@/lib/managers.model.ts";
import { keptChat, stillRow, type HeldChat } from "@/lib/view.tab.allow.ts";

// The last rows of a chat, held when it is left (another chat, a reload), so that it is drawn at once when it is opened again
// (docs/plans/chat-keeps.md, 2B). They say nothing about now: no turn, no approval, no helper, until the chat is read.

const nameOf = (id: string): string => `chat:${id}`;
/** Ids the reducer gives by position: rows that come later would get the same ones. */
const BY_POSITION = /^system:/;

/** What a chat starts from until it is read: its row at rest and its last rows; null when either is not held. */
export function heldStart(id: string): { manager: ManagerRecord; view: ChatView } | null {
  const held = peek(heldKey(nameOf(id)))?.data as HeldChat | undefined;
  const row = rememberedManagers()?.managers.find((m) => m.id === id);
  if (!held?.rows.length || !row) return null;
  const messages = held.rows.map((m) => (BY_POSITION.test(m.id) ? { ...m, id: `kept:${m.id}` } : m));
  const view = emptyView();
  return { manager: stillRow(row), view: { ...view, chat: { ...view.chat, messages }, kept: true } };
}

/** The rows of a chat that are finished and say something, oldest first. */
export function finishedRows({ chat }: ChatView, earlier: readonly UiMessage[]): ChatMessage[] {
  const older = olderThanLive(earlier, chat).map(({ ts, ...m }): ChatMessage => ({ ...m, toolIds: [], ...(ts ? { at: Date.parse(ts) } : {}) }));
  const last = chat.messages.at(-1);
  const open = chat.turn === "running" && last?.role === "assistant" ? last.id : undefined; // it may still grow
  return [...older, ...chat.messages].filter((m) => m.id !== open && !(m.id in chat.streaming) && m.system !== "compacting" && (m.role !== "assistant" || m.text !== "" || !!m.error));
}

/** Holds the chat on screen for the next time it is opened: when it leaves the page, and before the tab's copy is written (view.tab.ts). */
export function useHoldChat(id: string, view: ChatView, earlier: readonly UiMessage[]): void {
  const now = useRef({ view, earlier });
  now.current = { view, earlier };
  useEffect(() => {
    const keep = () => {
      if (now.current.view.kept) return; // still what was held
      const kept = keptChat({ rows: finishedRows(now.current.view, now.current.earlier) });
      if (kept?.rows.length) hold(nameOf(id), kept);
    };
    const hidden = () => { if (document.visibilityState === "hidden") keep(); };
    // Capture: main.tsx writes the copy on these same events.
    window.addEventListener("pagehide", keep, true);
    window.addEventListener("visibilitychange", hidden, true);
    return () => {
      window.removeEventListener("pagehide", keep, true);
      window.removeEventListener("visibilitychange", hidden, true);
      keep();
    };
  }, [id]);
}
