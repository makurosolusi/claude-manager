import { useEffect, useId, useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode, type Ref } from "react";
import { Check, ChevronsUpDown, Search } from "lucide-react";
import { cn } from "@/lib/cn.ts";
import { Z } from "@/lib/layers.ts";
import { words } from "../../lang/lang.ts";

export interface PickerOption { value: string; label: string; hint?: ReactNode; icon?: ReactNode; meta?: ReactNode; group?: string; search: string }

/** Space between the trigger and the panel, in px. */
const PANEL_GAP_PX = 4;
/** Space kept between the panel and the window's edge, in px. */
const EDGE_PX = 8;
type Side = "up" | "down";
/**
 * Where a panel of `need` px opens for a trigger at `box` in the visible window `view` (without a phone's keyboard): under it, or
 * above when it doesn't fit under it and there is more room above. Never taller than the room: its list then scrolls. `side` keeps
 * the side it opened on.
 */
export function placePanel(box: { top: number; bottom: number }, view: { top: number; bottom: number }, need: number, side?: Side): { side: Side; top: number; maxHeight: number } {
  const under = box.bottom + PANEL_GAP_PX;
  const below = view.bottom - EDGE_PX - under;
  const end = Math.min(box.top - PANEL_GAP_PX, view.bottom - EDGE_PX); // the trigger itself may be behind the keyboard
  const above = end - view.top - EDGE_PX;
  const to = side ?? (need > below && above > below ? "up" : "down");
  return to === "down" ? { side: to, top: under, maxHeight: below } : { side: to, top: end - Math.min(need, above), maxHeight: above };
}
/** A chip is narrower than a name in the list: the panel under a caller's own trigger is at least this wide (18rem). */
const OWN_MIN_PX = 288;
/** Where a panel at least `min` wide sits for a trigger at `box`: from its left edge, moved and narrowed to stay in the window. */
export function spanPanel(box: { left: number; width: number }, windowWidth: number, min: number): { left: number; width: number } {
  const width = Math.min(Math.max(box.width, min), windowWidth - 2 * EDGE_PX);
  return { left: Math.max(EDGE_PX, Math.min(box.left, windowWidth - EDGE_PX - width)), width };
}
const FOCUS = "outline-hidden focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50";
const SAY = words(
  { find: (what: string) => `Find ${what}`, findMore: (what: string) => `Find ${what}…`, loading: "Loading…", noMatch: "No match." },
  { find: (what) => `Cari ${what}`, findMore: (what) => `Cari ${what}…`, loading: "Memuat…", noMatch: "Tidak ada yang cocok." },
);

/** Options matching `q` (every word somewhere in `search`), in their given order. */
export const filterOptions = (options: readonly PickerOption[], q: string): PickerOption[] => {
  const words = q.toLowerCase().split(/\s+/).filter(Boolean);
  return options.filter((o) => words.every((w) => o.search.toLowerCase().includes(w)));
};

interface Props {
  id: string; label: string; placeholder: string; options: PickerOption[]; value: string; onChange: (v: string) => void;
  invalid?: boolean; describedBy?: string; empty: string; loading?: boolean;
  /** The caller's own button instead of the field-like one; it must take all of these. */
  trigger?: (p: TriggerProps) => ReactNode;
}

export interface TriggerProps {
  ref: Ref<HTMLButtonElement>; id: string; type: "button"; "aria-haspopup": "listbox"; "aria-expanded": boolean;
  "aria-invalid"?: true; "aria-describedby"?: string; onClick: () => void;
}

/** Searchable single-choice picker: a trigger showing the choice, and a panel with a filter combobox over a listbox (arrows, Enter, Esc). */
export function Picker({ id, label, placeholder, options, value, onChange, invalid, describedBy, empty, loading, trigger: own }: Props) {
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState("");
  const [active, setActive] = useState(0);
  const wrap = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const list = useId();
  const shown = filterOptions(options, q);
  const at = Math.min(active, shown.length - 1);
  const chosen = options.find((o) => o.value === value);
  const optId = (i: number) => `${list}-${i}`;

  useEffect(() => { if (open) document.getElementById(optId(at))?.scrollIntoView?.({ block: "nearest" }); }, [at, open]);
  // The panel sits in the top layer (popover="manual"), so a sheet or card cannot clip it: placed at the trigger, its width.
  const side = useRef<Side | undefined>(undefined);
  const place = () => {
    const el = panel.current;
    const box = wrap.current?.getBoundingClientRect();
    if (!el || !box) return;
    el.style.maxHeight = "";
    const span = own ? spanPanel(box, document.documentElement.clientWidth, OWN_MIN_PX) : { left: box.left, width: box.width };
    if (own) el.style.width = `${span.width}px`; // before its height is read
    const v = window.visualViewport;
    const at = placePanel(box, v ? { top: v.offsetTop, bottom: v.offsetTop + v.height } : { top: 0, bottom: innerHeight }, el.offsetHeight, side.current);
    side.current = at.side;
    Object.assign(el.style, { left: `${span.left}px`, top: `${at.top}px`, width: `${span.width}px`, maxHeight: `${at.maxHeight}px` });
  };
  useLayoutEffect(() => {
    const el = panel.current;
    if (!open || !el || typeof el.showPopover !== "function") return;
    el.showPopover();
    side.current = undefined;
    place();
    el.querySelector("input")?.focus({ preventScroll: true }); // autoFocus came while the panel was still hidden
    const resized = () => { side.current = undefined; place(); }; // a phone's keyboard came up or went away
    window.visualViewport?.addEventListener("resize", resized);
    return () => window.visualViewport?.removeEventListener("resize", resized);
  }, [open]);
  useLayoutEffect(() => { if (open && side.current) place(); }, [shown.length]); // a shorter list stays at its trigger
  const close = (refocus = true) => { setOpen(false); setQ(""); if (refocus) trigger.current?.focus(); };
  const pick = (o: PickerOption | undefined) => { if (!o) return; onChange(o.value); close(); };
  const onKey = (e: KeyboardEvent) => {
    if (e.key === "ArrowDown" || e.key === "ArrowUp") { e.preventDefault(); setActive((a) => Math.max(0, Math.min(shown.length - 1, Math.min(a, shown.length - 1) + (e.key === "ArrowDown" ? 1 : -1)))); }
    else if (e.key === "Enter") { e.preventDefault(); pick(shown[at]); }
    else if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); close(); } // the sheet's own Esc must not fire
  };

  let lastGroup: string | undefined;
  const button: TriggerProps = {
    ref: trigger, id, type: "button", "aria-haspopup": "listbox", "aria-expanded": open, "aria-invalid": invalid || undefined, "aria-describedby": describedBy,
    onClick: () => (open ? close() : (setActive(Math.max(0, options.findIndex((o) => o.value === value))), setOpen(true))),
  };
  return (
    <div ref={wrap} className={own ? "relative flex min-w-0 max-w-full" : "relative"} onBlur={(e) => { if (open && !wrap.current?.contains(e.relatedTarget as Node | null)) close(false); }}>
      {own ? own(button) : (
        <button {...button} className={cn("flex min-h-11 w-full items-center gap-2.5 rounded-md border border-input bg-transparent px-3 py-1.5 text-left text-sm dark:bg-input/30", FOCUS, invalid && "border-tone-danger-border")}>
          {chosen ? <>{chosen.icon}<span className="flex min-w-0 flex-1 flex-col"><span className="truncate font-medium">{chosen.label}</span>{chosen.hint && <span className="truncate text-xs text-muted-foreground">{chosen.hint}</span>}</span>{chosen.meta}</>
            : <span className="flex-1 text-muted-foreground">{loading ? SAY().loading : placeholder}</span>}
          <ChevronsUpDown aria-hidden className="size-4 shrink-0 text-muted-foreground" />
        </button>
      )}
      {open && (
        <div ref={panel} popover="manual" className={`absolute inset-x-0 top-full mt-1 overflow-hidden rounded-md border bg-popover p-0 text-popover-foreground shadow-lg open:fixed open:flex open:flex-col ${Z.overlay} open:inset-auto open:m-0`}>
          <div className="flex shrink-0 items-center gap-2 border-b px-3">
            <Search aria-hidden className="size-4 shrink-0 text-muted-foreground" />
            <input autoFocus role="combobox" aria-label={SAY().find(label.toLowerCase())} aria-expanded aria-controls={list} aria-autocomplete="list"
              aria-activedescendant={shown.length ? optId(at) : undefined} value={q} placeholder={SAY().findMore(label.toLowerCase())}
              onChange={(e) => { setQ(e.target.value); setActive(0); }} onKeyDown={onKey}
              className="h-11 min-w-0 flex-1 bg-transparent text-base outline-hidden placeholder:text-muted-foreground sm:h-10 sm:text-sm" />
          </div>
          <ul id={list} role="listbox" aria-label={label} className="max-h-72 min-h-0 overflow-y-auto p-1">
            {shown.map((o, i) => {
              const head = o.group && o.group !== lastGroup ? o.group : null;
              lastGroup = o.group;
              return (
                <li key={o.value} role="presentation">
                  {head && <div aria-hidden className="px-2 pt-2 pb-1 text-[11px] font-medium tracking-wide text-muted-foreground uppercase">{head}</div>}
                  <div id={optId(i)} role="option" aria-selected={o.value === value} onMouseDown={(e) => e.preventDefault()} onClick={() => pick(o)} onMouseMove={() => setActive(i)}
                    className={cn("flex min-h-11 cursor-pointer items-center gap-2.5 rounded-sm px-2 py-1.5 text-sm sm:min-h-10", i === at && "bg-surface-hover")}>
                    {o.icon}
                    <span className="flex min-w-0 flex-1 flex-col"><span className="truncate font-medium">{o.label}</span>{o.hint && <span className="truncate text-xs text-muted-foreground">{o.hint}</span>}</span>
                    {o.meta}
                    {o.value === value && <Check aria-hidden className="size-4 shrink-0" />}
                  </div>
                </li>
              );
            })}
          </ul>
          {!shown.length && <p role="status" className="px-3 py-4 text-center text-sm text-muted-foreground">{options.length ? SAY().noMatch : empty}</p>}
        </div>
      )}
    </div>
  );
}
