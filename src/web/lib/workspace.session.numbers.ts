import { useEffect, useState } from "react";

import type { TodayCost } from "./budget.model.ts";

/** What the Overview's head says: this chat, and what all chats cost `today`. `requested`: the model asked for; differs from `model` when a backup connection answered. */
export interface SessionData { model?: string; requested?: string; usedPct: number | null; costUsd: number; today?: TodayCost }

/** A chat's last known numbers and when they were seen (ms). */
export interface KnownNumbers { usedPct: number | null; costUsd: number; at: number }

/** localStorage key of the last known numbers, by chat. */
export const NUMBERS_KEY = "cm-workspace-chat-numbers";
/** Chats remembered; the oldest go first. */
const NUMBERS_MAX = 50;

function readAll(): Record<string, KnownNumbers> {
  try {
    const all: unknown = JSON.parse(localStorage.getItem(NUMBERS_KEY) ?? "{}");
    return all && typeof all === "object" && !Array.isArray(all) ? (all as Record<string, KnownNumbers>) : {};
  } catch { return {}; } // blocked storage or a foreign value: nothing is known
}

export const readNumbers = (chat: string): KnownNumbers | null => {
  const n = readAll()[chat];
  return n && Number.isFinite(n.at) ? n : null;
};

export function writeNumbers(chat: string, n: KnownNumbers): void {
  const rest = Object.entries({ ...readAll(), [chat]: n }).sort(([, a], [, b]) => b.at - a.at).slice(0, NUMBERS_MAX);
  try { localStorage.setItem(NUMBERS_KEY, JSON.stringify(Object.fromEntries(rest))); } catch { /* storage blocked: the numbers hold for this page view */ }
}

/** The live numbers, with the last known ones where the chat reports none (a paused chat); `at` is set when an old one is shown. */
export function withKnown(s: SessionData, known: KnownNumbers | null): SessionData & { at?: number } {
  const usedPct = s.usedPct ?? known?.usedPct ?? null;
  const costUsd = s.costUsd > 0 ? s.costUsd : known?.costUsd ?? 0;
  const old = known !== null && (usedPct !== s.usedPct || costUsd !== s.costUsd);
  return { ...s, usedPct, costUsd, ...(old ? { at: known.at } : {}) };
}

/** `withKnown` for one chat, remembering what it reports. */
export function useSessionNumbers(chat: string | undefined, s: SessionData): SessionData & { at?: number } {
  const [known] = useState(() => (chat ? readNumbers(chat) : null));
  const now = withKnown(s, known);
  useEffect(() => {
    if (chat && (s.usedPct !== null || s.costUsd > 0)) writeNumbers(chat, { usedPct: now.usedPct, costUsd: now.costUsd, at: Date.now() });
  }, [chat, s.usedPct, s.costUsd]);
  return now;
}
