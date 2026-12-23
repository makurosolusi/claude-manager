import { useEffect, useState, useSyncExternalStore } from "react";
import { Check, ChevronDown, Clapperboard, EyeOff } from "lucide-react";
import { Popover } from "@/components/ui/popover.tsx";
import { Tooltip } from "@/components/ui/tooltip.tsx";
import { closeMenu, ICON_BTN, MENU_ITEM } from "@/components/workspace.header.tsx";
import { sendJson } from "@/lib/api.write.ts";
import { breakState, endBreak, hideBreak, lastBreak, openBreak, ROOM_KEY, showBreak, SITES, subscribeBreak, syncBreak, takeRoom, type BreakMode, type BreakSite, type BreakState } from "@/lib/break.window.ts";
import { cn } from "@/lib/cn.ts";
import { isAppWindow } from "@/lib/install.app.ts";
import { hasNativeBridge } from "@/lib/native.bridge.ts";
import { usePhone } from "@/lib/phone.use.ts";
import { useDashboardPlace } from "@/lib/remote.only.ts";
import { words } from "../../lang/lang.ts";

const SAY = words(
  {
    video: "Video", hide: "Hide video", show: "Show video", pick: "Choose a video site", sites: "Site", where: "Place",
    beside: "Beside the chat", small: "Small window", done: "Done", stays: "The earlier window stays open until you close it.",
  },
  {
    video: "Video", hide: "Sembunyikan video", show: "Tampilkan video", pick: "Pilih situs video", sites: "Situs", where: "Tempat",
    beside: "Di samping chat", small: "Jendela kecil", done: "Selesai", stays: "Jendela sebelumnya tetap terbuka sampai ditutup.",
  },
);
const MODES: BreakMode[] = ["beside", "small"];
const CHECK = "size-4 flex-none";

export interface BreakMenuProps {
  state: BreakState | null;
  mode: BreakMode;
  onSite: (site: BreakSite) => void;
  onMode: (mode: BreakMode) => void;
  onEnd: () => void;
}

export function BreakMenu({ state, mode, onSite, onMode, onEnd }: BreakMenuProps) {
  const t = SAY();
  return (
    <div role="menu" aria-label={t.video} className="w-64 max-w-full">
      <div role="group" aria-label={t.sites} className="border-b py-1">
        {(Object.keys(SITES) as BreakSite[]).map((site) => (
          <button key={site} type="button" role="menuitemradio" aria-checked={state?.site === site} className={MENU_ITEM} onClick={(e) => closeMenu(e, () => onSite(site))}>
            <Check aria-hidden className={cn(CHECK, state?.site !== site && "invisible")} />{SITES[site].name}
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
      {state && (
        <div role="group" aria-label={t.done} className="border-t py-1">
          <button type="button" role="menuitem" className={MENU_ITEM} onClick={(e) => closeMenu(e, onEnd)}><span aria-hidden className={CHECK} />{t.done}</button>
          {!state.linked && <p className="px-3 py-1 text-xs text-muted-foreground">{t.stays}</p>}
        </div>
      )}
    </div>
  );
}

const never = () => () => {};

function Button() {
  const t = SAY();
  const phone = usePhone();
  const { local } = useDashboardPlace();
  const state = useSyncExternalStore(subscribeBreak, breakState, () => null);
  const [picked, setPicked] = useState<BreakMode | null>(null);
  const last = lastBreak();
  const mode = state?.mode ?? picked ?? last?.mode ?? "beside";
  const app = isAppWindow();

  useEffect(() => {
    if (!isAppWindow()) return;
    takeRoom();
    const onStorage = (e: StorageEvent) => { if (e.key === ROOM_KEY && e.newValue) takeRoom(); };
    const onFocus = () => syncBreak();
    addEventListener("storage", onStorage);
    addEventListener("focus", onFocus);
    return () => { removeEventListener("storage", onStorage); removeEventListener("focus", onFocus); };
  }, []);

  // A dashboard narrowed beside the video may be phone-wide: the way back stays.
  if (phone && !state) return null;

  const open = (site: BreakSite, where: BreakMode) => void openBreak(site, where, { app, local: local === true, post: () => sendJson("POST", "/api/app-window", {}, "") });
  const toggles = app && state !== null;
  const name = !toggles ? t.video : state.hidden ? t.show : t.hide;
  const act = () => {
    syncBreak();
    const now = breakState();
    if (app && now) (now.hidden ? showBreak : hideBreak)();
    else if (last) open(last.site, mode);
  };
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
      <BreakMenu state={state} mode={mode}
        onSite={(site) => open(site, mode)}
        onMode={(next) => {
          setPicked(next);
          const site = state?.site ?? last?.site;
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
