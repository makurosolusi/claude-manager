import type { KeyboardEvent, ReactNode, Ref } from "react";
import { ArrowLeft, FileCode, Folder, GitCompareArrows, Globe, SquareTerminal, X, type LucideIcon } from "lucide-react";
import { IconButton } from "@/components/workspace.panel.ui.tsx";
import { Tooltip } from "@/components/ui/tooltip.tsx";
import type { PanelTab } from "@/lib/workspace.panel.ts";
import { words } from "../../lang/lang.ts";

const SAY = words(
  {
    files: "Files", editor: "Editor", changes: "Changes", terminal: "Terminal", browser: "Browser",
    alt: (n: number) => `Alt+${n}`,
    back: "Back to chat",
    panel: "Panel",
    unsaved: "(unsaved changes)",
    previewError: "(preview error)",
    agentErrors: "(agent browser shows errors)",
    previewRunning: "(preview running)",
    newOutput: "(new output)",
    entries: "entries",
    close: "Close panel",
  },
  {
    files: "Files", editor: "Editor", changes: "Changes", terminal: "Terminal", browser: "Browser",
    alt: (n) => `Alt+${n}`,
    back: "Kembali ke chat",
    panel: "Panel",
    unsaved: "(belum disimpan)",
    previewError: "(preview error)",
    agentErrors: "(browser agent menampilkan error)",
    previewRunning: "(preview berjalan)",
    newOutput: "(output baru)",
    entries: "entri",
    close: "Tutup panel",
  },
);

/** Above this the Changes badge reads "99+". */
const BADGE_MAX = 99;
const FOCUS = "focus-ring-inset";

/** The panel's tabs, in order. `hint` is the tab's keyboard shortcut for its tooltip (Alt+1 to Alt+5, see `tabForAltKey`). */
export const PANEL_TABS: { id: PanelTab; label: string; Icon: LucideIcon; hint?: string }[] = [
  { id: "files", get label() { return SAY().files; }, Icon: Folder, hint: SAY().alt(1) },
  { id: "editor", get label() { return SAY().editor; }, Icon: FileCode, hint: SAY().alt(2) },
  { id: "changes", get label() { return SAY().changes; }, Icon: GitCompareArrows, hint: SAY().alt(3) },
  { id: "terminal", get label() { return SAY().terminal; }, Icon: SquareTerminal, hint: SAY().alt(4) },
  { id: "preview", get label() { return SAY().browser; }, Icon: Globe, hint: SAY().alt(5) },
];

/** The tab an arrow / Home / End key moves to from `current`, wrapping at the ends; null for any other key. */
export function nextTab(key: string, current: PanelTab): PanelTab | null {
  const i = PANEL_TABS.findIndex((t) => t.id === current);
  const to = key === "ArrowRight" ? i + 1 : key === "ArrowLeft" ? i - 1 : key === "Home" ? 0 : key === "End" ? PANEL_TABS.length - 1 : null;
  return to === null ? null : PANEL_TABS[(to + PANEL_TABS.length) % PANEL_TABS.length]!.id;
}

/** The id of a tab button, shared with the tabpanel's `aria-labelledby`. */
export const panelTabId = (panelId: string, tab: PanelTab) => `${panelId}-tab-${tab}`;

const dot = "absolute right-1 size-1.5 rounded-full ring-2 ring-muted";

interface Props {
  panelId: string;
  tab: PanelTab;
  onSelect: (t: PanelTab) => void;
  onClose: () => void;
  /** Below 1024 px the panel covers the chat: a "Back to chat" button leads the bar, and the close X goes. */
  back?: boolean;
  listRef?: Ref<HTMLDivElement>;
  /** Entries in the Changes list; the badge is hidden at 0. */
  count: number;
  openFiles: number;
  unsaved: boolean;
  previewError: boolean;
  previewUp: boolean;
  unseenShell: boolean;
  /** The agent's browser shows a page error or a failed request. */
  browserAlert?: boolean;
  tabs?: typeof PANEL_TABS;
  /** Drawn between the divider and the close X; not shown where the X is not. */
  beforeClose?: ReactNode;
}

/** Icon-only tabs (roving tabindex, arrows move between them) with a tooltip each, then a divider and the close button. */
export function PanelTabBar({ panelId, tab, onSelect, onClose, back, listRef, count, openFiles, unsaved, previewError, previewUp, unseenShell, browserAlert, tabs = PANEL_TABS, beforeClose }: Props) {
  const onKey = (e: KeyboardEvent) => {
    const to = nextTab(e.key, tab);
    if (!to) return;
    e.preventDefault();
    onSelect(to);
    requestAnimationFrame(() => document.getElementById(panelTabId(panelId, to))?.focus());
  };
  const t = SAY();
  return (
    <>
      {back && <IconButton label={t.back} onClick={onClose}><ArrowLeft aria-hidden /></IconButton>}
      <div ref={listRef} role="tablist" aria-label={t.panel}onKeyDown={onKey} className="flex min-w-0 gap-0.5 rounded-lg bg-muted p-0.5">
        {tabs.map(({ id, label, Icon, hint }) => {
          const on = tab === id;
          const badge = id === "changes" && count > 0;
          return (
            <Tooltip key={id} side="bottom" content={hint ? <>{label} <kbd className="ml-1 text-muted-foreground">{hint}</kbd></> : label}>
              <button id={panelTabId(panelId, id)} type="button" role="tab" aria-label={label} aria-keyshortcuts={hint} aria-selected={on} aria-controls={`${panelId}-pane-${id}`} tabIndex={on ? 0 : -1} onClick={() => onSelect(id)}
                className={`relative inline-flex size-hit flex-none items-center justify-center rounded-md transition-colors motion-reduce:transition-none max-sm:size-touch ${FOCUS} ${on ? "bg-tone-info-bg text-tone-info-fg after:absolute after:inset-x-2 after:bottom-0 after:h-0.5 after:rounded-full after:bg-primary" : "text-muted-foreground hover:text-foreground"}`}>
                <Icon aria-hidden className="size-4" />
                {id === "editor" && openFiles > 0 && <span className="absolute -top-0.5 -right-0.5 min-w-4 rounded-full bg-primary/15 px-1 text-center text-[10px] leading-4 font-medium text-foreground tabular-nums">{openFiles}</span>}
                {id === "editor" && unsaved && <><span aria-hidden className={`${dot} bottom-1 bg-tone-warning-fg`} /><span className="sr-only">{t.unsaved}</span></>}
                {id === "preview" && (previewError || browserAlert || (previewUp && !on)) && <><span aria-hidden data-marker={previewError ? "error" : browserAlert ? "alert" : "up"} className={`${dot} top-1 ${previewError || browserAlert ? "bg-tone-danger-fg" : "bg-tone-success-fg"}`} /><span className="sr-only">{previewError ? t.previewError : browserAlert ? t.agentErrors : t.previewRunning}</span></>}
                {id === "terminal" && unseenShell && <><span aria-hidden data-marker="activity" className={`${dot} top-1 bg-primary`} /><span className="sr-only">{t.newOutput}</span></>}
                {badge && <span data-badge="changes" className="absolute -top-0.5 -right-0.5 min-w-4 rounded-full bg-primary px-1 text-center text-[10px] leading-4 font-medium text-primary-foreground tabular-nums">{count > BADGE_MAX ? `${BADGE_MAX}+` : count}<span className="sr-only"> {t.entries}</span></span>}
              </button>
            </Tooltip>
          );
        })}
      </div>
      {!back && <><span aria-hidden data-divider className="ml-auto h-5 w-px flex-none bg-border" />{beforeClose}<IconButton label={t.close} onClick={onClose}><X aria-hidden /></IconButton></>}
    </>
  );
}
