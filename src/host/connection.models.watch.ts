import { readFileSync } from "node:fs";
import { join } from "node:path";
import { writeSecretFile } from "../claude/connection.file.ts";
import type { ConnEntry } from "../claude/connections.types.ts";
import { loadConfig } from "../config/config.store.ts";
import { TIERS, type Tier } from "../config/config.tiers.ts";
import { fetchAnthropicModelIds, listModels, suggestModels } from "../gateway/gateway.models.ts";
import { readCatalog, type LatestIds } from "../models/models.catalog.ts";
import { refreshCatalog, type RefreshResult } from "../models/models.refresh.ts";
import { TIER_ALIAS_MAP } from "../roles/model.ids.ts";
import type { ConnectionsPort } from "./connections.port.ts";

// The model watch, no tokens spent. Two parts:
// 1. The catalog: `refreshCatalog` covers every connection kind (the subscription login included) and says which models
//    are new and which tier's latest moved. One line per new model and per moved tier, each told once (key `id@family`).
// 2. Per token entry with a saved model map, one models-list call a day: a newer model than his saved opus pick, or a
//    model he uses that the provider no longer lists. It never changes his picks.

export const MODELS_WATCH_INTERVAL_MS = 24 * 60 * 60 * 1000;

export interface WatchEntryState {
  /** ms of the last check. */
  checkedAt: number;
  /** New ids already told (for the catalog entry: `id@family` keys). */
  newTold: string[];
  /** Vanished ids already told and still not fixed. */
  goneTold: string[];
}
export type WatchState = Record<string, WatchEntryState>;
/** The state key of the catalog notices; a connection id never starts with "~". */
export const CATALOG_KEY = "~catalog";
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

/** One line to send; its `code` is unique per line, so the app keeps one notice each. */
export type WatchSend = (line: string, code: string) => void;
/** Test seams: the catalog refresh, the tiers as configured (`auto` = followed, not pinned) and the latest id per family. */
export interface WatchDeps {
  refresh?: () => Promise<RefreshResult>;
  tiers?: () => Promise<{ tiers: Record<Tier, string>; auto: Partial<Record<Tier, string>> }>;
  latest?: () => Partial<LatestIds>;
}

const TIER_LABEL: Record<Tier, string> = { think: "Think", work: "Work", basic: "Basic" };

async function configuredTiers() {
  const cfg = await loadConfig();
  return { tiers: cfg.tiers, auto: (cfg as { tiersAuto?: Partial<Record<Tier, string>> }).tiersAuto ?? {} };
}

/** The catalog lines not told yet: a new model, and per moved tier "now on X" (auto) or "still on Y, X exists" (pinned). */
async function catalogLines(res: RefreshResult, told: string[], d: WatchDeps): Promise<[string, string][]> {
  const lines: [string, string][] = [];
  const add = (key: string, line: string, code: string) => {
    if (told.includes(key)) return;
    told.push(key);
    lines.push([line, code]);
  };
  for (const m of res.added) add(`${m.id}@${m.family}`, `Model baru: ${m.id}.`, `model-new:${m.id}`);
  if (!res.latestChanged.length) return lines;
  const latest = (d.latest ?? (() => readCatalog()?.resolved ?? {}))();
  const { tiers, auto } = await (d.tiers ?? configuredTiers)();
  for (const t of TIERS.filter((x) => res.latestChanged.includes(x))) {
    const family = TIER_ALIAS_MAP[t];
    const id = latest[family];
    if (!id) continue;
    const line = auto[t] !== undefined
      ? `${TIER_LABEL[t]} sekarang pakai ${id} (otomatis terbaru).`
      : `${TIER_LABEL[t]} masih ${tiers[t]}; ada ${id}. Ganti di Settings › Models.`;
    add(`${t}:${id}@${family}`, line, `model-tier:${t}:${id}`);
  }
  return lines;
}

/** One pass: the catalog notices, then each due token entry. Returns the tiers whose latest moved (the caller re-applies). Never sends a token. */
export async function modelsTick(port: ConnectionsPort, store: WatchStore, send: WatchSend, now: number, d: WatchDeps = {}): Promise<Tier[]> {
  const state = store.read();
  const lines: [string, string][] = [];
  let dirty = false;
  let latestChanged: Tier[] = [];
  // A failed refresh must not stop the entry checks; `refreshCatalog` itself never throws for a source failure.
  const res = await (d.refresh ?? (() => refreshCatalog(port, now)))().catch(() => null);
  if (res?.ran) {
    const cat = state[CATALOG_KEY] ?? { checkedAt: now, newTold: [], goneTold: [] };
    lines.push(...(await catalogLines(res, cat.newTold, d)));
    state[CATALOG_KEY] = { ...cat, checkedAt: now };
    latestChanged = res.latestChanged;
    dirty = true;
  }
  for (const e of port.list().entries) {
    if (e.paused || e.kind !== "token" || !e.models || !e.baseUrl || !e.token) continue;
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
      lines.push([`Model ${m} tidak ada lagi di ${e.name}; koneksi itu akan gagal untuk tugas biasa. Pilih model lain di Settings › Claude.`, `model-gone:${e.id}:${m}`]);
    }
    cur.goneTold = gone;
    const saved = e.models.opus;
    const top = suggestModels(ids).opus;
    if (saved && top && !gone.includes(saved) && newer(saved, top) && !cur.newTold.includes(top)) {
      lines.push([`Penyedia ${e.name} punya model baru ${top} (lebih baru dari pilihan Anda ${saved}). Ganti di Settings › Claude kalau mau.`, `model-conn:${e.id}:${top}`]);
      cur.newTold.push(top);
    }
  }
  if (dirty) store.write(state); // first: a failing write sends nothing, so the notice is not repeated tomorrow
  for (const [line, code] of lines) send(line, code);
  return latestChanged;
}
