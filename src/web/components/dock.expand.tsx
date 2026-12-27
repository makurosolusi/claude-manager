import { createContext, useCallback, useContext, useEffect, useRef, type KeyboardEvent, type ReactNode } from "react";
import { Maximize2, Minimize2 } from "lucide-react";
import { Portal } from "@/components/ui/portal.tsx";
import { Tooltip } from "@/components/ui/tooltip.tsx";
import { dockCardDomId } from "@/components/workspace.dock.cards.tsx";
import { ICONS } from "@/components/workspace.dock.icons.ts";
import { FOCUS } from "@/components/workspace.header.tsx";
import { flyFrom, shownRect } from "@/lib/move.ts";
import { Z } from "@/lib/layers.ts";
import { layerTakesEscape } from "@/lib/lightbox.keys.ts";
import type { DockCardId } from "@/lib/workspace.layout.ts";
import { words } from "../../lang/lang.ts";

const SAY = words(
  { collapse: (title: string) => `Collapse ${title}`, expand: (title: string) => `Expand ${title}`, expanded: (title: string) => `${title} (expanded)` },
  { collapse: (title) => `Perkecil ${title}`, expand: (title) => `Perbesar ${title}`, expanded: (title) => `${title} (diperbesar)` },
);

/** DOM id of a card's Expand button, or of the Collapse button in its overlay (the focus returns to the first when the overlay closes). */
export const expandButtonId = (id: DockCardId, expanded = false) => `dock-${id}-${expanded ? "collapse" : "expand"}`;

/** What an expanded panel's content may ask of the layer around it: be modal already (so it opens no dialog of its own), or close it. */
const LayerContext = createContext<{ close: () => void } | null>(null);
/** The expanded layer around this content, or null when the panel sits in the dock. */
export const useExpandedLayer = () => useContext(LayerContext);

const ICON_BTN = `inline-flex size-7 items-center justify-center rounded-md text-muted-foreground hover:bg-accent hover:text-foreground max-sm:size-11 ${FOCUS}`;

/** The header icon button that enlarges a dock panel; `expanded` turns it into Collapse. */
export function ExpandButton({ id, title, expanded = false, onClick }: { id: DockCardId; title: string; expanded?: boolean; onClick: () => void }) {
  const label = expanded ? SAY().collapse(title) : SAY().expand(title);
  const Icon = expanded ? Minimize2 : Maximize2;
  return (
    <Tooltip content={<>{label}{expanded && <kbd className="ml-1 text-muted-foreground">Esc</kbd>}</>} side="bottom">
      <button id={expandButtonId(id, expanded)} type="button" aria-label={label} aria-expanded={expanded} onClick={onClick} className={ICON_BTN}><Icon aria-hidden className="size-3.5" /></button>
    </Tooltip>
  );
}

/** Tab stays inside `box`: from the last control to the first and back. */
function trapTab(e: KeyboardEvent<HTMLElement>, box: HTMLElement) {
  if (e.key !== "Tab") return;
  const items = [...box.querySelectorAll<HTMLElement>('a[href], button:not(:disabled), input:not(:disabled), [tabindex]:not([tabindex="-1"])')].filter((el) => el.offsetParent !== null);
  const first = items[0];
  const last = items.at(-1);
  if (!first || !last) return;
  if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
  else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
}

/** The one modal layer of an expanded panel: a titled frame over a backdrop. Its content (the image viewer too) lives inside it, never in a dialog of its own. */
export function OverlayFrame({ id, title, onClose, actions, children }: { id: DockCardId; title: string; onClose: () => void; /** Header controls beside Collapse. */ actions?: ReactNode; children: ReactNode }) {
  const closeNow = useRef(onClose);
  closeNow.current = onClose;
  useEffect(() => {
    document.getElementById(expandButtonId(id, true))?.focus();
    // Back to the button that opened it (the card keeps its place in the dock).
    return () => document.getElementById(expandButtonId(id))?.focus();
  }, [id]);
  // It grows out of its card in the dock.
  const grow = useCallback((dialog: HTMLDivElement | null) => {
    if (dialog) flyFrom(dialog, shownRect(document.getElementById(dockCardDomId(id))), { scale: true });
  }, [id]);
  const Icon = ICONS[id];
  return (
    <LayerContext.Provider value={{ close: onClose }}>
      <div className={`fixed inset-0 ${Z.overlay} bg-black/50`} onClick={onClose} aria-hidden />
      <div
        ref={grow}
        role="dialog" aria-modal="true" aria-label={SAY().expanded(title)}
        onKeyDown={(e) => { if (layerTakesEscape(e)) { e.preventDefault(); closeNow.current(); } else trapTab(e, e.currentTarget); }}
        className={`fixed inset-3 ${Z.overlay} flex flex-col rounded-xl border bg-background shadow-xl sm:inset-8`}
      >
        <header className="flex items-center gap-2 border-b px-4 py-2">
          <h2 className="flex min-w-0 flex-1 items-center gap-1.5 text-sm font-semibold"><Icon aria-hidden className="size-4 shrink-0 text-muted-foreground" /><span className="min-w-0 truncate">{title}</span></h2>
          {actions}
          <ExpandButton id={id} title={title} expanded onClick={onClose} />
        </header>
        <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto p-4">{children}</div>
      </div>
    </LayerContext.Provider>
  );
}

/** The expanded panel, over the page. */
export const ExpandedOverlay = (props: Parameters<typeof OverlayFrame>[0]) => <Portal><OverlayFrame {...props} /></Portal>;
