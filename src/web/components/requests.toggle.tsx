import { useSyncExternalStore } from "react";
import { Tooltip } from "@/components/ui/tooltip.tsx";
import { ROW } from "@/components/workspace.recents.tsx";
import { cn } from "@/lib/cn.ts";
import { hashHref, parseHash } from "@/lib/hash.route.ts";
import { NAV_ICON } from "@/lib/icon.map.ts";
import { closeHref } from "@/lib/tasks.route.ts";
import { words } from "../../lang/lang.ts";

const onHash = (fn: () => void) => (addEventListener("hashchange", fn), () => removeEventListener("hashchange", fn));
const hashNow = () => location.hash;

export const REQUESTS_REGION_ID = "workspace-requests";
export const REQUESTS_NAME = words({ requests: "My requests" }, { requests: "Permintaan saya" });

/** Whether the project's full page shows its requests instead of the chat (`view=requests`). */
export const requestsShown = (p: URLSearchParams): boolean => p.get("view") === "requests";

/** The sidebar entry: opens the project's requests on a full page (Tasks closes); a second click goes back to the same chat. */
export const requestsToggleHref = (p: URLSearchParams): string =>
  requestsShown(p) ? closeHref(p) : hashHref("/workspace", { root: p.get("root") ?? undefined, chat: p.get("chat") ?? undefined, view: "requests" });

export function RequestsToggle({ onNavigate, compact }: { onNavigate: () => void; compact?: boolean }) {
  const params = parseHash(useSyncExternalStore(onHash, hashNow, () => "")).params; // follows hashchange; "" when server-rendered
  const open = requestsShown(params);
  const name = REQUESTS_NAME().requests;
  const Icon = NAV_ICON.requests;
  const onClick = () => {
    const href = requestsToggleHref(params);
    if (open) location.replace(href);
    else location.hash = href;
    onNavigate();
  };
  if (compact) {
    return (
      <Tooltip side="right" content={name}>
        <button type="button" aria-label={name} aria-pressed={open} aria-controls={open ? REQUESTS_REGION_ID : undefined} onClick={onClick}
          className="inline-flex size-9 flex-none items-center justify-center rounded-md text-muted-foreground hover:bg-accent hover:text-foreground focus-ring aria-pressed:bg-accent aria-pressed:text-foreground max-sm:size-11">
          <Icon aria-hidden className="size-4" />
        </button>
      </Tooltip>
    );
  }
  return (
    <button type="button" aria-pressed={open} aria-controls={open ? REQUESTS_REGION_ID : undefined} onClick={onClick} className={cn(ROW, "text-xs aria-pressed:bg-accent aria-pressed:text-foreground", open ? "" : "text-muted-foreground")}>
      <Icon aria-hidden className="size-4 flex-none" />{name}
    </button>
  );
}
