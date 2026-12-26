import type { ReactNode } from "react";
import { BOT_COLORS, BOT_DESIGN, BOT_IDS, BOT_LABEL, type BotColor, type BotId } from "./bots.catalog.ts";
import { BotFace } from "./bot.face.tsx";

/** English words of the gallery and swatches; an app passes its own to translate them. */
export const GALLERY_WORDS = {
  useLabel: "Use for an agent…", size: "Size", preview: "Preview", pageTheme: "Page theme",
  themeName: { page: "page", light: "light", dark: "dark" }, theme: (name: string) => `${name} theme`,
  copied: "Copied", clickToCopy: "Click a bot to copy its ref.", colour: "Colour", ownColour: "Each bot's own colour", own: "Own",
};
export type GalleryWords = typeof GALLERY_WORDS;

/** One native radio with a custom face: arrow keys, focus ring and checked state come from the browser. */
export function Choice({ name, checked, label, onSelect, children, className = "" }: {
  name: string; checked: boolean; label: string; onSelect: () => void; children: ReactNode; className?: string;
}) {
  return (
    <label title={label} className={`relative inline-flex cursor-pointer items-center justify-center ${className}`}>
      <input type="radio" name={name} checked={checked} onChange={onSelect} aria-label={label} className="peer sr-only" />
      <span className="inline-flex size-full items-center justify-center rounded-md border peer-checked:border-ring peer-checked:ring-2 peer-checked:ring-ring peer-focus-visible:outline-2 peer-focus-visible:outline-offset-2 peer-focus-visible:outline-ring">
        {children}
      </span>
    </label>
  );
}

/** Colour swatches as a radio group; `own` adds a first "each bot's own colour" choice; `compact` makes them smaller on wide screens. */
export function BotSwatches({ name, value, onChange, own, say = GALLERY_WORDS, compact }: {
  name: string; value: BotColor | "own"; onChange: (c: BotColor | "own") => void; own?: boolean; say?: GalleryWords; compact?: boolean;
}) {
  return (
    <div role="radiogroup" aria-label={say.colour} className={`flex flex-wrap gap-2 ${compact ? "lg:gap-1" : ""}`}>
      {own && <Choice name={name} checked={value === "own"} label={say.ownColour} onSelect={() => onChange("own")} className={`h-11 px-0 ${compact ? "lg:h-9" : ""}`}>
        <span className="px-3 text-sm">{say.own}</span>
      </Choice>}
      {BOT_COLORS.map((c) => (
        <Choice key={c} name={name} checked={value === c} label={c} onSelect={() => onChange(c)} className={compact ? "size-11 lg:size-9" : "size-11"}>
          <span aria-hidden className={`size-7 rounded-full ${compact ? "lg:size-6" : ""}`} style={{ background: `var(--bot-${c})` }} />
        </Choice>
      ))}
    </div>
  );
}

/** Face chooser: a grid of the 32 bots plus colour swatches, both radio groups (arrow keys move, Space picks). */
export function BotPicker({ name, value, onChange, legend = "Face" }: {
  name: string; value: { id: BotId; color: BotColor } | null; onChange: (v: { id: BotId; color: BotColor }) => void; legend?: ReactNode;
}) {
  return (
    <fieldset className="flex min-w-0 flex-col gap-3">
      <legend className="mb-1 text-sm font-medium">{legend}</legend>
      <div role="radiogroup" aria-label="Bot" className="grid grid-cols-[repeat(auto-fill,minmax(2.75rem,1fr))] gap-2">
        {BOT_IDS.map((id) => (
          <Choice key={id} name={`${name}-bot`} checked={value?.id === id} label={BOT_LABEL[id]} onSelect={() => onChange({ id, color: value?.color ?? BOT_DESIGN[id].color })} className="size-11">
            <BotFace id={id} color={value?.color} size={36} decorative />
          </Choice>
        ))}
      </div>
      <BotSwatches name={`${name}-color`} value={value?.color ?? "own"} onChange={(c) => c !== "own" && onChange({ id: value?.id ?? "manager", color: c })} />
    </fieldset>
  );
}
