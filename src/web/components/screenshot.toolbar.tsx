import { ArrowUpRight, Circle, Copy, Crop, Download, EyeOff, Hash, MousePointer2, Pencil, Redo2, Square, Type, Undo2, X } from "lucide-react";
import { ActMark } from "@/components/act.mark.tsx";
import { words } from "../../lang/lang.ts";
import { COLORS, type MarkSize, type Rect, type Tool } from "@/lib/screenshot.annotate.ts";
import { SELECTED_FILL } from "@/lib/selected.style.ts";

const SAY = words(
  {
    tools: { select: "Select", box: "Box", circle: "Circle", arrow: "Arrow", pen: "Pen", text: "Text", number: "Number", crop: "Crop", blur: "Blur (hide secrets)" } as Record<Tool, string>,
    colour: (c: string) => `Colour ${c}`, undo: "Undo", redo: "Redo", cancel: "Cancel", close: "Close", download: "Download", copy: "Copy", copied: "Copied", send: "Attach to chat", preparing: "Preparing…",
    sizes: { s: "Size: Small", m: "Size: Medium", l: "Size: Large" } as Record<MarkSize, string>,
    cropOptions: "Crop options", shape: "Shape", free: "Free", cropSize: "Crop size", removeCrop: "Remove crop", dragToCrop: "Drag on the picture to crop.",
  },
  {
    tools: { select: "Pilih", box: "Kotak", circle: "Lingkaran", arrow: "Panah", pen: "Pena", text: "Teks", number: "Nomor", crop: "Potong", blur: "Blur (tutupi rahasia)" },
    colour: (c) => `Warna ${c}`, undo: "Batalkan", redo: "Ulangi", cancel: "Batal", close: "Tutup", download: "Download", copy: "Salin", copied: "Tersalin", send: "Lampirkan ke chat", preparing: "Menyiapkan…",
    sizes: { s: "Ukuran: Kecil", m: "Ukuran: Sedang", l: "Ukuran: Besar" },
    cropOptions: "Opsi potong", shape: "Bentuk", free: "Bebas", cropSize: "Ukuran potongan", removeCrop: "Hapus potongan", dragToCrop: "Tarik di atas gambar untuk memotong.",
  },
);

const TOOL_UI: { tool: Tool; Icon: typeof Square }[] = [
  { tool: "select", Icon: MousePointer2 },
  { tool: "box", Icon: Square }, { tool: "circle", Icon: Circle }, { tool: "arrow", Icon: ArrowUpRight }, { tool: "pen", Icon: Pencil },
  { tool: "text", Icon: Type }, { tool: "number", Icon: Hash }, { tool: "crop", Icon: Crop }, { tool: "blur", Icon: EyeOff },
];
/** A null ratio is the free shape, named in the owner's language. */
const CROP_SHAPES: { label: string | null; ratio: number | null }[] = [{ label: null, ratio: null }, { label: "1:1", ratio: 1 }, { label: "4:3", ratio: 4 / 3 }, { label: "16:9", ratio: 16 / 9 }];

/** The bar that shows each size's thickness. */
const SIZE_UI: { size: MarkSize; bar: string }[] = [{ size: "s", bar: "h-0.5" }, { size: "m", bar: "h-1" }, { size: "l", bar: "h-[7px]" }];

const ICON_BTN = "inline-flex size-9 items-center justify-center rounded-md outline-hidden hover:bg-surface-hover focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring disabled:opacity-40";
const BTN = `${ICON_BTN} max-sm:size-11`;
/** A tool, colour, undo or redo: on a phone it is as wide as its grid column. */
const CELL = `${ICON_BTN} max-sm:h-11 max-sm:w-full`;
/** Two rows of nine on a phone. `contents` leaves the flex row as it is from 640 px up; the margin takes the bar's side padding down to 8 px. */
const PHONE_GRID = "contents max-sm:-mx-1 max-sm:grid max-sm:w-[calc(100%+0.5rem)] max-sm:grid-cols-9";
const TEXT_BTN = "min-h-9 rounded-md px-3 text-sm outline-hidden hover:bg-surface-hover focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring max-sm:min-h-11";
const PRIMARY = "inline-flex min-h-9 items-center gap-1.5 rounded-md bg-primary px-3 text-sm font-medium text-primary-foreground hover:bg-primary/90 disabled:opacity-50 max-sm:min-h-11";
/** The toolbar: an opaque card surface with theme text (a translucent bar over the dark backdrop was hard to read). */
export const TOOLBAR = "flex flex-wrap items-center gap-1 border-b border-border bg-card px-3 py-2 text-card-foreground";
const PRESSED = `${SELECTED_FILL} hover:bg-tone-info-bg`;

type Props = {
  tool: Tool; onTool: (t: Tool) => void;
  color: string; onColor: (c: string) => void;
  size: MarkSize; onSize: (s: MarkSize) => void;
  canUndo: boolean; canRedo: boolean; onUndo: () => void; onRedo: () => void;
  ratio: number | null; onRatio: (r: number | null) => void; crop: Rect | null; onRemoveCrop: () => void;
  busy: boolean; error: string | null; onCancel: () => void; /** Leaving keeps the drawing, so the button says Close, not Cancel. */ keeps?: boolean;
  copied: boolean; onCopy: () => void; onDownload: () => void;
  /** Without it there is no finishing button, and Copy is the main one. */
  onSend?: () => void; /** The words of the finishing button. */ sendLabel?: string;
};

export function ScreenshotToolbar(p: Props) {
  const t = SAY();
  const at = SIZE_UI.findIndex((s) => s.size === p.size);
  const sizeBar = (bar: string) => <span aria-hidden className={`w-4 rounded bg-current ${bar}`} />;
  return (
    <div data-screenshot-toolbar="" className={TOOLBAR}>
      <div className={PHONE_GRID}>
        {TOOL_UI.map(({ tool, Icon }) => (
          <button key={tool} type="button" aria-label={t.tools[tool]} title={t.tools[tool]} aria-pressed={p.tool === tool} onClick={() => p.onTool(tool)} className={`${CELL} ${p.tool === tool ? PRESSED : ""}`}><Icon aria-hidden className="size-4" /></button>
        ))}
        <span className="mx-2 h-5 w-px bg-border max-sm:hidden" aria-hidden />
        {COLORS.map((c) => (
          <button key={c} type="button" aria-label={t.colour(c)} aria-pressed={p.color === c} onClick={() => p.onColor(c)} className={`${CELL} ${p.color === c ? PRESSED : ""}`}><span className="size-4 rounded-full border border-muted-foreground" style={{ background: c }} /></button>
        ))}
        <span className="mx-2 h-5 w-px bg-border max-sm:hidden" aria-hidden />
        {SIZE_UI.map(({ size, bar }) => (
          <button key={size} type="button" aria-label={t.sizes[size]} title={t.sizes[size]} aria-pressed={p.size === size} onClick={() => p.onSize(size)} className={`${BTN} max-sm:hidden ${p.size === size ? PRESSED : ""}`}>{sizeBar(bar)}</button>
        ))}
        {/* A phone has room for one: it shows the size in use and steps to the next. */}
        <button type="button" aria-label={t.sizes[p.size]} title={t.sizes[p.size]} onClick={() => p.onSize(SIZE_UI[(at + 1) % SIZE_UI.length]!.size)} className={`${CELL} sm:hidden`}>{sizeBar(SIZE_UI[at]!.bar)}</button>
        <span className="mx-2 h-5 w-px bg-border max-sm:hidden" aria-hidden />
        <button type="button" aria-label={t.undo} title={t.undo} disabled={!p.canUndo} onClick={p.onUndo} className={CELL}><Undo2 aria-hidden className="size-4" /></button>
        <button type="button" aria-label={t.redo} title={t.redo} disabled={!p.canRedo} onClick={p.onRedo} className={CELL}><Redo2 aria-hidden className="size-4" /></button>
      </div>
      <span className="ml-auto flex flex-wrap items-center justify-end gap-2">
        {p.error && <span role="alert" className="text-xs text-tone-danger-fg">{p.error}</span>}
        <button type="button" onClick={p.onCancel} className={TEXT_BTN}>{p.keeps ? t.close : t.cancel}</button>
        <button type="button" aria-label={t.download} title={t.download} onClick={p.onDownload} className={BTN}><Download aria-hidden className="size-4" /></button>
        <button type="button" onClick={p.onCopy} className={p.onSend ? `${TEXT_BTN} inline-flex items-center gap-1.5` : PRIMARY}><Copy aria-hidden className="size-4" /><span aria-live="polite">{p.copied ? t.copied : t.copy}</span></button>
        {p.onSend && <button type="button" disabled={p.busy} onClick={p.onSend} className={PRIMARY}>{p.busy && <ActMark act="send" className="text-current" />}{p.busy ? t.preparing : p.sendLabel ?? t.send}</button>}
      </span>
      {p.tool === "crop" && (
        <div role="group" aria-label={t.cropOptions} className="flex basis-full flex-wrap items-center gap-1 text-sm">
          <span className="mr-1 text-muted-foreground max-sm:hidden">{t.shape}</span>
          {CROP_SHAPES.map(({ label, ratio }) => (
            <button key={ratio ?? "free"} type="button" aria-pressed={p.ratio === ratio} onClick={() => p.onRatio(ratio)} className={`${TEXT_BTN} max-sm:min-w-10 max-sm:px-1.5 ${p.ratio === ratio ? PRESSED : ""}`}>{label ?? t.free}</button>
          ))}
          {p.crop ? (
            <>
              <output aria-label={t.cropSize} className="mx-2 tabular-nums max-sm:mx-1">{Math.round(p.crop.w)} × {Math.round(p.crop.h)} px</output>
              <button type="button" aria-label={t.removeCrop} title={t.removeCrop} onClick={p.onRemoveCrop} className={`${TEXT_BTN} max-sm:inline-flex max-sm:size-11 max-sm:items-center max-sm:justify-center max-sm:px-0`}><X aria-hidden className="size-4 sm:hidden" /><span className="max-sm:hidden">{t.removeCrop}</span></button>
            </>
          ) : <span className="mx-2 text-muted-foreground max-sm:mx-1">{t.dragToCrop}</span>}
        </div>
      )}
    </div>
  );
}
