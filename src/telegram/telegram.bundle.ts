import { bundleKey } from "../host/central.news.ts";
import type { CentralNews } from "../host/host.types.ts";
import { machineName } from "../host/manager.label.ts";
import { APP_NAME, type NewsStore, type TelegramGate } from "./telegram.gate.ts";
import type { OwnerLang } from "./telegram.lang.ts";
import { senderPrefix } from "./telegram.sender.ts";
import { clipText, TG_TEXT_MAX } from "./telegram.text.ts";
import { APP_SENDER } from "./telegram.types.ts";

// #508 The news that waited (telegram.gate.ts), sent as one message without a model: BUNDLE_WAIT_MS after the oldest row,
// then at most every BUNDLE_GAP_MS. The last send is read from the store, so a restart keeps the gap.

export const BUNDLE_WAIT_MS = 15 * 60_000;
export const BUNDLE_GAP_MS = 2 * 3_600_000;
/** While no chat is linked, a row this old is held, so linking later does not flood him. */
export const BUNDLE_STALE_MS = 24 * 3_600_000;
export const BUNDLE_LINES = 10;
const LINE_MAX = 200;
const HEAD_MAX = 80;
/** Room left in one Telegram message for the sender line the gate puts in front. */
const PREFIX_ROOM = 200;

/** `rows` are the waiting ones, oldest first. */
export function bundleDue(rows: readonly Pick<CentralNews, "at">[], lastAt: number | null, now: number, quiet: boolean): boolean {
  if (!rows.length || quiet || now < rows[0]!.at + BUNDLE_WAIT_MS) return false;
  return lastAt === null || now >= lastAt + BUNDLE_GAP_MS;
}

/** One message: up to BUNDLE_LINES lines grouped by project under its manager's name, then how many more wait on the page. */
export function bundleText(rows: readonly Pick<CentralNews, "projectKey" | "project" | "managerId" | "text">[], nameOf: (managerId: string) => string, lang: OwnerLang): string {
  const id = lang === "id";
  const out = [id ? "Kabar dari proyek Anda:" : "News from your projects:"];
  let shown = 0;
  for (const group of Map.groupBy(rows, (r) => r.projectKey).values()) {
    const mine = group.slice(0, BUNDLE_LINES - shown);
    if (!mine.length) break;
    shown += mine.length;
    const names = [...new Set(mine.filter((r) => r.managerId !== APP_SENDER).map((r) => nameOf(r.managerId)))].join(", ");
    out.push("", clipText(names ? `${mine[0]!.project} (${names})` : mine[0]!.project, HEAD_MAX));
    out.push(...mine.map((r) => `• ${clipText(r.text.split("\n", 1)[0]!, LINE_MAX)}`));
  }
  if (rows.length > shown) out.push("", id ? `+${rows.length - shown} lagi di halaman Central` : `+${rows.length - shown} more on the Central page`);
  return clipText(out.join("\n"), TG_TEXT_MAX - PREFIX_ROOM);
}

export interface BundleDeps {
  store: Pick<NewsStore, "waiting" | "mark" | "lastBundleAt">;
  /** The gate's `offer`. */
  offer: TelegramGate["offer"];
  /** A chat is paired and the channel can send. */
  linked: () => boolean;
  /** Quiet hours or sleep mode. */
  quiet: () => boolean;
  now: () => number;
  lang: () => OwnerLang;
  nameOf: (managerId: string) => string;
  /** The Central manager's id, the bundle's sender; null when there is none any more. */
  central: () => string | null;
  log: (line: string) => void;
}

/** Call `tick` on the host's timer; it never throws. */
export function createBundler(d: BundleDeps): { tick(): void } {
  /** Sent, but the mark failed: marked on a later tick, never sent again meanwhile. */
  let unmarked: number[] = [];
  const mark = (ids: number[]) => {
    unmarked = ids;
    d.store.mark(ids, { state: "bundled", at: d.now() });
    unmarked = [];
  };
  return {
    tick() {
      try {
        if (unmarked.length) return mark(unmarked);
        const rows = d.store.waiting();
        const now = d.now();
        if (!d.linked()) {
          const old = rows.filter((r) => now - r.at >= BUNDLE_STALE_MS);
          if (old.length) d.store.mark(old.map((r) => r.id), { state: "held", reason: "stale", at: now });
          return;
        }
        if (!bundleDue(rows, d.store.lastBundleAt(), now, d.quiet())) return;
        const central = d.central();
        const body = bundleText(rows, d.nameOf, d.lang());
        // Without a Central the gate passes it untouched, so the sender line is added here.
        const text = central ? body : `${senderPrefix({ machine: machineName(), project: APP_NAME }, d.log)}\n${body}`;
        const pushed = d.offer({ kind: "summary", urgent: false, managerId: central ?? APP_SENDER, dedupe: bundleKey(Math.max(...rows.map((r) => r.id))), text });
        if (pushed === "queued" || pushed === "duplicate") mark(rows.map((r) => r.id));
      } catch (err) {
        d.log(`telegram: the news bundle failed, trying again: ${err instanceof Error ? err.message : String(err)}`);
      }
    },
  };
}
