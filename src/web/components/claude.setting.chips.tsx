import { useState } from "react";
import { TAP } from "@/components/claude.ui.tsx";
import { Button } from "@/components/ui/button.tsx";
import { Input } from "@/components/ui/input.tsx";
import { SETTINGS_SAY } from "@/lib/claude.settings.words.ts";

/** A list of strings as removable chips with an add box (Enter or Add). Duplicates are ignored. */
export function ChipsControl({ name, items, busy, onChange }: { name: string; items: string[]; busy: boolean; onChange: (v: string[]) => void }) {
  const [text, setText] = useState("");
  const add = () => {
    const v = text.trim();
    if (v && !items.includes(v)) onChange([...items, v]);
    setText("");
  };
  return (
    <div className="flex flex-col gap-2">
      {items.length > 0 && (
        <ul aria-label={name} className="flex flex-wrap gap-1.5">
          {items.map((item) => (
            <li key={item} className="inline-flex max-w-full items-center gap-1 rounded-full border bg-muted px-2 py-0.5 text-xs">
              <code className="min-w-0 break-all">{item}</code>
              <button type="button" aria-label={SETTINGS_SAY().removeItem(item)} disabled={busy} onClick={() => onChange(items.filter((i) => i !== item))} className="shrink-0 px-1 text-muted-foreground hover:text-foreground max-sm:min-h-11">x</button>
            </li>
          ))}
        </ul>
      )}
      <div className="flex gap-2">
        <Input aria-label={SETTINGS_SAY().addTo(name)} value={text} disabled={busy} onChange={(e) => setText(e.target.value)} className="h-11 sm:h-9"
          onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); add(); } }} />
        <Button type="button" size="sm" variant="outline" disabled={busy || text.trim() === ""} onClick={add} className={TAP}>{SETTINGS_SAY().add}</Button>
      </div>
    </div>
  );
}

/** A JSON value as text; the dialog shows the parse error and keeps Save off while it is invalid. */
export function JsonControl({ name, text, busy, onChange }: { name: string; text: string; busy: boolean; onChange: (v: string) => void }) {
  return (
    <textarea aria-label={name} value={text} disabled={busy} spellCheck={false} rows={8} onChange={(e) => onChange(e.target.value)}
      className="w-full rounded-md border border-input bg-background p-2 font-mono text-xs outline-hidden focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring" />
  );
}
