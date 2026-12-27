import { ArrowUpRight, Circle, Crop, EyeOff, Hash, MousePointer2, Pencil, Redo2, Square, Type, Undo2 } from "lucide-react";
import { ActMark } from "@/components/act.mark.tsx";
import { COLORS, type Rect, type Tool } from "@/lib/screenshot.annotate.ts";
import { SELECTED_FILL } from "@/lib/selected.style.ts";

const TOOL_UI: { tool: Tool; label: string; Icon: typeof Square }[] = [
  { tool: "select", label: "Select", Icon: MousePointer2 },
  { tool: "box", label: "Box", Icon: Square }, { tool: "circle", label: "Circle", Icon: Circle }, { tool: "arrow", label: "Arrow", Icon: ArrowUpRight }, { tool: "pen", label: "Pen", Icon: Pencil },
  { tool: "text", label: "Text", Icon: Type }, { tool: "number", label: "Number", Icon: Hash }, { tool: "crop", label: "Crop", Icon: Crop }, { tool: "blur", label: "Blur (hide secrets)", Icon: EyeOff },
];
export const CROP_SHAPES: { label: string; ratio: number | null }[] = [{ label: "Free", ratio: null }, { label: "1:1", ratio: 1 }, { label: "4:3", ratio: 4 / 3 }, { label: "16:9", ratio: 16 / 9 }];

const BTN = "inline-flex size-9 items-center justify-center rounded-md outline-hidden hover:bg-surface-hover focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring disabled:opacity-40 max-sm:size-11";
const TEXT_BTN = "min-h-9 rounded-md px-3 text-sm outline-hidden hover:bg-surface-hover focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring max-sm:min-h-11";
/** The toolbar: an opaque card surface with theme text (a translucent bar over the dark backdrop was hard to read). */
export const TOOLBAR = "flex flex-wrap items-center gap-1 border-b border-border bg-card px-3 py-2 text-card-foreground";
const PRESSED = `${SELECTED_FILL} hover:bg-tone-info-bg`;

type Props = {
  tool: Tool; onTool: (t: Tool) => void;
  color: string; onColor: (c: string) => void;
  canUndo: boolean; canRedo: boolean; onUndo: () => void; onRedo: () => void;
  ratio: number | null; onRatio: (r: number | null) => void; crop: Rect | null; onRemoveCrop: () => void;
  busy: boolean; error: string | null; onCancel: () => void; onSend: () => void; /** The words of the finishing button. */ sendLabel?: string;
};

export function ScreenshotToolbar(p: Props) {
  return (
    <div data-screenshot-toolbar="" className={TOOLBAR}>
      {TOOL_UI.map(({ tool, label, Icon }) => (
        <button key={tool} type="button" aria-label={label} title={label} aria-pressed={p.tool === tool} onClick={() => p.onTool(tool)} className={`${BTN} ${p.tool === tool ? PRESSED : ""}`}><Icon aria-hidden className="size-4" /></button>
      ))}
      <span className="mx-2 h-5 w-px bg-border" aria-hidden />
      {COLORS.map((c) => (
        <button key={c} type="button" aria-label={`Colour ${c}`} aria-pressed={p.color === c} onClick={() => p.onColor(c)} className={`${BTN} ${p.color === c ? PRESSED : ""}`}><span className="size-4 rounded-full border border-border" style={{ background: c }} /></button>
      ))}
      <span className="mx-2 h-5 w-px bg-border" aria-hidden />
      <button type="button" aria-label="Undo" title="Undo" disabled={!p.canUndo} onClick={p.onUndo} className={BTN}><Undo2 aria-hidden className="size-4" /></button>
      <button type="button" aria-label="Redo" title="Redo" disabled={!p.canRedo} onClick={p.onRedo} className={BTN}><Redo2 aria-hidden className="size-4" /></button>
      <span className="ml-auto flex items-center gap-2">
        {p.error && <span role="alert" className="text-xs text-tone-danger-fg">{p.error}</span>}
        <button type="button" onClick={p.onCancel} className={TEXT_BTN}>Cancel</button>
        <button type="button" disabled={p.busy} onClick={p.onSend} className="inline-flex min-h-9 items-center gap-1.5 rounded-md bg-primary px-3 text-sm font-medium text-primary-foreground hover:bg-primary/90 disabled:opacity-50 max-sm:min-h-11">{p.busy && <ActMark act="send" className="text-current" />}{p.busy ? "Preparing…" : p.sendLabel ?? "Send to chat"}</button>
      </span>
      {p.tool === "crop" && (
        <div role="group" aria-label="Crop options" className="flex basis-full flex-wrap items-center gap-1 text-sm">
          <span className="mr-1 text-muted-foreground">Shape</span>
          {CROP_SHAPES.map(({ label, ratio }) => (
            <button key={label} type="button" aria-pressed={p.ratio === ratio} onClick={() => p.onRatio(ratio)} className={`${TEXT_BTN} ${p.ratio === ratio ? PRESSED : ""}`}>{label}</button>
          ))}
          {p.crop ? (
            <>
              <output aria-label="Crop size" className="mx-2 tabular-nums">{Math.round(p.crop.w)} × {Math.round(p.crop.h)} px</output>
              <button type="button" onClick={p.onRemoveCrop} className={TEXT_BTN}>Remove crop</button>
            </>
          ) : <span className="mx-2 text-muted-foreground">Drag on the picture to crop.</span>}
        </div>
      )}
    </div>
  );
}
