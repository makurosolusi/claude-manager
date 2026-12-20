import { readFileSync } from "node:fs";
import { join } from "node:path";
import { writeSecretFile } from "../claude/connection.file.ts";
import type { ConnEntry } from "../claude/connections.types.ts";
import { fetchAnthropicModelIds, listModels, suggestModels } from "../gateway/gateway.models.ts";
import type { ConnectionsPort } from "./connections.port.ts";

// The daily free model watch: for each token entry with a saved model map, one models-list call (no tokens spent).
// It tells the owner in one plain line when the provider has a newer model than his saved opus pick, or no longer
// lists a model he uses. It never changes his picks. Each new id is told once, each vanished id once until fixed.

export const MODELS_WATCH_INTERVAL_MS = 24 * 60 * 60 * 1000;

export interface WatchEntryState {
  /** ms of the last check. */
  checkedAt: number;
  /** New ids already told. */
  newTold: string[];
  /** Vanished ids already told and still not fixed. */
  goneTold: string[];
}
export type WatchState = Record<string, WatchEntryState>;
/** Where the watch keeps what it told; an absent store reads as empty. */
export interface WatchStore { read(): WatchState; write(state: WatchState): void }

const isStrings = (v: unknown): v is string[] => Array.isArray(v) && v.every((x) => typeof x === "string");

/** The stored state, keeping only well-formed entries; anything else reads as empty. */
function validWatchState(raw: unknown): WatchState {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
  const out: WatchState = {};
  for (const [id, v] of Object.entries(raw as Record<string, unknown>)) {
    if (!v || typeof v !== "object" || Array.isArray(v)) continue;
    const e = v as Partial<WatchEntryState>;
    if (typeof e.checkedAt !== "number" || !Number.isFinite(e.checkedAt) || !isStrings(e.newTold) || !isStrings(e.goneTold)) continue;
    out[id] = { checkedAt: e.checkedAt, newTold: [...e.newTold], goneTold: [...e.goneTold] };
  }
  return out;
}

/** The store file `<hostDir>/connection.models.json`, written atomically (0600). */
export function fileWatchStore(hostDir: string): WatchStore {
  const file = join(hostDir, "connection.models.json");
  return {
    read: () => {
      try {
        return validWatchState(JSON.parse(readFileSync(file, "utf8")));
      } catch {
        return {}; // missing, unreadable or corrupt: start over, the worst case is one repeated notice
      }
    },
    write: (state) => writeSecretFile(file, JSON.stringify(state)),
  };
}

const list = (e: ConnEntry): Promise<string[] | null> =>
  e.api === "openai" ? listModels(e.baseUrl!, e.token!).catch(() => null) : fetchAnthropicModelIds(e.baseUrl!, e.token!);

/** Whether `other` ranks above the saved pick (the same ranking `suggestModels` uses). */
const newer = (saved: string, other: string) => saved !== other && suggestModels([saved, other]).opus === other;

/** One pass: checks each due entry and sends a line per new notice. Never sends a token. */
export async function modelsTick(port: ConnectionsPort, store: WatchStore, send: (line: string) => void, now: number): Promise<void> {
  const state = store.read();
  const lines: string[] = [];
  let dirty = false;
  for (const e of port.list().entries) {
    if (e.kind !== "token" || !e.models || !e.baseUrl || !e.token) continue;
    const prev = state[e.id];
    if (prev && now - prev.checkedAt < MODELS_WATCH_INTERVAL_MS) continue;
    const ids = await list(e);
    const cur: WatchEntryState = { checkedAt: now, newTold: prev?.newTold ?? [], goneTold: prev?.goneTold ?? [] };
    state[e.id] = cur;
    dirty = true;
    if (!ids) continue; // no list this time: try again tomorrow
    const used = [...new Set(Object.values(e.models))];
    const gone = used.filter((m) => !ids.includes(m));
    for (const m of gone.filter((g) => !cur.goneTold.includes(g))) {
      lines.push(`Model ${m} tidak ada lagi di ${e.name}; koneksi itu akan gagal untuk tugas biasa. Pilih model lain di Settings › Claude.`);
    }
    cur.goneTold = gone;
    const saved = e.models.opus;
    const top = suggestModels(ids).opus;
    if (saved && top && !gone.includes(saved) && newer(saved, top) && !cur.newTold.includes(top)) {
      lines.push(`Penyedia ${e.name} punya model baru ${top} (lebih baru dari pilihan Bapak ${saved}). Ganti di Settings › Claude kalau mau.`);
      cur.newTold.push(top);
    }
  }
  if (dirty) store.write(state); // first: a failing write sends nothing, so the notice is not repeated tomorrow
  for (const line of lines) send(line);
}
