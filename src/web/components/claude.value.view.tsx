import { useState } from "react";
import { MASKED } from "../../server/claude.types.ts";
import { TAP } from "@/components/claude.ui.tsx";
import { ConfirmDialog } from "@/components/confirm.dialog.tsx";
import { ToneBadge } from "@/components/tone.badge.tsx";
import { Button } from "@/components/ui/button.tsx";
import { UI_ICON } from "@/lib/icon.map.ts";
import { SETTINGS_SAY } from "@/lib/claude.settings.words.ts";

/** Longest scalar shown inline; anything longer, and every array or object, opens in the dialog. */
export const INLINE_MAX = 60;

/** One-line summary of a value and whether it needs the dialog to be seen whole. */
export function summarizeValue(v: unknown): { text: string; full: boolean; masked: boolean } {
  const t = SETTINGS_SAY();
  if (v === MASKED) return { text: t.hidden, full: true, masked: true };
  if (Array.isArray(v)) return { text: t.items(v.length), full: v.length === 0, masked: false };
  if (v && typeof v === "object") return { text: t.keys(Object.keys(v).length), full: Object.keys(v).length === 0, masked: false };
  if (typeof v === "boolean") return { text: v ? t.on : t.off, full: true, masked: false };
  const s = typeof v === "string" ? v : String(JSON.stringify(v) ?? "");
  return s.length > INLINE_MAX ? { text: `${s.slice(0, INLINE_MAX - 1)}…`, full: false, masked: false } : { text: s, full: true, masked: false };
}

/** Lock chip for a value the server masked. */
export const MaskedChip = () => <ToneBadge tone="neutral" icon={UI_ICON.lock}>{SETTINGS_SAY().hidden}</ToneBadge>;

/** A value as one line ("12 items", "4 keys", a short scalar); "Show" opens the pretty-printed (already masked) JSON with Copy. */
export function ValueView({ value, name }: { value: unknown; name: string }) {
  const [open, setOpen] = useState(false);
  const [copied, setCopied] = useState(false);
  const s = summarizeValue(value);
  if (s.masked) return <MaskedChip />;
  const t = SETTINGS_SAY();
  const json = JSON.stringify(value, null, 2) ?? "";
  return (
    <span className="inline-flex min-w-0 max-w-full items-center gap-1.5">
      <span className={s.full && typeof value === "string" ? "min-w-0 font-mono text-xs break-all" : "min-w-0 text-xs text-muted-foreground"}>{s.text}</span>
      {!s.full && (
        <>
          <Button size="xs" variant="outline" aria-label={t.showName(name)} onClick={() => setOpen(true)} className={TAP}>{t.show}</Button>
          <ConfirmDialog
            open={open} title={name} confirmLabel={copied ? t.copied : t.copy} cancelLabel={t.close}
            body={open && <pre className="max-h-[60vh] overflow-auto rounded-sm bg-muted p-2 font-mono text-xs whitespace-pre-wrap break-all text-foreground">{json}</pre>}
            onCancel={() => { setOpen(false); setCopied(false); }}
            onConfirm={() => void navigator.clipboard?.writeText(json).then(() => setCopied(true), (e: unknown) => console.warn("copy failed", e))}
          />
        </>
      )}
    </span>
  );
}
