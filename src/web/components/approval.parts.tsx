import { useState } from "react";
import { Check, Lock } from "lucide-react";
import { ManagersApiError } from "@/lib/managers.client.ts";
import { fmtDuration } from "@/lib/format.ts";
import { SECOND_TICK_MS, useNow } from "@/lib/now.ts";
import { refreshInbox } from "@/lib/use.managers.ts";

export const RUN_HINT = "claude-manager run";
/** Collapsed text for an item that left the pending list without an answer from this page. */
export const GONE_TEXT = "No longer waiting (answered elsewhere or expired)";
/** Button class shared by the cards: full-width tap targets at phone width. */
export const BTN = "max-sm:min-h-11 max-sm:flex-1";

/** Read-only dashboard: no buttons, the terminal is the way to answer. */
export function ReadOnlyHint() {
  return (
    <p className="flex items-center gap-1.5 text-xs text-muted-foreground">
      <Lock aria-hidden className="size-3.5 shrink-0" />
      Read-only: answer from the terminal with <code className="font-mono">{RUN_HINT}</code>.
    </p>
  );
}

/** The collapsed card once someone answered: "Allowed from Laptop · 4s". */
export function AnsweredLine({ text, at }: { text: string; at?: string }) {
  const now = useNow(SECOND_TICK_MS);
  const t = at ? Date.parse(at) : NaN;
  return (
    <p role="status" className="flex items-center gap-2 rounded-lg border bg-card px-3 py-2 text-sm text-muted-foreground">
      <Check aria-hidden className="size-4 shrink-0 text-tone-success" />
      <span className="min-w-0 break-words">{text}{Number.isNaN(t) ? "" : ` · ${fmtDuration(now - t)}`}</span>
    </p>
  );
}

/**
 * One answer click: runs `call`, then `onOk`. A 409 the card recognises (already answered, policy changed) collapses it through
 * `onConflict`; any other failure comes back as the text to show on the card. Always refreshes the inbox when nothing is left to show.
 */
export async function answerFlow<T>(call: () => Promise<T>, onOk: (v: T) => void, onConflict: (err: ManagersApiError) => boolean, refresh: () => void = refreshInbox): Promise<string | null> {
  try {
    onOk(await call());
    refresh();
    return null;
  } catch (e) {
    if (e instanceof ManagersApiError && e.status === 409 && onConflict(e)) {
      refresh();
      return null;
    }
    return e instanceof ManagersApiError ? e.serverMessage : (e as Error).message;
  }
}

/** Runs one answer call: tracks busy and the error text (see `answerFlow`). */
export function useAnswer(onConflict: (err: ManagersApiError) => boolean) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const send = async <T,>(call: () => Promise<T>, onOk: (v: T) => void) => {
    setBusy(true);
    setError(null);
    setError(await answerFlow(call, onOk, onConflict));
    setBusy(false);
  };
  return { busy, error, send };
}
