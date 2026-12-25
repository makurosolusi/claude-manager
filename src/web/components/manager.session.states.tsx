import { useState } from "react";
import { words } from "../../lang/lang.ts";
import { LoaderCircle, TriangleAlert, WifiOff } from "lucide-react";
import { RUN_HINT } from "@/components/approval.parts.tsx";
import { Button } from "@/components/ui/button.tsx";
import { isHostDownText } from "@/lib/host.down.ts";
import { startHost } from "@/lib/managers.client.ts";

const BACK = "inline-flex items-center max-sm:min-h-11 text-sm text-muted-foreground underline-offset-4 hover:text-foreground hover:underline";

const SAY = words(
  {
    loading: "Loading manager", missing: "Manager not found", maybe: "It may have been forgotten, or the link is wrong.", back: "Back to managers", list: "‹ Managers",
    stopped: "Host stopped by you. It stays down until you start it.", down: (cause: string) => `The manager host is not running: ${cause}`, starting: "Starting…", start: "Start host",
    reload: "Reload", terminal: "Start it from the terminal:", failed: (why: string) => `Couldn't load this manager. ${why}`, retry: "Try again", reconnecting: "Reconnecting…",
  },
  {
    loading: "Memuat manager", missing: "Manager tidak ditemukan", maybe: "Mungkin sudah dihapus dari daftar, atau tautannya salah.", back: "Kembali ke daftar manager", list: "‹ Manager",
    stopped: "Anda menghentikan layanan latar aplikasi, jadi tetap berhenti sampai Anda menjalankannya.", down: (cause) => `Layanan latar aplikasi tidak berjalan: ${cause}`, starting: "Menjalankan…", start: "Jalankan",
    reload: "Muat ulang", terminal: "Jalankan dari terminal:", failed: (why) => `Tidak bisa memuat manager ini. ${why}`, retry: "Coba lagi", reconnecting: "Menyambung lagi…",
  },
);

/** Loading placeholder shaped like the session: header, a few messages, the composer. */
export function SessionSkeleton() {
  return (
    <div role="status" aria-busy aria-label={SAY().loading}className="flex flex-col gap-4 p-4">
      <div className="h-9 w-1/2 animate-pulse rounded-md bg-muted" />
      <div className="ml-auto h-10 w-2/3 animate-pulse rounded-lg bg-muted" />
      <div className="h-24 w-full animate-pulse rounded-lg bg-muted" />
      <div className="h-12 w-full animate-pulse rounded-lg bg-muted" />
    </div>
  );
}

export function NotFound() {
  return (
    <div className="flex flex-col items-center gap-2 p-10 text-center">
      <p className="text-sm font-medium">{SAY().missing}</p>
      <p className="text-sm text-muted-foreground">{SAY().maybe}</p>
      <a href="#/managers" className={BACK}>{SAY().back}</a>
    </div>
  );
}

/** Host not running: the cause and **Start host** (hidden when the dashboard is read-only). */
export function HostDown({ cause, canStart, onStarted, stoppedByOwner = false }: { cause: string; canStart: boolean; onStarted: () => void; stoppedByOwner?: boolean }) {
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const start = async () => {
    setBusy(true);
    setFailure(null);
    try {
      await startHost();
      onStarted();
    } catch (e) {
      setFailure((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="flex flex-col gap-3 p-4">
      <a href="#/managers" className={BACK}>{SAY().list}</a>
      <div role="alert" className="flex flex-col gap-2rounded-lg border border-tone-warning-border bg-tone-warning-bg p-4 text-sm text-tone-warning-fg">
        <p className="flex items-start gap-2"><WifiOff aria-hidden className="mt-0.5 size-4 shrink-0" /><span className="min-w-0 break-words">{stoppedByOwner ? SAY().stopped : isHostDownText(cause) ? cause : SAY().down(cause)}</span></p>
        {canStart && (
          <div className="flex flex-wrap gap-2">
            <Button className="max-sm:min-h-11 sm:w-fit" disabled={busy} onClick={() => void start()}>{busy ? SAY().starting : SAY().start}</Button>
            <Button variant="outline" className="max-sm:min-h-11 sm:w-fit" onClick={() => location.reload()}>{SAY().reload}</Button>
          </div>
        )}
        {!canStart && <p className="text-xs">{SAY().terminal} <code className="font-mono">{RUN_HINT}</code></p>}
        {failure && <p className="text-xs break-words">{failure}</p>}
      </div>
    </div>
  );
}

export function LoadError({ message, onRetry }: { message: string; onRetry: () => void }) {
  return (
    <div className="flex flex-col gap-3 p-4">
      <a href="#/managers" className={BACK}>{SAY().list}</a>
      <div role="alert" className="flex items-center gap-2rounded-md border border-destructive/50 p-3 text-sm">
        <TriangleAlert aria-hidden className="size-4 shrink-0 text-destructive" />
        <span className="min-w-0 flex-1 break-words">{SAY().failed(message)}</span>
        <Button size="xs" variant="outline" onClick={onRetry} className="max-sm:min-h-11">{SAY().retry}</Button>
      </div>
    </div>
  );
}

/** Thin banner while the live socket reconnects (it backs off 1–15 s and re-subscribes by itself). */
export function ReconnectingBanner() {
  return (
    <p role="status" className="flex items-center justify-center gap-1.5 border-b border-tone-warning-border bg-tone-warning-bg px-3 py-0.5 text-xs text-tone-warning-fg">
      <LoaderCircle aria-hidden className="size-3 motion-safe:animate-spin" /> {SAY().reconnecting}
    </p>
  );
}
