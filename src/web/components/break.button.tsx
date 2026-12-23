import { useState, useSyncExternalStore } from "react";
import { Check, ChevronDown, Clapperboard } from "lucide-react";
import { Popover } from "@/components/ui/popover.tsx";
import { Tooltip } from "@/components/ui/tooltip.tsx";
import { SidePanel } from "@/components/side.panel.tsx";
import { VideoBody } from "@/components/video.widget.tsx";
import { closeMenu, ICON_BTN, MENU_ITEM } from "@/components/workspace.header.tsx";
import { lastBreak, rememberBreak, SITES, type BreakSite } from "@/lib/break.site.ts";
import { cn } from "@/lib/cn.ts";
import { hasNativeBridge } from "@/lib/native.bridge.ts";
import { usePhone } from "@/lib/phone.use.ts";
import { hasVideoPanel, hideVideo, openVideo, useVideo } from "@/lib/video.widget.ts";
import { words } from "../../lang/lang.ts";

const SAY = words(
  { video: "Video", pick: "Choose a video site", sites: "Site" },
  { video: "Video", pick: "Pilih situs video", sites: "Situs" },
);

export interface BreakMenuProps {
  /** The site that is ticked. */
  site: BreakSite | null;
  onSite: (site: BreakSite) => void;
}

export function BreakMenu({ site, onSite }: BreakMenuProps) {
  const t = SAY();
  return (
    <div role="menu" aria-label={t.video} className="w-64 max-w-full">
      <div role="group" aria-label={t.sites} className="py-1">
        {(Object.keys(SITES) as BreakSite[]).map((s) => (
          <button key={s} type="button" role="menuitemradio" aria-checked={site === s} className={MENU_ITEM} onClick={(e) => closeMenu(e, () => onSite(s))}>
            <Check aria-hidden className={cn("size-4 flex-none", site !== s && "invisible")} />{SITES[s].name}
          </button>
        ))}
      </div>
    </div>
  );
}

/** Starts `site` in the right-hand panel. True when no panel is on the page (no chat is open): the caller then shows one itself. */
export function playVideo(site: BreakSite): boolean {
  rememberBreak(site);
  void openVideo(site);
  return !hasVideoPanel();
}

const never = () => () => {};

function Button() {
  const t = SAY();
  const phone = usePhone();
  const video = useVideo();
  const [own, setOwn] = useState(false);
  const last = lastBreak();

  if (phone) return null;

  const open = (site: BreakSite) => setOwn(playVideo(site));
  return (
    <>
      <Popover align="end" label={t.video} trigger={(p) => (
        <span className="flex flex-none items-center">
          <Tooltip side="bottom" content={t.video} suppressed={p["aria-expanded"]}>
            <button type="button" aria-label={t.video} className={ICON_BTN} {...(last ? { onClick: () => open(last) } : { ...p, "aria-haspopup": "menu" as const })}>
              <Clapperboard aria-hidden className="size-4" />
            </button>
          </Tooltip>
          {last && (
            <button type="button" aria-label={t.pick} aria-haspopup="menu" className={cn(ICON_BTN, "w-6")} {...p}><ChevronDown aria-hidden className="size-3" /></button>
          )}
        </span>
      )}>
        <BreakMenu site={video.site ?? last} onSite={open} />
      </Popover>
      {/* Closing pauses: the video never plays unseen. */}
      <SidePanel open={own && !!video.site && !hasVideoPanel()} title={t.video} onClose={() => { setOwn(false); void hideVideo(true); }}>
        <div className="min-h-0 flex-1 overflow-y-auto p-4"><div className="mx-auto max-w-80"><VideoBody video={video} /></div></div>
      </SidePanel>
    </>
  );
}

/** The header's Video button. Drawn in the browser only: the video panel has not been tried in the macOS app's web view. */
export function BreakButton() {
  const here = useSyncExternalStore(never, () => !hasNativeBridge(), () => false);
  return here ? <Button /> : null;
}
