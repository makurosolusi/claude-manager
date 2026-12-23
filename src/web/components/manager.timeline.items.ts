import { currentLang } from "../../lang/lang.ts";
import type { BrainHistoryLine } from "../../brain/brain.types.ts";
import type { Approval } from "../../host/approvals.ts";
import type { AgentNode } from "../../server/dashboard.types.ts";
import { settledText } from "@/components/approval.parts.tsx";
import { historyText } from "@/lib/brain.model.ts";
import { DECISION_BADGE, type DecisionRecord } from "@/lib/decisions.client.ts";
import { dayKey, dayLabel } from "@/lib/sessions.day.ts";

/** How many of the newest entries the Timeline shows. */
export const TIMELINE_MAX = 100;
/** Shortest session tag (brain history keeps the first 8 characters of the id). */
const SESSION_TAG_MIN = 8;

export type TimelineKind = "decision" | "delegation" | "memory" | "approval";
export interface TimelineItem { id: string; at: string; kind: TimelineKind; title: string; text?: string }
export interface TimelineSource {
  managerId: string;
  decisions?: readonly DecisionRecord[];
  agents?: readonly AgentNode[];
  history?: readonly BrainHistoryLine[];
  approvals?: readonly Approval[];
  deviceNames?: Record<string, string>;
}

/** Query of `GET /api/decisions` for one manager: only its decisions, newest first. */
export const managerDecisionsQuery = (managerId: string) => ({ manager: managerId, limit: TIMELINE_MAX });

const isSession = (tag: string | undefined, id: string) => !!tag && tag.length >= SESSION_TAG_MIN && id.startsWith(tag);

/** Outside a table: the English says "worker", which the word list allows no table (F10). */
const delegated = (byWorker: boolean, to: string | null | undefined): string => (currentLang() === "id"
  ? `${byWorker ? "Pembantu mendelegasikan" : "Didelegasikan"} ke ${to ?? "pembantu"}`
  : `${byWorker ? "A worker delegated" : "Delegated"} to ${to ?? "a worker"}`);

/** One list from the four sources, newest first, at most TIMELINE_MAX. An entry with no usable time is left out. */
export function timelineItems(s: TimelineSource): TimelineItem[] {
  const all: TimelineItem[] = [
    ...(s.decisions ?? []).map((d): TimelineItem => ({ id: `d:${d.id}`, at: d.at, kind: "decision", title: `${DECISION_BADGE[d.decision].label} · ${d.worker}`, text: [d.summary, d.reason].filter(Boolean).join(" · ") })),
    ...(s.agents ?? []).map((a): TimelineItem => ({ id: `a:${a.id}`, at: a.first_ts ?? "", kind: "delegation", title: delegated(!!a.parent_agent_id, a.agent_type),...(a.description ? { text: a.description } : {}) })),
    ...(s.history ?? []).filter((h) => isSession(h.session, s.managerId)).map((h): TimelineItem => ({ id: `b:${h.ts}`, at: h.ts, kind: "memory", title: historyText(h) })),
    ...(s.approvals ?? []).filter((a) => a.managerId === s.managerId && a.status !== "pending").map((a): TimelineItem => ({ id: `p:${a.id}`, at: a.answeredAt ?? "", kind: "approval", title: settledText(a, s.deviceNames ?? {}), text: a.tool })),
  ];
  const unique = new Map(all.filter((i) => Number.isFinite(Date.parse(i.at))).map((i) => [i.id, i]));
  return [...unique.values()].sort((a, b) => Date.parse(b.at) - Date.parse(a.at)).slice(0, TIMELINE_MAX);
}

export interface TimelineDay { key: string; label: string; items: TimelineItem[] }

/** Newest-first items as one group per local day. */
export function byDay(items: readonly TimelineItem[], now: number): TimelineDay[] {
  const days = new Map<string, TimelineDay>();
  for (const i of items) {
    const key = dayKey(i.at);
    if (!days.has(key)) days.set(key, { key, label: dayLabel(key, now), items: [] });
    days.get(key)!.items.push(i);
  }
  return [...days.values()];
}
