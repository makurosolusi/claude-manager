import { useState } from "react";
import type { ManagerRecord } from "../../host/host.types.ts";
import { Button } from "@/components/ui/button.tsx";
import { fmtTime } from "@/lib/format.ts";
import { words } from "../../lang/lang.ts";
import { cutWords } from "@/lib/host.words.ts";
import { UI_ICON } from "@/lib/icon.map.ts";
import { calmError, errorLine } from "@/lib/managers.status.ts";

type TurnError = NonNullable<ManagerRecord["lastError"]>;

/** How long "Copied" shows after a copy. */
const COPIED_MS = 1500;

const SAY = words(
  {
    copyLabel: "Copy the error details", copy: "Copy", copied: "Copied", switching: "Switching connection…", connection: (name: string) => ` (connection ${name})`, details: "Details",
    kept: "Claude could not take your message. It is kept and goes with your next one.", goOn: "Go on in a new chat",
  },
  {
    copyLabel: "Salin rincian kesalahan", copy: "Salin", copied: "Tersalin", switching: "Beralih koneksi…", connection: (name) => ` (koneksi ${name})`, details: "Rincian",
    kept: "Claude belum bisa menerima pesan Anda. Pesan disimpan dan ikut terkirim bersama pesan berikutnya.", goOn: "Lanjut di chat baru",
  },
);

/** Copies the raw error text and flips its label for a moment. */
function CopyRaw({ text }: { text: string }) {
  const [done, setDone] = useState(false);
  return (
    <Button size="xs" variant="outline" aria-label={SAY().copyLabel} className="max-sm:min-h-11" onClick={() => {
      void navigator.clipboard?.writeText(text).then(() => { setDone(true); setTimeout(() => setDone(false), COPIED_MS); }, (e: unknown) => console.warn("copy failed", e));
    }}>
      <UI_ICON.copy aria-hidden />{done ? SAY().copied : SAY().copy}
    </Button>
  );
}

/**
 * The chat runs again after that failure, so its line leaves the top; the history keeps the restart row and the crash note.
 * The record holds `lastError` until a turn ends well, which a resume alone never does: `exit` cleared says a child is back.
 * A died child's failure (exit, stream) is past once one is; any other once a turn runs. A resend or switch keeps its line.
 */
export function errorPassed(m: Pick<ManagerRecord, "lastError" | "exit" | "status">): boolean {
  const e = m.lastError;
  if (!e || m.exit || e.retrying || e.retry?.outcome === "running") return false;
  return e.class === "exit" || e.class === "stream" || m.status === "working" || m.status === "starting";
}

/**
 * The chat's line for a failed last turn: the cause and what happens next (red when the owner has to act, muted when it
 * is ignorable or the automatic retry runs or went through), and a Details toggle with the raw, redacted error to copy.
 * It names the connection the turn failed on (`error.conn`), unless its words already do, or none when that was not
 * recorded. `conn`, the chat's connection now, is still passed by workspace.active.tsx and not used: it may be another one.
 * A message the app gave up sending (class "context", the owner's move) is said to be kept, with `onNext` as its one button.
 */
export function TurnErrorLine({ error, onNext }: { error: TurnError; conn?: string | null; onNext?: () => void }) {
  if (error.retrying) return <p role="status" className="text-sm text-muted-foreground">{SAY().switching}</p>;
  const cut = cutWords(error.message);
  const calm = calmError(error);
  const raw = error.raw ?? (cut ? error.message : undefined);
  const kept = error.class === "context" && error.next === "owner";
  return (
    <div className="flex flex-col gap-1">
      <p role={calm ? "status" : "alert"} className={calm ? "text-sm text-muted-foreground" : "text-sm text-tone-danger-fg"}>
        {kept ? SAY().kept : cut ? <>{cut} · {fmtTime(error.at)}</> : <>{errorLine(error)}{error.conn && !error.message.includes(error.conn) ? SAY().connection(error.conn) : ""}</>}
      </p>
      {kept && onNext && <Button size="sm" variant="outline" className="self-start max-sm:min-h-11" onClick={onNext}>{SAY().goOn}</Button>}
      {raw && (
        <details className="text-xs">
          <summary className="cursor-pointer text-muted-foreground">{SAY().details}</summary>
          <div className="mt-1 flex flex-col items-start gap-1">
            <pre data-testid="turn-error-raw" className="max-h-64 w-full overflow-auto rounded-md border bg-muted p-2 whitespace-pre-wrap break-words">{raw}</pre>
            <CopyRaw text={raw} />
          </div>
        </details>
      )}
    </div>
  );
}
