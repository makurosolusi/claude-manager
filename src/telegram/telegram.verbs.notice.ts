import { hostname } from "node:os";
import type { PairedOwner } from "./telegram.contracts.ts";
import type { TgApi } from "./telegram.types.ts";

// The warning the paired owner gets before the dashboard changes their link (token, pairing): defense in depth next to H3.

/** Longest wait for the warning to the paired owner; the change goes ahead after it either way. */
export const CHANGE_NOTICE_MS = 2_500;

/** What the paired owner reads before the dashboard changes their link. */
export const changeNotice = (at: number, remotes: readonly string[] = []): string =>
  `Your claude-manager Telegram link was changed from the dashboard on ${hostname()} at ${new Date(at).toLocaleString()}. If this wasn't you, open the dashboard and check Settings › Telegram.` +
  (remotes.length ? ` The remotes linked to this bot (${remotes.join(", ")}) are unlinked now; link them again in Settings › Telegram › Remotes.` : "");

export interface NoticeDeps {
  owner: () => PairedOwner | null;
  api: () => TgApi | null;
  now: () => number;
  log: (line: string) => void;
  /** test-only: replaces CHANGE_NOTICE_MS. */
  ms?: number;
  /** Linked remotes this change unlinks; named in the message. */
  remotes?: readonly string[];
}

/** Tells the paired owner through the current bot. Best effort, at most `ms`, and never throws, so it cannot block the change. */
export async function warnOwner(d: NoticeDeps): Promise<void> {
  const o = d.owner(), api = d.api();
  if (!o || !api) return;
  const ms = d.ms ?? CHANGE_NOTICE_MS;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const limit = new Promise<"timeout">((r) => { timer = setTimeout(() => r("timeout"), ms); });
  try {
    const r = await Promise.race([api.call("sendMessage", { chat_id: o.chatId, text: changeNotice(d.now(), d.remotes) }, ms), limit]);
    if (r === "timeout") d.log(`telegram: the paired owner was not warned of a link change within ${ms} ms; going ahead`);
  } catch (err) {
    d.log(`telegram: warning the paired owner of a link change failed; going ahead: ${err instanceof Error ? err.message : String(err)}`);
  } finally {
    clearTimeout(timer);
  }
}
