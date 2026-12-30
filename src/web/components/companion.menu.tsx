import type { LucideIcon } from "lucide-react";
import { X } from "lucide-react";
import { useEffect, useRef, useState, type CSSProperties, type KeyboardEvent as ReactKeyboardEvent } from "react";
import { cn } from "@/lib/cn.ts";
import { dismissConversationNote, type AppConversation } from "@/lib/conversation.app.ts";
import { CONV_SAY, convNote } from "@/lib/conversation.vad.ts";
import { SELECTED } from "@/lib/selected.style.ts";
import { ariaKeys, useKeyLabel, type ActionId } from "@/lib/shortcuts.keys.ts";
import { words } from "../../lang/lang.ts";

const SAY = words(
  { menu: "Companion", setUp: "Set up voice", openVoice: "Open Settings › Voice", dismiss: "Dismiss" },
  { menu: "Pendamping", setUp: "Siapkan suara", openVoice: "Buka Settings › Voice", dismiss: "Tutup" },
);

// The companion's radial menu (T-879): round icon buttons fanned on an arc around the avatar, opening toward the page centre so they
// stay on screen. They pop out of the avatar one after another and fold back into it on close; under prefers-reduced-motion they just
// appear. Arrow keys move along the arc, Home/End jump to its ends; Esc (handled by the companion's root) closes it and refocuses the avatar.

export interface Point { x: number; y: number }
export interface MenuAction { id: string; label: string; icon: LucideIcon; onSelect: () => void; title?: string; disabled?: boolean; pressed?: boolean; /** The action it does: the hint names the key that works now. */ keyId?: ActionId }

/** A button's size: desktop, and on touch screens (the 44 px hit area). */
export const BUTTON_PX = 40;
export const TOUCH_BUTTON_PX = 44;
/** Space between the avatar's edge and the buttons, and between neighbouring buttons. */
const RING_GAP_PX = 10;
const BUTTON_GAP_PX = 8;
/** The widest the arc may open; more buttons push the arc further out instead. */
const MAX_SPAN_DEG = 200;
/** Buttons keep this far from the window's edges. */
const EDGE_PX = 8;
/** Pop-in and fold-back length, and the delay from one button to the next. */
const FAN_MS = 180;
const STAGGER_MS = 30;

const within = (v: number, lo: number, hi: number): number => Math.min(Math.max(v, lo), Math.max(lo, hi));

/** Offsets from the avatar's centre `c` (px) of `n` buttons `button` px wide on an arc around an avatar `size` px wide: centred on the
 * direction of the window's centre, wide enough that neighbours do not touch, and each button clamped on screen. */
export function radialLayout(n: number, c: Point, size: number, button: number, vw: number, vh: number): Point[] {
  if (n <= 0) return [];
  const toward = Math.atan2(vh / 2 - c.y, vw / 2 - c.x);
  const chord = button + BUTTON_GAP_PX;
  let r = size / 2 + button / 2 + RING_GAP_PX;
  let step = 2 * Math.asin(Math.min(1, chord / (2 * r)));
  const max = (MAX_SPAN_DEG * Math.PI) / 180;
  if (n > 1 && (n - 1) * step > max) { step = max / (n - 1); r = chord / (2 * Math.sin(step / 2)); }
  const first = toward - ((n - 1) * step) / 2;
  const edge = button / 2 + EDGE_PX;
  return Array.from({ length: n }, (_, i) => {
    const a = first + i * step;
    const x = within(c.x + r * Math.cos(a), edge, vw - edge), y = within(c.y + r * Math.sin(a), edge, vh - edge);
    return { x: Math.round(x - c.x), y: Math.round(y - c.y) };
  });
}

/** Index the focus moves to for a key on the arc (`at`: the focused button, -1 for none), or null for other keys; wraps at both ends. */
export function radialStep(key: string, at: number, count: number): number | null {
  if (count <= 0) return null;
  if (key === "ArrowRight" || key === "ArrowDown") return (at + 1) % count;
  if (key === "ArrowLeft" || key === "ArrowUp") return at <= 0 ? count - 1 : at - 1;
  if (key === "Home") return 0;
  if (key === "End") return count - 1;
  return null;
}

const FAN_CSS = `
.cmp-fan{transform:translate(-50%,-50%);animation:cmp-fan-in ${FAN_MS}ms ease-out both}
.cmp-fan[data-closing]{animation:cmp-fan-out ${FAN_MS}ms ease-in both}
@keyframes cmp-fan-in{from{transform:translate(calc(-50% - var(--dx)),calc(-50% - var(--dy))) scale(.3);opacity:0}to{transform:translate(-50%,-50%) scale(1);opacity:1}}
@keyframes cmp-fan-out{from{transform:translate(-50%,-50%) scale(1);opacity:1}to{transform:translate(calc(-50% - var(--dx)),calc(-50% - var(--dy))) scale(.3);opacity:0}}
@media (prefers-reduced-motion:reduce){.cmp-fan,.cmp-fan[data-closing]{animation:none!important}}
`;

const reduced = () => typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;

/** Mounted while open and through its fold-back; `closing` while folding back. */
function useFan(open: boolean, n: number): { mounted: boolean; closing: boolean } {
  const [mounted, setMounted] = useState(open);
  useEffect(() => {
    if (open) { setMounted(true); return; }
    const t = setTimeout(() => setMounted(false), reduced() ? 0 : FAN_MS + STAGGER_MS * n);
    return () => clearTimeout(t);
  }, [open, n]);
  return { mounted: open || mounted, closing: !open && mounted };
}

/** One button of the arc; `closing` while it folds back. */
function MenuButton({ a, closing, style }: { a: MenuAction; closing: boolean; style: CSSProperties }) {
  const key = useKeyLabel(a.keyId); // also draws the button again when the key changes, for `aria-keyshortcuts`
  const Icon = a.icon;
  const title = a.title ?? a.label;
  return (
    <button type="button" role="menuitem" aria-label={a.label} title={key ? `${title} (${key})` : title} aria-keyshortcuts={a.keyId ? ariaKeys(a.keyId) : undefined} disabled={a.disabled}
      tabIndex={closing ? -1 : undefined} data-closing={closing || undefined} onClick={a.onSelect} style={style}
      className={cn("cmp-fan absolute inline-flex items-center justify-center rounded-full border bg-popover text-popover-foreground shadow-md outline-hidden",
        "hover:bg-accent focus-visible:ring-[3px] focus-visible:ring-ring/60 disabled:opacity-50", a.pressed && SELECTED)}>
      <Icon aria-hidden className="size-[18px]" />
    </button>
  );
}

/** The arc of icon buttons around the avatar (`anchor`, `size` px). Rendered inside the avatar's box; focuses its first button on open. */
export function RadialMenu({ open, actions, anchor, size, touch, vw, vh }: {
  open: boolean; actions: readonly MenuAction[]; anchor: { current: HTMLElement | null }; size: number; touch: boolean; vw: number; vh: number;
}) {
  const { mounted, closing } = useFan(open, actions.length);
  const box = useRef<HTMLDivElement>(null);
  // The fan sits in the browser's top layer (a manual popover over the avatar's box), so no page layer can cover its buttons.
  useEffect(() => {
    const node = box.current;
    if (!mounted || !node || typeof node.showPopover !== "function") return;
    if (!node.matches(":popover-open")) node.showPopover();
    return () => { if (node.matches(":popover-open")) node.hidePopover(); };
  }, [mounted]);
  useEffect(() => { if (open) box.current?.querySelector<HTMLElement>("button:not(:disabled)")?.focus(); }, [open]);
  if (!mounted) return null;
  const r = anchor.current?.getBoundingClientRect();
  const c = r ? { x: r.left + r.width / 2, y: r.top + r.height / 2 } : { x: vw - size, y: vh - size };
  const place: CSSProperties = { inset: "auto", left: c.x - size / 2, top: c.y - size / 2, width: size, height: size, margin: 0, padding: 0, border: 0, background: "transparent", overflow: "visible" };
  const button = touch ? TOUCH_BUTTON_PX : BUTTON_PX;
  const at = radialLayout(actions.length, c, size, button, vw, vh);
  const onKey = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    const all = [...e.currentTarget.querySelectorAll<HTMLButtonElement>("button:not(:disabled)")];
    const next = radialStep(e.key, all.indexOf(document.activeElement as HTMLButtonElement), all.length);
    if (next === null) return;
    e.preventDefault();
    all[next]!.focus();
  };
  return (
    <div ref={box} popover="manual" role="menu" aria-label={SAY().menu} aria-hidden={closing || undefined} onKeyDown={onKey} style={place} className="fixed">
      <style>{FAN_CSS}</style>
      {actions.map((a, i) => {
        const style = { left: size / 2 + at[i]!.x, top: size / 2 + at[i]!.y, width: button, height: button, "--dx": `${at[i]!.x}px`, "--dy": `${at[i]!.y}px`,
          animationDelay: `${STAGGER_MS * (closing ? actions.length - 1 - i : i)}ms` } as CSSProperties;
        return <MenuButton key={a.id} a={a} closing={closing} style={style} />;
      })}
    </div>
  );
}

/** Notes that say a key is missing: their link sets voice up. */
const MISSING_KEY: ReadonlySet<string> = new Set([CONV_SAY.noKeys, CONV_SAY.noListenKey, CONV_SAY.noSpeakKey]);

/** The conversation's status line ("Conversation ended.") as a small pill beside the avatar, with its ✕. */
export function StatusPill({ note }: { note: AppConversation["note"] }) {
  if (!note) return null;
  const link = MISSING_KEY.has(note.text) ? SAY().setUp : SAY().openVoice;
  return (
    <p role="status" className="flex max-w-64 items-center gap-1 rounded-2xl border bg-popover py-1.5 pr-1.5 pl-3 text-xs text-muted-foreground shadow-sm">
      <span className="min-w-0 flex-1">{convNote(note.text)}{note.href && <> <a href={note.href} className="underline">{link}</a></>}</span>
      <button type="button" aria-label={SAY().dismiss} title={SAY().dismiss} onClick={dismissConversationNote}
        className="inline-flex size-6 shrink-0 items-center justify-center rounded-full outline-hidden hover:bg-accent focus-visible:ring-[3px] focus-visible:ring-ring/50 max-sm:size-11">
        <X aria-hidden className="size-3.5" />
      </button>
    </p>
  );
}
