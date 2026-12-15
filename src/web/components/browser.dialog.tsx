import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button.tsx";
import { Input } from "@/components/ui/input.tsx";
import type { BrowserDialogOpen } from "@/lib/browser.view.ts";
import type { BrowserFeed } from "@/lib/use.browser.feed.ts";

export interface DialogViewProps {
  dialog: BrowserDialogOpen;
  /** What is typed in the prompt field. */
  text: string;
  /** False without control: the question shows, but only the one holding control can answer. */
  enabled: boolean;
  onText: (text: string) => void;
  onAnswer: (accept: boolean) => void;
}

const TITLE: Record<BrowserDialogOpen["kind"], string> = { alert: "The page says", confirm: "The page asks", prompt: "The page asks", beforeunload: "Leave this page?" };

/** The page's own alert, confirm, prompt or leave-page question. The message is plain text, never HTML. */
export function DialogView({ dialog, text, enabled, onText, onAnswer }: DialogViewProps) {
  return (
    <div role="alertdialog" aria-modal="true" aria-label={TITLE[dialog.kind]} className="absolute inset-0 z-10 flex items-center justify-center bg-black/60 p-4">
      <form
        className="flex w-full max-w-sm flex-col gap-3 rounded-lg border border-white/20 bg-neutral-900 p-4 text-sm text-white"
        onSubmit={(e) => { e.preventDefault(); if (enabled) onAnswer(true); }}
      >
        <h3 className="text-xs font-semibold text-white/70">{TITLE[dialog.kind]}</h3>
        <p className="whitespace-pre-wrap break-words" data-testid="dialog-message">{dialog.message}</p>
        {dialog.kind === "prompt" && (
          <Input aria-label="Your answer" value={text} readOnly={!enabled} autoFocus className="h-8 border-white/20 text-white" onChange={(e) => onText(e.target.value)} />
        )}
        {!enabled && <p className="text-xs text-white/70">Take over to answer.</p>}
        <div className="flex justify-end gap-2">
          {dialog.kind !== "alert" && <Button type="button" size="sm" variant="outline" disabled={!enabled} className="bg-transparent text-white hover:bg-white/10" onClick={() => onAnswer(false)}>Cancel</Button>}
          <Button type="submit" size="sm" disabled={!enabled}>OK</Button>
        </div>
      </form>
    </div>
  );
}

export interface DialogPromptProps {
  feed: BrowserFeed | null;
  id: string;
  enabled: boolean;
}

/** Shows the page's open dialog over the view and answers with `bdialog`; closes on the server's `closed`. Frames stop while one is open, so the view stays as the last picture. */
export function DialogPrompt({ feed, id, enabled }: DialogPromptProps) {
  const [dialog, setDialog] = useState<BrowserDialogOpen | null>(null);
  const [text, setText] = useState("");
  useEffect(() => {
    setDialog(null);
    const off = feed?.on("dialog", (d) => {
      if (d.id !== id) return;
      if ("closed" in d) return setDialog(null);
      setDialog(d);
      setText(d.prompt ?? "");
    });
    return () => off?.();
  }, [feed, id]);
  if (!dialog) return null;
  const answer = (accept: boolean) => void feed?.dialog(id, accept, dialog.kind === "prompt" && accept ? text : undefined);
  return <DialogView dialog={dialog} text={text} enabled={enabled} onText={setText} onAnswer={answer} />;
}
