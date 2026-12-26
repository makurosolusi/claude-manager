import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button.tsx";
import { Input } from "@/components/ui/input.tsx";
import type { BrowserDialogOpen, BrowserState } from "@/lib/browser.view.ts";
import type { BrowserFeed } from "@/lib/use.browser.feed.ts";
import { words } from "../../lang/lang.ts";

export interface DialogViewProps {
  dialog: BrowserDialogOpen;
  /** What is typed in the prompt field. */
  text: string;
  /** False without control: the question shows, but only the one holding control can answer. */
  enabled: boolean;
  onText: (text: string) => void;
  onAnswer: (accept: boolean) => void;
  /** Why the last answer did not work; the dialog stays open so the owner can retry or Cancel. */
  error?: string | null;
}

/** True when a `bstate` shows the dialog's page is gone: the stream ended, or another tab is active than when it opened. */
export function dialogStale(openedOn: string | null, s: Pick<BrowserState, "stream" | "tabs">): boolean {
  if (s.stream === "ended") return true;
  const now = s.tabs?.find((t) => t.active)?.id ?? null;
  return openedOn !== null && now !== openedOn;
}

const SAY = words(
  {
    title: { alert: "The page says", confirm: "The page asks", prompt: "The page asks", beforeunload: "Leave this page?" },
    answer: "Your answer", takeOver: "Take over to answer.", cancel: "Cancel", ok: "OK",
    refused: "The page did not take that answer.", offline: "Not connected. Try again in a moment.",
  },
  {
    title: { alert: "Pesan dari halaman", confirm: "Halaman bertanya", prompt: "Halaman bertanya", beforeunload: "Tinggalkan halaman ini?" },
    answer: "Jawaban Anda", takeOver: "Ambil alih untuk menjawab.", cancel: "Tidak jadi", ok: "OK",
    refused: "Halaman tidak menerima jawaban itu.", offline: "Belum tersambung. Coba lagi sebentar lagi.",
  },
);

/** The page's own alert, confirm, prompt or leave-page question. The message is plain text, never HTML. */
export function DialogView({ dialog, text, enabled, onText, onAnswer, error }: DialogViewProps) {
  const t = SAY();
  return (
    <div role="alertdialog" aria-modal="true" aria-label={t.title[dialog.kind]} className="absolute inset-0 z-10 flex items-center justify-center bg-black/60 p-4">
      <form
        className="flex w-full max-w-sm flex-col gap-3 rounded-lg border border-white/20 bg-neutral-900 p-4 text-sm text-white shadow-lg"
        onSubmit={(e) => { e.preventDefault(); if (enabled) onAnswer(true); }}
      >
        <h3 className="text-xs font-semibold text-white/70">{t.title[dialog.kind]}</h3>
        <p className="whitespace-pre-wrap break-words" data-testid="dialog-message">{dialog.message}</p>
        {dialog.kind === "prompt" && (
          <Input aria-label={t.answer}value={text} readOnly={!enabled} autoFocus className="h-8 border-white/20 text-white" onChange={(e) => onText(e.target.value)} />
        )}
        {error && <p role="alert" className="text-xs text-tone-danger-fg">{error}</p>}
        {!enabled && <p className="text-xs text-white/70">{t.takeOver}</p>}
        <div className="flex justify-end gap-2">
          {dialog.kind !== "alert" && <Button type="button" size="sm" variant="outline" disabled={!enabled} className="bg-transparent text-white hover:bg-white/10" onClick={() => onAnswer(false)}>{t.cancel}</Button>}
          <Button type="submit" size="sm" disabled={!enabled}>{t.ok}</Button>
        </div>
      </form>
    </div>
  );
}

export interface DialogPromptProps {
  feed: BrowserFeed | null;
  id: string;
  enabled: boolean;
  /** Called when an open dialog goes away, so the caller can give the page its keyboard back. */
  onClosed?: () => void;
}

/** Shows the page's open dialog over the view and answers with `bdialog`; closes on the server's `closed`. Frames stop while one is open, so the view stays as the last picture. */
export function DialogPrompt({ feed, id, enabled, onClosed }: DialogPromptProps) {
  const [dialog, setDialog] = useState<BrowserDialogOpen | null>(null);
  const [text, setText] = useState("");
  const [error, setError] = useState<string | null>(null);
  const openedOn = useRef<string | null>(null);
  const shown = useRef(false);
  shown.current = dialog !== null;
  const onClosedRef = useRef(onClosed);
  onClosedRef.current = onClosed;
  useEffect(() => {
    const clear = () => {
      if (shown.current) onClosedRef.current?.();
      shown.current = false;
      setDialog(null);
      setError(null);
    };
    clear();
    const offDialog = feed?.on("dialog", (d) => {
      if (d.id !== id) return;
      if ("closed" in d) return clear();
      openedOn.current = feed.state(id)?.tabs?.find((t) => t.active)?.id ?? null;
      shown.current = true;
      setDialog(d);
      setText(d.prompt ?? "");
      setError(null);
    });
    const offState = feed?.on("state", (s) => { if (s.id === id && shown.current && dialogStale(openedOn.current, s)) clear(); });
    const offRes = feed?.on("opres", (r) => { if (r.id === id && r.op === "dialog" && !r.ok && shown.current) setError(r.error || SAY().refused); });
    return () => { offDialog?.(); offState?.(); offRes?.(); };
  }, [feed, id]);
  if (!dialog) return null;
  const answer = (accept: boolean) => {
    setError(null);
    if (feed?.dialog(id, accept, dialog.kind === "prompt" && accept ? text : undefined) === false) setError(SAY().offline);
  };
  return <DialogView dialog={dialog} text={text} enabled={enabled} onText={setText} onAnswer={answer} error={error} />;
}
