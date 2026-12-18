import type { BudgetUse, MemoryItem, MemoryScope } from "../../brain/brain.memory.types.ts";
import { withQuery } from "./api.client.ts";
import { call } from "./managers.client.ts";

const BASE = "/api/brain/_global";
const enc = encodeURIComponent;

/** GET /api/brain/_global: global notes, suggestions and (with a key) the project's budget use. */
export interface GlobalView {
  items: MemoryItem[];
  candidates: MemoryItem[];
  /** Suggestions that expired undecided (newest last). */
  expired?: MemoryItem[];
  etag: string;
  budget?: BudgetUse;
}

export type GlobalItemAction = "edit" | "pin" | "unpin" | "remove" | "confirm";

/** Global note calls; tests pass a fake. */
export interface GlobalBrainApi {
  get: (key?: string) => Promise<GlobalView>;
  add: (text: string, pinned?: boolean) => Promise<{ result: { item: MemoryItem; merged: boolean } }>;
  item: (id: string, action: GlobalItemAction, text?: string) => Promise<{ result: MemoryItem }>;
  move: (from: MemoryScope, id: string, key: string) => Promise<{ result: MemoryItem }>;
  candidate: (id: string, action: "promote" | "dismiss") => Promise<unknown>;
}

export const globalBrainApi: GlobalBrainApi = {
  get: (key) => call("GET", withQuery(BASE, { key })),
  add: (text, pinned) => call("POST", `${BASE}/items`, { text, ...(pinned ? { pinned } : {}) }),
  item: (id, action, text) => call("POST", `${BASE}/items/${enc(id)}`, { action, ...(text !== undefined ? { text } : {}) }),
  move: (from, id, key) => call("POST", `${BASE}/move`, { from, id, key }),
  candidate: (id, action) => call("POST", `${BASE}/candidates/${enc(id)}`, { action }),
};
