import { useEffect, useState } from "react";
import { useManagersSocket } from "./use.managers.ts";

/** What the CLI announced at start: commands and skills for the `/` menu, the permission mode in force and the model it runs. */
export interface ChatMeta { slashCommands: string[]; skills: string[]; permissionMode: string | null; model: string | null }

export const EMPTY_META: ChatMeta = { slashCommands: [], skills: [], permissionMode: null, model: null };

const names = (v: unknown): string[] =>
  Array.isArray(v) ? v.flatMap((x) => (typeof x === "string" ? [x] : typeof (x as { name?: unknown })?.name === "string" ? [(x as { name: string }).name] : [])) : [];

const typeOf = (e: unknown) => (e as { type?: unknown } | null)?.type;

/** The newest `meta` event of a list, with a later `mode` event (the mode changed) on top; undefined when it holds neither. */
export function metaOf(events: readonly unknown[]): ChatMeta | undefined {
  const at = events.findLastIndex((e) => typeOf(e) === "meta");
  const m = events[at] as Record<string, unknown> | undefined;
  const mode = events.slice(at + 1).findLast((e) => typeOf(e) === "mode") as { permissionMode?: unknown } | undefined;
  if (!m && !mode) return undefined;
  const base: ChatMeta = m
    ? { slashCommands: names(m.slashCommands), skills: names(m.skills), permissionMode: typeof m.permissionMode === "string" ? m.permissionMode : null, model: typeof m.model === "string" && m.model ? m.model : null }
    : EMPTY_META;
  return typeof mode?.permissionMode === "string" ? { ...base, permissionMode: mode.permissionMode } : base;
}

/** Live `meta` of one chat, from the snapshot and event frames of the shared socket; empty until the CLI has announced it. */
export function useChatMeta(id: string): ChatMeta {
  const socket = useManagersSocket();
  const [meta, setMeta] = useState<ChatMeta>(EMPTY_META);
  useEffect(() => {
    // A lone `mode` event changes only the mode: commands and skills stay.
    const take = (events: unknown[]) => {
      const m = metaOf(events);
      if (m) setMeta((cur) => (events.some((e) => typeOf(e) === "meta") ? m : { ...cur, permissionMode: m.permissionMode ?? cur.permissionMode }));
    };
    const offs = [
      socket.on("snapshot", (f: { managerId?: string; events?: unknown[] }) => f.managerId === id && take(f.events ?? [])),
      socket.on("ev", (f: { managerId?: string; ev?: unknown }) => f.managerId === id && take([f.ev])),
    ];
    return () => offs.forEach((off) => off());
  }, [socket, id]);
  return meta;
}
