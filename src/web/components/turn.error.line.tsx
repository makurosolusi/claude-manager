import { useState } from "react";
import type { ManagerRecord } from "../../host/host.types.ts";
import { Button } from "@/components/ui/button.tsx";
import { fmtTime } from "@/lib/format.ts";
import { cutWords } from "@/lib/host.words.ts";
import { UI_ICON } from "@/lib/icon.map.ts";
import { calmError, errorLine } from "@/lib/managers.status.ts";

type TurnError = NonNullable<ManagerRecord["lastError"]>;

/** How long "Copied" shows after a copy. */
const COPIED_MS = 1500;

/** Copies the raw error text and flips its label for a moment. */
function CopyRaw({ text }: { text: string }) {
  const [done, setDone] = useState(false);
  return (
    <Button size="xs" variant="outline" aria-label="Copy the error details" className="max-sm:min-h-11" onClick={() => {
      void navigator.clipboard?.writeText(text).then(() => { setDone(true); setTimeout(() => setDone(false), COPIED_MS); }, (e: unknown) => console.warn("copy failed", e));
    }}>
      <UI_ICON.copy aria-hidden />{done ? "Copied" : "Copy"}
    </Button>
  );
}

/**
 * The chat's line for a failed last turn: the cause and what happens next (red when the owner has to act, muted when it
 * is ignorable or the automatic retry runs or went through), and a Details toggle with the raw, redacted error to copy.
 * It names the connection the turn failed on (`error.conn`), unless its words already do, or none when that was not
 * recorded. `conn`, the chat's connection now, is still passed by workspace.active.tsx and not used: it may be another one.
 */
export function TurnErrorLine({ error }: { error: TurnError; conn?: string | null }) {
  if (error.retrying) return <p role="status" className="text-sm text-muted-foreground">Switching connection…</p>;
  const cut = cutWords(error.message);
  const calm = calmError(error);
  const raw = error.raw ?? (cut ? error.message : undefined);
  return (
    <div className="flex flex-col gap-1">
      <p role={calm ? "status" : "alert"} className={calm ? "text-sm text-muted-foreground" : "text-sm text-tone-danger-fg"}>
        {cut ? <>{cut} · {fmtTime(error.at)}</> : <>{errorLine(error)}{error.conn && !error.message.includes(error.conn) ? ` (connection ${error.conn})` : ""}</>}
      </p>
      {raw && (
        <details className="text-xs">
          <summary className="cursor-pointer text-muted-foreground">Details</summary>
          <div className="mt-1 flex flex-col items-start gap-1">
            <pre data-testid="turn-error-raw" className="max-h-64 w-full overflow-auto rounded-md border bg-muted p-2 whitespace-pre-wrap break-words">{raw}</pre>
            <CopyRaw text={raw} />
          </div>
        </details>
      )}
    </div>
  );
}
