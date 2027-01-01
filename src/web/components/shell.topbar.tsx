import { SearchButton } from "@/components/command.palette.tsx";
import { NeedsBadge } from "@/components/needs.badge.tsx";
import { ChatFloat } from "@/components/people.float.tsx";
import { PrivacyChip, PrivacyToggle } from "@/components/privacy.control.tsx";
import { RangePicker } from "@/components/range.picker.tsx";
import { ReadOnlyChip } from "@/components/readonly.chip.tsx";
import { PresencePill } from "@/components/presence.pill.tsx";
import { Breadcrumb } from "@/components/shell.breadcrumb.tsx";
import { StatusChips } from "@/components/shell.status.tsx";
import { TalkPill } from "@/components/talk.pill.tsx";
import { WakePill } from "@/components/wake.pill.tsx";
import type { SyncMeta } from "../../server/dashboard.types.ts";
import { type Route, withParams } from "@/lib/hash.route.ts";
import { SHELL_ICON } from "@/lib/icon.map.ts";
import { rangeParam, type Range } from "@/lib/range.ts";
import { showCrumbs, showRange } from "@/lib/shell.routes.ts";
import { Z } from "@/lib/layers.ts";
import { words } from "../../lang/lang.ts";

/** A manager's own page is a chat; the other chat pages have no top bar at all. */
const MANAGER_CHAT = /^\/managers\/(?!(work|needs-you)$|brain\/)/;

const SAY = words({ openMenu: "Open menu" }, { openMenu: "Buka menu" });

interface Props { route: Route; range: Range; meta: SyncMeta | undefined; dataVersion: number; menuOpen: boolean; onMenu: () => void; onSearch: () => void }

/** 48px sticky top bar: menu button (below lg), breadcrumb (detail pages only), the running talk and the call's listener when nothing else shows them, the managers-on presence pill, search, range picker (analytics pages only), Read-only chip, status chips and the Chat button. */
export function Topbar({ route, range, meta, dataVersion, menuOpen, onMenu, onSearch }: Props) {
  return (
    <header className={`sticky top-0 ${Z.sticky} flex h-12 shrink-0 items-center gap-2 border-b bg-background/80 px-4 backdrop-blur max-[22.5rem]:gap-1 max-[22.5rem]:px-2 sm:px-6`}>
      <button
        type="button"
        aria-label={SAY().openMenu}
        aria-expanded={menuOpen}
        onClick={onMenu}
        className="relative -ml-2 inline-flex size-11 shrink-0 items-center justify-center rounded-md text-muted-foreground outline-hidden hover:text-foreground focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring lg:hidden"
      >
        <SHELL_ICON.menu aria-hidden className="size-5" />
        <NeedsBadge className="absolute top-0.5 right-0.5" />
      </button>
      {showCrumbs(route.path) ? <Breadcrumb path={route.path} range={range} version={dataVersion} /> : <span className="flex-1" />}
      <div className="ml-auto flex min-w-0 items-center gap-2 overflow-x-auto max-[22.5rem]:gap-1">
        <TalkPill />
        <WakePill />
        <PresencePill />
        <SearchButton onClick={onSearch} />
        {showRange(route.path, route.params) && (
          <RangePicker
            value={range}
            onChange={(r) => {
              // Keep path and other params; a new range invalidates the current page number.
              location.hash = withParams(route, { range: rangeParam(r), page: undefined });
            }}
          />
        )}
        <PrivacyChip on={meta?.privacy === true} />
        <ReadOnlyChip />
        <StatusChips meta={meta} chat={MANAGER_CHAT.test(route.path)} />
        <PrivacyToggle on={meta?.privacy === true} />
      </div>
      {/* Outside the scrolling row, which would cut its badge. */}
      <ChatFloat always />
    </header>
  );
}
