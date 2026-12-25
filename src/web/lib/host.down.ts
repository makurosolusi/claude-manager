// A load that failed because the host is stopped (the server's `action: "start-host"`): the page says so in plain words, the
// socket path and errno go to the console only.
import { words } from "../../lang/lang.ts";
import { isStartCap } from "./host.words.ts";

export const HOST_DOWN_SAY = words(
  { cannotLoad: "The app's background service is stopped, so this cannot load.", start: "Start it", starting: "Starting…", failed: "It did not start. Try again." },
  { cannotLoad: "Layanan latar aplikasi sedang berhenti, jadi ini belum bisa dimuat.", start: "Jalankan", starting: "Menjalankan…", failed: "Belum berhasil dijalankan. Coba lagi." },
);

/** What a page says for a read of `url` the stopped host refused with `raw`. The restart cap keeps its text: pages act on it. */
export function hostDownLoad(url: string, raw: string): string {
  if (isStartCap(raw)) return raw;
  console.warn(`GET ${url} failed, the host is stopped: ${raw}`);
  return HOST_DOWN_SAY().cannotLoad;
}

/** Whether a failed load's text is the one above, for a caller that only kept the text. */
export const isHostDownText = (why: string | null | undefined): boolean => why === HOST_DOWN_SAY().cannotLoad;
