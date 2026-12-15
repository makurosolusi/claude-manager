import type { Database } from "bun:sqlite";
import { parseArgs } from "node:util";
import { cleanPlan, runClean } from "../attachments/attachments.clean.ts";
import { DELETED_KEEP_DAYS } from "../attachments/attachments.delete.ts";
import { storageGroups, storageSummary, type SessionLookup } from "../attachments/attachments.usage.ts";
import { ORPHAN_KEEP_DAYS, type CleanPreview, type FileTotals } from "../attachments/storage.types.ts";
import { callerOf } from "../control/control.caller.ts";
import { openDb } from "../db/db.schema.ts";
import { ownerOnly } from "../policy/policy.owner.ts";
import { TRASH_KEEP_DAYS } from "../server/workspace.chats.trash.ts";
import type { Command } from "./command.types.ts";
import { usageError } from "./command.usage.ts";

const USAGE = `Usage: claude-manager storage list [--by project|chat] [--project <dir>] [--limit <n>] [--json]
       claude-manager storage clean [--older-than <days>] [--trash-only] [--dry-run] [--json]

Chat images stored on this computer. "list" shows what they take, by project or by chat (largest first). "clean" removes
for good the images you deleted, images whose chats are gone from this computer (only once they were found gone at least
${ORPHAN_KEEP_DAYS} days ago) and files nothing names, once they are older than N days. It never removes an image a chat still
shows, nor a chat in the trash: images of trashed chats go when the chat trash purges those chats (after ${TRASH_KEEP_DAYS} days).

  --by          Group by project (default) or chat
  --project     With --by chat: only that project's chats
  --limit       Rows to show, 1 to 100 (default 50)
  --older-than  Only what was deleted at least N days ago (0 = everything; default ${DELETED_KEEP_DAYS})
  --trash-only  Only the images you deleted, not those of gone chats or loose files
  --dry-run     Show exactly what the same clean would remove; change nothing.
                Agents may run this and list; a real clean is the owner's alone

Examples:
  claude-manager storage list --by chat
  claude-manager storage clean --older-than 7 --dry-run`;

const KB = 1024;
/** Bytes as "512 B", "1.4 MB". */
export function bytesText(n: number): string {
  const units = ["B", "KB", "MB", "GB", "TB"];
  let v = Math.max(0, n);
  let u = 0;
  while (v >= KB && u < units.length - 1) { v /= KB; u++; }
  return `${u === 0 ? Math.round(v) : v.toFixed(1)} ${units[u]}`;
}
const filesText = (t: FileTotals): string => `${t.files} file${t.files === 1 ? "" : "s"}, ${bytesText(t.bytes)}`;

/** Chats' project folders and titles from claude-manager's database, in one query. */
export const dbSessionLookup = (db: Database): SessionLookup => (ids) =>
  new Map(db.query<{ id: string; project_cwd: string | null; title: string | null }, [string]>("SELECT id, project_cwd, title FROM sessions WHERE id IN (SELECT value FROM json_each(?))")
    .all(JSON.stringify(ids)).map((r) => [r.id, { root: r.project_cwd, title: r.title ?? r.id.slice(0, 8) }]));

/** The preview as lines: totals, then each file with why it goes. */
export function previewLines(p: CleanPreview): string[] {
  const head = `Would remove ${filesText({ files: p.count, bytes: p.bytes })} older than ${p.olderThanDays} day(s)${p.scope === "trash" ? " (deleted images only)" : ""}; ${p.keptReferenced} kept because a chat still shows them.`;
  const held = p.heldByTrashedChats.files > 0 ? [`${filesText(p.heldByTrashedChats)} held by trashed chats; freed when those chats are purged.`] : [];
  return [head, ...held, ...p.items.map((e) => `  ${e.reason.padEnd(12)} ${bytesText(e.bytes).padStart(9)}  ${new Date(e.since).toISOString().slice(0, 10)}  ${e.sha.slice(0, 12)}`), ...(p.more ? [`  … and ${p.count - p.items.length} more`] : [])];
}

async function list(args: string[]): Promise<number> {
  let values;
  try {
    ({ values } = parseArgs({ args, options: { by: { type: "string", default: "project" }, project: { type: "string" }, limit: { type: "string", default: "50" }, json: { type: "boolean", default: false } }, allowPositionals: false }));
  } catch (err) {
    throw usageError("storage list", (err as Error).message.replace(/\.$/, ""), USAGE);
  }
  if (values.by !== "project" && values.by !== "chat") throw usageError("storage list", `--by takes project or chat, not ${JSON.stringify(values.by)}`, USAGE);
  const limit = Number(values.limit);
  const db = openDb();
  try {
    const summary = await storageSummary();
    const groups = storageGroups({ by: values.by, ...(values.project !== undefined ? { project: values.project } : {}), limit }, dbSessionLookup(db));
    if (values.json) console.log(JSON.stringify({ summary, groups }, null, 2));
    else {
      console.log([`Chat images: ${filesText(summary.live)} shown in chats; trash ${filesText(summary.trash)}; orphaned ${filesText(summary.orphans)}; unreferenced ${filesText(summary.unreferenced)}; thumbnails ${filesText(summary.thumbs)}; on disk ${bytesText(summary.disk.bytes)}.`,
        ...groups.items.map((g) => `  ${bytesText(g.bytes).padStart(9)}  ${String(g.files).padStart(5)} file(s)  ${g.title}${g.root && g.kind === "chat" ? `  (${g.root})` : g.root ? `  ${g.root}` : ""}`),
        ...(groups.next ? ["  … more: use --json and a larger --limit"] : [])].join("\n"));
    }
  } finally {
    db.close();
  }
  return 0;
}

async function clean(args: string[]): Promise<number> {
  let values;
  try {
    ({ values } = parseArgs({ args, options: { "older-than": { type: "string" }, "trash-only": { type: "boolean", default: false }, "dry-run": { type: "boolean", default: false }, json: { type: "boolean", default: false } }, allowPositionals: false }));
  } catch (err) {
    throw usageError("storage clean", (err as Error).message.replace(/\.$/, ""), USAGE);
  }
  const days = values["older-than"];
  if (days !== undefined && !/^\d{1,4}$/.test(days)) throw usageError("storage clean", `--older-than takes a whole number of days, not ${JSON.stringify(days)}`, USAGE);
  const o = { olderThanDays: days === undefined ? DELETED_KEEP_DAYS : Number(days), scope: values["trash-only"] ? "trash" as const : "all" as const };
  const out = (data: unknown, text: string) => console.log(values.json ? JSON.stringify(data, null, 2) : text);
  if (values["dry-run"]) {
    const p = cleanPlan(o);
    out(p, previewLines(p).join("\n"));
    return 0;
  }
  ownerOnly(callerOf(), "delete stored chat images");
  const r = await runClean(o);
  out(r, `Removed ${filesText(r.removed)}; ${r.keptReferenced} kept because a chat still shows them.`);
  return 0;
}

export const storageCommand: Command = {
  name: "storage",
  summary: "Show and clean the chat images stored on this computer",
  usage: USAGE,
  async run(args) {
    const [sub, ...rest] = args;
    if (sub === "list") return list(rest);
    if (sub === "clean") return clean(rest);
    throw usageError("storage", sub ? `unknown subcommand ${JSON.stringify(sub)}` : "say list or clean", USAGE);
  },
};
