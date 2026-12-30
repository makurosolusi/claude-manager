import { readFileSync } from "node:fs";
import { join } from "node:path";
import { appDir } from "../app.paths.ts";
import { type AutoMarker, WAIT_NOTICE_MS } from "./update.auto.ts";
import type { UpdateRunState } from "./update.progress.ts";

// The owner's plain-language notice about an automatic update: one dashboard notice and one Telegram alert per outcome.
// Called from a host timer (host.timers.ts); a failed read or write is logged and tried again next time.

export interface NoticeDeps {
  readRun: () => UpdateRunState | null;
  readMarker: () => AutoMarker;
  writeMarker: (m: AutoMarker) => void;
  notice: (code: string, text: string) => void;
  ownerAlert: (title: string, body: string) => unknown;
  log: (line: string) => void;
  now: () => number;
}

const TITLE = "claude-manager";

/** update-run.json as update.run.ts writes it (same path; not imported from there: that module pulls in the dashboard server, which the host must not load). */
export function readUpdateRun(path: string = join(appDir(), "run", "update-run.json")): UpdateRunState | null {
  try {
    return JSON.parse(readFileSync(path, "utf8")) as UpdateRunState;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw new Error(`reading the update state ${path} failed: ${(err as Error).message}`, { cause: err });
  }
}

/** The owner's words for a finished run, or null while it is still going or is not an automatic run. */
export function runText(run: UpdateRunState, version: string, held: boolean): string | null {
  const to = run.to ?? version;
  if (run.phase === "done") return `Pembaruan selesai: sekarang v${to} (dari v${run.from}). Chat tetap berjalan.`;
  if (run.phase === "rolled-back") return `Pembaruan ke v${to} gagal, kembali ke v${run.from}. Dicoba lagi di versi berikutnya.`;
  if (run.phase !== "failed") return null;
  // Held back by the run itself: it failed after the swap, and the old version could not be put back.
  if (held) return `Pembaruan ke v${to} gagal dan v${run.from} belum bisa dipasang kembali.`;
  return `Pembaruan ke v${to} belum berhasil: tidak ada yang berubah. Akan dicoba lagi.`;
}

/** Sends what is due (the end of an automatic run, a release waiting more than 72 h) and records it in the marker. */
export function updateNoticeTick(d: NoticeDeps): void {
  try {
    const marker = d.readMarker();
    const run = d.readRun();
    if (marker.pid > 0 && !marker.announced && run && run.pid === marker.pid) {
      const held = marker.failed?.includes(marker.version) === true;
      const text = runText(run, marker.version, held);
      if (text) {
        // Failed before the swap: not held back, so it runs again; he hears about that version once.
        const early = run.phase === "failed" && !held;
        if (early && marker.failTold === marker.version) return d.writeMarker({ ...marker, announced: true });
        d.notice(`update:${marker.version}`, text);
        const told = d.ownerAlert(TITLE, text) !== "refused";
        // A rolled-back version is kept even when he could not be told: it must not be installed again.
        const failed = run.phase === "rolled-back" && !held ? [...(marker.failed ?? []), marker.version] : marker.failed;
        if (told || failed !== marker.failed) d.writeMarker({ ...marker, announced: told, ...(failed ? { failed } : {}), ...(early && told ? { failTold: marker.version } : {}) });
        return;
      }
    }
    if (marker.waitingSince !== undefined && !marker.waitNotified && marker.waitingVersion && d.now() - marker.waitingSince > WAIT_NOTICE_MS) {
      const text = `v${marker.waitingVersion} siap dipasang; menunggu terminal di dashboard ditutup.`;
      d.notice(`update:wait:${marker.waitingVersion}`, text);
      if (d.ownerAlert(TITLE, text) !== "refused") d.writeMarker({ ...marker, waitNotified: true });
    }
  } catch (err) {
    d.log(`update notice failed: ${err instanceof Error ? err.message : String(err)}`);
  }
}
