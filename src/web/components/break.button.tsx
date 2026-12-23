import { useState, useSyncExternalStore } from "react";
import { Check, ChevronDown, Clapperboard, EyeOff } from "lucide-react";
import { Popover } from "@/components/ui/popover.tsx";
import { Tooltip } from "@/components/ui/tooltip.tsx";
import { closeMenu, ICON_BTN, MENU_ITEM } from "@/components/workspace.header.tsx";
import { breakState, endBreak, hideBreak, lastBreak, openBreak, rememberBreak, showBreak, SITES, subscribeBreak, type BreakMode, type BreakSite } from "@/lib/break.window.ts";
import { cn } from "@/lib/cn.ts";
import { isAppWindow } from "@/lib/install.app.ts";
import { hasNativeBridge } from "@/lib/native.bridge.ts";
import { usePhone } from "@/lib/phone.use.ts";
import { hasVideoPanel, hideVideo, openVideo, useVideo } from "@/lib/video.widget.ts";
import { words } from "../../lang/lang.ts";

const SAY = words(
  {
    video: "Video", hide: "Hide video", show: "Show video", pick: "Choose a video site", sites: "Site", where: "Place",
    panel: "In this panel", small: "Small window", done: "Done", stays: "The earlier window stays open until you close it.",
  },
  {
    video: "Video", hide: "Sembunyikan video", show: "Tampilkan video", pick: "Pilih situs video", sites: "Situs", where: "Tempat",
    panel: "Di panel ini", small: "Jendela kecil", done: "Selesai", stays: "Jendela sebelumnya tetap terbuka sampai ditutup.",
  },
);
const MODES: BreakMode[] = ["panel", "small"];
const CHECK = "size-4 flex-none";

export interface BreakMenuProps {
  /** The site that is ticked. */
  site: BreakSite | null;
  mode: BreakMode;
  /** The dashboard made room for a small window: offer to give it its old size back. */
  ending: boolean;
  onSite: (site: BreakSite) => void;
  onMode: (mode: BreakMode) => void;
  onEnd: () => void;
}

export function BreakMenu({ site, mode, ending, onSite, onMode, onEnd }: BreakMenuProps) {
  const t = SAY();
  return (
    <div role="menu" aria-label={t.video} className="w-64 max-w-full">
      <div role="group" aria-label={t.sites} className="border-b py-1">
        {(Object.keys(SITES) as BreakSite[]).map((s) => (
          <button key={s} type="button" role="menuitemradio" aria-checked={site === s} className={MENU_ITEM} onClick={(e) => closeMenu(e, () => onSite(s))}>
            <Check aria-hidden className={cn(CHECK, site !== s && "invisible")} />{SITES[s].name}
          </button>
        ))}
      </div>
      <div role="group" aria-label={t.where} className="py-1">
        {MODES.map((m) => (
          <button key={m} type="button" role="menuitemradio" aria-checked={mode === m} className={MENU_ITEM} onClick={(e) => closeMenu(e, () => onMode(m))}>
            <Check aria-hidden className={cn(CHECK, mode !== m && "invisible")} />{t[m]}
          </button>
        ))}
      </div>
      {ending && (
        <div role="group" aria-label={t.done} className="border-t py-1">
          <button type="button" role="menuitem" className={MENU_ITEM} onClick={(e) => closeMenu(e, onEnd)}><span aria-hidden className={CHECK} />{t.done}</button>
          <p className="px-3 py-1 text-xs text-muted-foreground">{t.stays}</p>
        </div>
      )}
    </div>
  );
}

/** Opens `site` in the chosen place. Call it straight from a click (the small window needs that). Without a chat on the page
 *  there is no panel, so the window opens instead and the choice stays. */
export function playVideo(site: BreakSite, mode: BreakMode, app: boolean): void {
  if (mode === "panel" && hasVideoPanel()) {
    endBreak();
    rememberBreak(site, "panel");
    void openVideo(site);
  } else if (openBreak(site, app)) {
    rememberBreak(site, mode);
    void hideVideo(true);
  }
}

const never = () => () => {};

function Button() {
  const t = SAY();
  const phone = usePhone();
  const state = useSyncExternalStore(subscribeBreak, breakState, () => null);
  const video = useVideo();
  const [picked, setPicked] = useState<BreakMode | null>(null);
  const last = lastBreak();
  const mode = last?.mode ?? picked ?? "panel";
  const app = isAppWindow();

  // A dashboard narrowed beside the small window may be phone-wide: the way back stays.
  if (phone && !state) return null;

  const open = (site: BreakSite, where: BreakMode) => {
    setPicked(where);
    playVideo(site, where, app);
  };
  const toggles = app && state !== null;
  const name = !toggles ? t.video : state.hidden ? t.show : t.hide;
  const act = () => {
    if (toggles) (state.hidden ? showBreak : hideBreak)();
    else if (last) open(last.site, mode);
  };
  const site = state?.site ?? video.site ?? last?.site ?? null;
  return (
    <Popover align="end" label={t.video} trigger={(p) => (
      <span className="flex flex-none items-center">
        <Tooltip side="bottom" content={name} suppressed={p["aria-expanded"]}>
          <button type="button" aria-label={name} className={ICON_BTN} {...(last || state ? { onClick: act } : { ...p, "aria-haspopup": "menu" as const })}>
            {toggles && !state.hidden ? <EyeOff aria-hidden className="size-4" /> : <Clapperboard aria-hidden className="size-4" />}
          </button>
        </Tooltip>
        {(last || state) && (
          <button type="button" aria-label={t.pick} aria-haspopup="menu" className={cn(ICON_BTN, "w-6")} {...p}><ChevronDown aria-hidden className="size-3" /></button>
        )}
      </span>
    )}>
      <BreakMenu site={site} mode={mode} ending={toggles}
        onSite={(s) => open(s, mode)}
        onMode={(next) => {
          setPicked(next);
          if (site && next !== mode) open(site, next);
        }}
        onEnd={() => endBreak()} />
    </Popover>
  );
}

/** The header's Video button. Drawn in the browser only: the macOS app sends a popup to the browser, where nothing can sit beside it. */
export function BreakButton() {
  const here = useSyncExternalStore(never, () => !hasNativeBridge(), () => false);
  return here ? <Button /> : null;
}
