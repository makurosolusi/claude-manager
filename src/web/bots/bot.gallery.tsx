import { useState, type CSSProperties, type ReactNode } from "react";
import { BOT_DESIGN, BOT_IDS, BOT_LABEL, botRef, type BotColor, type BotId } from "./bots.catalog.ts";
import { BotFace } from "./bot.face.tsx";
import { BotSwatches, Choice, GALLERY_WORDS, type GalleryWords } from "./bot.picker.tsx";

export const GALLERY_SIZES = [40, 96, 160] as const;
type Size = (typeof GALLERY_SIZES)[number];
export type Theme = "page" | "light" | "dark";
/** Fixed page colours of the forced light/dark preview (the apps' own light and dark backgrounds). */
const PREVIEW = { light: { background: "#f7f7f7", color: "#0a0a0a" }, dark: { background: "#0a0a0a", color: "#fafafa" } } as const;

/** Copies `text`; false when the browser refuses (no clipboard API, insecure context, denied). */
async function copy(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch (err) {
    console.warn(`copy bot ref ${text} failed`, err);
    return false;
  }
}

function Group({ label, children }: { label: string; children: ReactNode }) {
  return <div role="radiogroup" aria-label={label} className="flex flex-wrap items-center gap-2"><span className="text-sm text-muted-foreground">{label}</span>{children}</div>;
}

/** Head colour of `id` in the gallery: its own colour, or the one picked for all. */
export const galleryColor = (id: BotId, color: BotColor | "own"): BotColor => (color === "own" ? BOT_DESIGN[id].color : color);

const FACE = "flex w-full flex-col items-center gap-1 rounded-lg border p-3 text-center hover:bg-muted/50 aria-pressed:border-tone-info-border aria-pressed:bg-tone-info-bg aria-pressed:ring-2 aria-pressed:ring-tone-info-border";

/** An app's own button for one face (to open a menu from it): render a button with `className` around `children`. */
export type FaceButton = (face: { id: BotId; ref: string; className: string; children: ReactNode }) => ReactNode;

const plain = (s: string): string => s.toLowerCase().replace(/[\s-]/g, "");

/** The 33 bots as buttons (name under each face, and the id when it says something else), in one colour/size/theme; `onPick` gets the clicked id, `face` replaces the button. */
export function BotGrid({ color, size, theme, picked, onPick, face }: { color: BotColor | "own"; size: number; theme: Theme; picked?: BotId; onPick: (id: BotId) => void; face?: FaceButton }) {
  const forced = theme === "page" ? undefined : theme;
  return (
    <ul
      data-bot-theme={forced}
      // Only the forced preview has a background to pad; otherwise the first face starts at the page edge.
      className={`grid gap-3 rounded-lg ${forced ? "p-2" : "py-2"}`}
      style={{
        gridTemplateColumns: `repeat(auto-fill, minmax(${Math.max(size, 96) + 24}px, 1fr))`,
        // The forced preview also sets --background, which the 96+ px disc tints against.
        ...(forced && { ...PREVIEW[forced], "--background": PREVIEW[forced].background }),
      } as CSSProperties}
    >
      {BOT_IDS.map((id) => {
        const children = <>
          <BotFace id={id} color={galleryColor(id, color)} size={size} decorative />
          <span className="text-sm font-medium">{BOT_LABEL[id]}</span>
          {plain(BOT_LABEL[id]) !== plain(id) && <code className="font-mono text-xs opacity-70">{id}</code>}
        </>;
        return (
          <li key={id}>
            {face ? face({ id, ref: botRef(id, galleryColor(id, color)), className: FACE, children })
              : <button type="button" aria-pressed={picked === id} onClick={() => onPick(id)} className={FACE}>{children}</button>}
          </li>
        );
      })}
    </ul>
  );
}

/**
 * The whole bot collection: every bot with its name and id, a colour switcher (each bot's own colour or one for all),
 * a size toggle and a forced light/dark preview. Clicking a bot copies its `bot:<id>:<colour>` ref; `onUse` adds a
 * "Use for an agent…" action for the picked bot. With `face` the app's own button takes the click instead.
 */
export function BotGallery({ onUse, say = GALLERY_WORDS, useLabel = say.useLabel, face }: { onUse?: (ref: string) => void; say?: GalleryWords; useLabel?: string; face?: FaceButton }) {
  const [color, setColor] = useState<BotColor | "own">("own");
  const [size, setSize] = useState<Size>(96);
  const [theme, setTheme] = useState<Theme>("page");
  const [picked, setPicked] = useState<{ id: BotId; ref: string; copied: boolean } | null>(null);
  const pick = async (id: BotId) => {
    const ref = botRef(id, galleryColor(id, color));
    setPicked({ id, ref, copied: await copy(ref) });
  };
  return (
    <div className="flex min-w-0 flex-col gap-4">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-3">
        <BotSwatches name="gallery-color" value={color} onChange={setColor} own say={say} compact />
        <Group label={say.size}>
          {GALLERY_SIZES.map((s) => <Choice key={s} name="gallery-size" checked={size === s} label={`${s} px`} onSelect={() => setSize(s)} className="h-11 min-w-11 lg:h-9 lg:min-w-9"><span className="px-3 text-sm lg:px-2">{s}</span></Choice>)}
        </Group>
        <Group label={say.preview}>
          {(["page", "light", "dark"] as const).map((t) => <Choice key={t} name="gallery-theme" checked={theme === t} label={t === "page" ? say.pageTheme : say.theme(say.themeName[t])} onSelect={() => setTheme(t)} className="h-11 min-w-11 lg:h-9"><span className="px-3 text-sm capitalize lg:px-2">{say.themeName[t]}</span></Choice>)}
        </Group>
      </div>
      {!face && <p role="status" className="flex min-h-11 flex-wrap items-center gap-3 text-sm">
        {picked ? <>
          <span>{picked.copied ? say.copied : "Ref"} <code className="rounded bg-muted px-1.5 py-0.5 font-mono">{picked.ref}</code></span>
          {onUse && <button type="button" onClick={() => onUse(picked.ref)} className="inline-flex min-h-11 items-center rounded-md border px-3 font-medium hover:bg-muted">{useLabel}</button>}
        </> : <span className="text-muted-foreground">{say.clickToCopy}</span>}
      </p>}
      <BotGrid color={color} size={size} theme={theme} picked={picked?.id} onPick={pick} face={face} />
    </div>
  );
}
