// What the Work board shows for research, plans, plan steps and owner requests: progress, kind labels, links and the owner's words.
import type { TaskHistory, TaskKind, TaskListItem } from "../../tasks/tasks.types.ts";
import { isOpen } from "../../tasks/tasks.types.ts";
import { stripTaskId } from "./task.title.ts";
import { words } from "../../lang/lang.ts";
import { withoutMarks } from "../../attachments/picture.marks.ts";

type Doc = Pick<TaskListItem, "kind" | "doc" | "status" | "parentId" | "subtasks" | "subtasksDone" | "body">;

/** The words of a card's kind chip; a plain task has none. */
export const KIND_LABEL = words<Record<TaskKind, string>>(
  { request: "Request", research: "Research", plan: "Plan", step: "Step", item: "Note item" },
  { request: "Permintaan", research: "Riset", plan: "Rencana", step: "Langkah", item: "Butir catatan" },
);
const PARENT = words({ plan: "Plan", research: "Research", parent: "Parent" }, { plan: "Rencana", research: "Riset", parent: "Induk" });
/** The history note the host writes with the owner's own words when it files a request (tasks.inbox.ts `why`). */
export const OWNER_REQUEST_WHY = "owner request";
/** Longest quote of the owner's words on a card. */
export const QUOTE_MAX = 160;

export const kindLabel = (t: Pick<Doc, "kind">): string | null => (t.kind ? KIND_LABEL()[t.kind] : null);
/** A research or plan document card. */
export const isDocCard = (t: Pick<Doc, "kind">): boolean => t.kind === "research" || t.kind === "plan";

/** Plan progress: its steps done of all, e.g. "3/7"; null for anything but a plan with steps. */
export interface Progress { done: number; total: number; pct: number; text: string }
export function planProgress(t: Pick<Doc, "kind" | "subtasks" | "subtasksDone">): Progress | null {
  if (t.kind !== "plan" || t.subtasks <= 0) return null;
  const done = Math.min(Math.max(t.subtasksDone, 0), t.subtasks);
  return { done, total: t.subtasks, pct: Math.round((done / t.subtasks) * 100), text: `${done}/${t.subtasks}` };
}

/** What the card's parent link is called: a step's parent is its plan, a plan's its research. */
export function parentLabel(t: Pick<Doc, "kind" | "parentId">): string | null {
  if (t.parentId == null) return null;
  return t.kind === "step" ? PARENT().plan : t.kind === "plan" ? PARENT().research : PARENT().parent;
}

/** The repo-relative file of a research or plan card (a step's `#key` dropped); null for the others. */
export const docFile = (t: Pick<Doc, "kind" | "doc">): string | null => (isDocCard(t) && t.doc ? t.doc.split("#")[0]! : null);

/** "docs/plans/tasks-ux_t122.md" -> "Tasks ux t122": a file name in words. */
export function fileWords(path: string): string {
  const base = path.split("#")[0]!.split("/").filter(Boolean).at(-1) ?? path;
  const spaced = base.replace(/\.[a-z0-9]+$/i, "").replace(/[-_.\s]+/g, " ").trim();
  return spaced ? spaced[0]!.toUpperCase() + spaced.slice(1) : path;
}

/** The title a card shows: a doc indexed without a heading (title = its path) reads as its file name in words; no leading "T-n". */
export function cardTitle(t: Pick<TaskListItem, "title" | "doc">): string {
  const pathLike = (t.doc && (t.title === t.doc || t.title === t.doc.split("#")[0])) || /^[\w./-]+\.md$/i.test(t.title.trim());
  return stripTaskId(pathLike ? fileWords(t.title.trim()) : t.title);
}

type Said = readonly Pick<TaskHistory, "kind" | "why" | "new">[];
const flatten = (text: string | null | undefined): string => (text ?? "").replace(/\s+/g, " ").trim();
const saidBy = (t: Pick<Doc, "body">, history: Said) => flatten(history.find((h) => h.kind === "comment" && h.why === OWNER_REQUEST_WHY)?.new ?? t.body);

/** His words are the description itself (white space aside), so a view that shows the description in full quotes nothing. */
export const quoteIsBody = (t: Pick<Doc, "body">, history: Said): boolean => flatten(t.body) !== "" && saidBy(t, history) === flatten(t.body);

/** The owner's own words on a request card: the filing note in the history, else the body; cut to QUOTE_MAX. */
export function ownerWords(t: Pick<Doc, "kind" | "body">, history: Said = []): string | null {
  if (t.kind !== "request") return null;
  const flat = withoutMarks(saidBy(t, history)).trim(); // a one-line preview has no pictures to open
  if (!flat) return null;
  return flat.length > QUOTE_MAX ? `${flat.slice(0, QUOTE_MAX - 1).trimEnd()}…` : flat;
}

/** Which owner buttons a document card offers: promote an open research, close an open research or plan. */
export function docActions(t: Pick<Doc, "kind" | "status">): { promote: boolean; close: boolean } {
  const open = isOpen(t.status);
  return { promote: open && t.kind === "research", close: open && isDocCard(t) };
}
