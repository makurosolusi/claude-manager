import { existsSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { ownerAddressLine, ownerLanguageLine, summaryFor } from "../brain/brain.inject.ts";
import { upgradedGlobal } from "../brain/brain.global.store.ts";
import { latelyFor } from "../brain/brain.lately.ts";
import { brainFile, ensureBrainDir } from "../brain/brain.paths.ts";
import * as store from "../brain/brain.store.ts";
import { deviceMapBlock } from "../brain/brain.devicemap.ts";
import type { InstallRecord } from "../install/install.manifest.ts";
import { peerRow } from "../managers/peer.message.ts";
import { isSaid, readPage } from "../managers/transcript.read.ts";
import { outsideMessageTurns } from "../peers/peers.turn.text.ts";
import { USER_MESSAGE_MAX_BYTES } from "./chat.process.ts";
import type { ManagerRecord } from "./host.types.ts";
import { identityLine } from "./manager.label.ts";
import { projectRootOf } from "./pins.ts";
import { vaultDir } from "./vault.ts";
import { markNextSession } from "../reminders/reminder.store.ts";
import { featureMapBlock } from "../features/features.map.ts";
import { stripRef } from "../tasks/reply.line.ts";
import { nodesBlock } from "../nodes/nodes.context.ts";
import { remindersBlock } from "../commands/hook.reminders.ts";

// What the host puts into a manager's first turn (the brain summary without lifecycle hooks, the takeover turn), the
// record of that injection, and the brain dir a child reads.

export const TAKEOVER_MESSAGES = 20;
export const TAKEOVER_MESSAGES_MAX_BYTES = 4096;
export const TAKEOVER_TEXT = "Take over from the previous manager.";
const TAKEOVER_ROW_CHARS = 400;
const bytes = (s: string) => Buffer.byteLength(s);

/** True when an install registered the lifecycle hooks for sessions in `cwd` (user scope, or this project's scope). */
export function hooksCover(installs: InstallRecord[], cwd: string): boolean {
  const root = projectRootOf(cwd);
  return installs.some((r) => !!r.hooks?.length && (r.scope === "user" || dirname(dirname(r.settingsPath)) === root));
}

/** Last messages of a session (vault copy first, else its transcript), newest kept, at most `maxBytes`. */
export function lastMessages(rec: ManagerRecord, maxBytes = TAKEOVER_MESSAGES_MAX_BYTES): string {
  const vault = join(vaultDir(), `${rec.sessionId ?? rec.id}.jsonl`);
  const path = existsSync(vault) ? vault : rec.transcriptPath && existsSync(rec.transcriptPath) ? rec.transcriptPath : null;
  if (!path) return "";
  const rows = readPage(path, { limit: TAKEOVER_MESSAGES }).items.filter(isSaid).filter(outsideMessageTurns()).map((m) => {
    const text = [m.role === "user" ? stripRef(m.text) : m.text, ...m.tools.map((t) => `[tool] ${t}`)].filter(Boolean).join(" ").replace(/\s+/g, " ");
    return `${peerRow(m.text) ? "worker or other session" : m.role}: ${text.length > TAKEOVER_ROW_CHARS ? `${text.slice(0, TAKEOVER_ROW_CHARS)}...` : text}`;
  });
  const out: string[] = [];
  for (let i = rows.length - 1, used = 0; i >= 0 && used + bytes(rows[i]!) + 1 <= maxBytes; used += bytes(rows[i]!) + 1, i--) out.unshift(rows[i]!);
  return out.join("\n");
}

/**
 * The Reminders block for this manager's project (same text as the SessionStart hook). A next-session reminder is shown as
 * such and turned due in the background; the host's reminder tick then fires it. A failure leaves the block out.
 */
function remindersFor(rec: ManagerRecord): string {
  try {
    const block = remindersBlock(rec.cwd);
    if (block) void markNextSession(projectRootOf(rec.cwd)).catch((err: unknown) => process.stderr.write(`host: next-session reminders not marked for ${rec.id}: ${err instanceof Error ? err.message : String(err)}\n`));
    return block;
  } catch (err) {
    process.stderr.write(`host: reminders left out of the first turn of ${rec.id}: ${err instanceof Error ? err.message : String(err)}\n`);
    return "";
  }
}

/** `text` with the brain summary prepended and the etag injected, or null when there is nothing to add or it won't fit. */
export function withSummary(rec: ManagerRecord, text: string): { text: string; etag: string } | null {
  const view = store.readBrain(rec.brainKey);
  const source = rec.transcriptPath ? "resume" : "startup";
  const summary = summaryFor(view, { source, lastInjectedEtag: view.meta.injected?.etag, path: brainFile(rec.brainKey), global: upgradedGlobal(), lately: latelyFor(rec.cwd) });
  const reminders = remindersFor(rec);
  const language = [ownerLanguageLine(), ownerAddressLine()].filter(Boolean).join("\n\n");
  const nodes = nodesBlock();
  const who = identityLine(rec);
  const features = featureMapBlock();
  const fit = (parts: string[]) => {
    const out = [...parts.filter(Boolean), text].join("\n\n");
    return bytes(out) <= USER_MESSAGE_MAX_BYTES ? out : null;
  };
  // The feature map stays in every step: a manager must know its own features even when the notes don't fit.
  const devices = deviceMapBlock(rec.cwd);
  // The device map goes first when the message is too big: it is a pointer, not the manager's own notes.
  const out = fit([who, features, language, summary, reminders, nodes, devices]) ?? fit([who, features, language, summary, reminders, nodes]) ?? fit([who, features, language, summary, reminders]) ?? fit([who, features, language, summary]) ?? fit([who, features, summary]) ?? fit([who, features]) ?? fit([who]);
  return out ? { text: out, etag: view.etag } : null;
}

/** The child's brain dir (created 0700, `meta.cwd` filled once), for `--add-dir`. Throws when it can't be made. */
export function brainDirFor(rec: ManagerRecord): string {
  const dir = ensureBrainDir(rec.brainKey);
  const meta = store.readMeta(rec.brainKey);
  if (!meta.cwd) store.writeMeta(rec.brainKey, { ...meta, cwd: projectRootOf(rec.cwd) });
  return dir;
}

/** Records `meta.injected` for project `key` (the current brain etag when none is given). Throws on a broken meta.json. */
export function recordInjected(key: string, at: Date, etag?: string): void {
  const meta = store.readMeta(key);
  store.writeMeta(key, { ...meta, injected: { etag: etag ?? store.readBrain(key).etag, at: at.toISOString() } });
}

/** Why a new manager takes over: `full` = the owner went on in a new chat because the old one's memory was nearly full (chat.next.ts); `lost` = the old session can't go on. */
export type TakeoverWhy = "full" | "lost";

/** The takeover turn for a manager replacing `old` (§7.5 one-tap recovery 2); `etag` is set when it carries the summary. */
export function takeoverTurn(old: ManagerRecord, why: TakeoverWhy): { text: string; etag: string | null } {
  const view = store.readBrain(old.brainKey);
  const summary = summaryFor(view, { source: "startup", path: brainFile(old.brainKey), global: upgradedGlobal(), lately: latelyFor(old.cwd) });
  const tasks = view.sections.tasks.map((i) => `- ${i.text}`).join("\n") || "- none recorded";
  const last = lastMessages(old) || "(none saved)";
  const parts = [
    `[claude-manager] You are taking over as manager of ${basename(old.cwd)}; ${why === "full" ? "the owner goes on here because the memory of the previous chat was nearly full" : `the previous session ${old.id.slice(0, 8)} is unavailable`}.`,
    ownerLanguageLine(), ownerAddressLine(), summary, `Open tasks:\n${tasks}`, `Last messages:\n${last}`, `${TAKEOVER_TEXT} Confirm in three lines what we're doing, then continue.`,
  ];
  const full = parts.filter(Boolean).join("\n\n");
  // Too big: drop the summary; the full brain is still readable through --add-dir.
  if (bytes(full) > USER_MESSAGE_MAX_BYTES) return { text: parts.filter((p) => p && p !== summary).join("\n\n"), etag: null };
  return { text: full, etag: summary ? view.etag : null };
}
