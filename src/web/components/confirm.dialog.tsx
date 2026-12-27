import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { Button } from "@/components/ui/button.tsx";
import { focusInitial } from "@/lib/dialog.focus.ts";
import { words } from "../../lang/lang.ts";

const SAY = words(
  { cancel: "Cancel", type: "Type", toConfirm: "to confirm", typeLabel: (typed: string) => `Type ${typed} to confirm`, working: "Working…" },
  { cancel: "Tidak jadi", type: "Ketik", toConfirm: "untuk konfirmasi", typeLabel: (typed) => `Ketik ${typed} untuk konfirmasi`, working: "Memproses…" },
);

const FOCUS = "focus-ring";
const DANGER = "border border-tone-danger-border bg-tone-danger-bg text-tone-danger-fg hover:bg-tone-danger-bg/70";

interface Props {
  open: boolean;
  title: string;
  body: ReactNode;
  confirmLabel: string;
  /** Label of the dismiss button; default "Cancel". */
  cancelLabel?: string;
  destructive?: boolean;
  busy?: boolean;
  /** Keeps Confirm off until the caller's own condition holds (e.g. a consent tick). */
  confirmDisabled?: boolean;
  /** When set, the owner must type this text before Confirm turns on (removing something hard to get back). */
  typed?: string;
  /** A second way forward, shown between Cancel and Confirm. */
  secondary?: { label: string; onClick: () => void };
  onConfirm: () => void;
  onCancel: () => void;
}

/**
 * Modal confirm built on native `<dialog>`; `open` is the single source of truth.
 * Esc cancels; a backdrop click deliberately does nothing so a stray click never dismisses a destructive prompt.
 */
export function ConfirmDialog({ open, title, body, confirmLabel, cancelLabel, destructive, busy, confirmDisabled, typed, secondary, onConfirm, onCancel }: Props) {
  const t = SAY();
  const ref = useRef<HTMLDialogElement>(null);
  const cancelRef = useRef<HTMLButtonElement>(null);
  const confirmRef = useRef<HTMLButtonElement>(null);
  const id = useId();
  const [text, setText] = useState("");
  useEffect(() => { if (!open) setText(""); }, [open]);
  const locked = typed !== undefined && text.trim() !== typed;

  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    if (open && !d.open) {
      d.showModal();
      // A destructive prompt starts on Cancel so a stray Enter never confirms it.
      focusInitial(d, destructive ? cancelRef.current : confirmRef.current);
    } else if (!open && d.open) d.close();
  }, [open, destructive]);

  return (
    <dialog
      ref={ref}
      aria-labelledby={`${id}-t`}
      aria-describedby={`${id}-b`}
      onCancel={(e) => {
        // Keep the dialog open until the parent flips `open`, so React state and the DOM never disagree.
        e.preventDefault();
        if (!busy) onCancel();
      }}
      className={`m-auto w-[min(28rem,calc(100vw-2rem))] rounded-lg border border-border bg-card p-5 text-card-foreground shadow-lg backdrop:bg-black/50 ${FOCUS}`}
    >
      {/* Capped to the viewport minus the dialog's margin, padding and border, so only the body scrolls and the buttons stay in view.
          The cap sits on this wrapper, not on a flex <dialog>: `flex` on the element would also show it while closed. */}
      <div className="flex max-h-[calc(100dvh-4.5rem-2px)] flex-col">
      <h2 id={`${id}-t`} className="shrink-0 text-base font-semibold">{title}</h2>
      <div id={`${id}-b`} className="-mx-1 mt-2 min-h-0 overflow-y-auto px-1 text-sm text-muted-foreground">{body}</div>
      {typed !== undefined && (
        <label className="mt-3 flex shrink-0 flex-col gap-1 text-sm">
          <span>{t.type} <code className="rounded-sm bg-muted px-1 font-mono text-foreground">{typed}</code> {t.toConfirm}</span>
          <input value={text} onChange={(e) => setText(e.target.value)} autoComplete="off" spellCheck={false} aria-label={t.typeLabel(typed)}
            className="h-11 rounded-md border border-input bg-transparent px-3 font-mono text-sm outline-hidden focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50 sm:h-9 dark:bg-input/30" />
        </label>
      )}
      <div className="mt-5 flex shrink-0 flex-wrap justify-end gap-2">
        <Button ref={cancelRef} type="button" variant="outline" disabled={busy} onClick={onCancel} className={`${FOCUS} max-sm:min-h-11`}>
          {cancelLabel ?? t.cancel}
        </Button>
        {secondary && <Button type="button" variant="outline" disabled={busy} onClick={secondary.onClick} className={`${FOCUS} max-sm:min-h-11`}>{secondary.label}</Button>}
        <Button
          ref={confirmRef}
          type="button"
          variant={destructive ? "outline" : "default"}
          busy={busy && "run"}
          disabled={busy || locked || confirmDisabled}
          onClick={onConfirm}
          className={`${destructive ? DANGER : ""} ${FOCUS} max-sm:min-h-11`}
        >
          {busy ? t.working : confirmLabel}
        </Button>
      </div>
      </div>
    </dialog>
  );
}
