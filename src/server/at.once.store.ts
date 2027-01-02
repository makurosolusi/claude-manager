import { mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { appDir } from "../app.paths.ts";
import type { AtOnceItem } from "../voice/at.once.types.ts";
import { errorText } from "./desktop.deps.ts";
import { atomicWrite } from "./workspace.atomic.ts";

// The sentences the app said for a manager, kept so they stand where they stood after a reload.

export const atOnceFile = (): string => join(appDir(), "at-once.json");
const PER_CHAT = 50, CHATS = 50;
const FILE_MODE = 0o600, DIR_MODE = 0o700;

const isText = (v: unknown): v is string => typeof v === "string";
function isItem(v: unknown): v is AtOnceItem {
  const o = v as Partial<AtOnceItem> | null;
  return !!o && isText(o.id) && isText(o.after) && isText(o.text) && isText(o.at) && isText(o.kind);
}

export type AtOnceStore = ReturnType<typeof createAtOnceStore>;

export function createAtOnceStore(d: { file: string; log(line: string): void }) {
  let held: Map<string, AtOnceItem[]> | null = null;
  const listeners = new Set<(managerId: string, items: AtOnceItem[]) => void>();

  function load(): Map<string, AtOnceItem[]> {
    if (held) return held;
    held = new Map();
    try {
      const all = JSON.parse(readFileSync(d.file, "utf8")) as unknown;
      for (const [id, items] of Object.entries(all ?? {})) if (Array.isArray(items)) held.set(id, items.filter(isItem));
    } catch (err) {
      // Not the error's text: a parse error may quote what he said.
      const code = (err as NodeJS.ErrnoException).code;
      if (code !== "ENOENT") d.log(`at once: reading the sentences (${code ?? (err as Error).name}); starting empty`);
    }
    return held;
  }

  function changed(chats: Map<string, AtOnceItem[]>, managerId: string): void {
    try {
      mkdirSync(dirname(d.file), { recursive: true, mode: DIR_MODE });
      atomicWrite(d.file, new TextEncoder().encode(JSON.stringify(Object.fromEntries(chats))), { mode: FILE_MODE });
    } catch (err) {
      d.log(`at once: saving the sentences: ${errorText(err)}`);
    }
    for (const cb of listeners) {
      try {
        cb(managerId, [...(chats.get(managerId) ?? [])]);
      } catch (err) {
        d.log(`at once: telling of the sentences of ${managerId}: ${errorText(err)}`);
      }
    }
  }

  return {
    list: (managerId: string): AtOnceItem[] => [...(load().get(managerId) ?? [])],
    add(managerId: string, item: AtOnceItem): void {
      const chats = load();
      const list = [...(chats.get(managerId) ?? []).filter((x) => x.id !== item.id), item];
      chats.set(managerId, list.slice(-PER_CHAT));
      const newest = (items: AtOnceItem[]) => items.at(-1)?.at ?? "";
      const oldestFirst = [...chats].sort((a, b) => newest(a[1]).localeCompare(newest(b[1])));
      for (const [id] of oldestFirst.slice(0, Math.max(0, chats.size - CHATS))) chats.delete(id);
      changed(chats, managerId);
    },
    /** Every sentence behind that row. */
    drop(managerId: string, after: string): void {
      const chats = load();
      const list = chats.get(managerId) ?? [];
      const rest = list.filter((x) => x.after !== after);
      if (rest.length === list.length) return;
      if (rest.length) chats.set(managerId, rest);
      else chats.delete(managerId);
      changed(chats, managerId);
    },
    /** Returns the release. */
    on(cb: (managerId: string, items: AtOnceItem[]) => void): () => void {
      listeners.add(cb);
      return () => void listeners.delete(cb);
    },
  };
}
