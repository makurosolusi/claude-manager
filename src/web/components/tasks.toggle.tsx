import { useSyncExternalStore } from "react";
import { ListChecks } from "lucide-react";
import { TASKS_REGION_ID } from "@/components/tasks.panel.tsx";
import { ROW } from "@/components/workspace.recents.tsx";
import { cn } from "@/lib/cn.ts";
import { parseHash } from "@/lib/hash.route.ts";
import { tasksPlace, toggleHref } from "@/lib/tasks.route.ts";

const onHash = (fn: () => void) => (addEventListener("hashchange", fn), () => removeEventListener("hashchange", fn));
const hashNow = () => location.hash;

/** The sidebar Tasks entry: a toggle that opens Tasks beside the chat; a second click closes it back to that chat, replacing the entry so Back does not reopen it. */
export function TasksToggle({ onNavigate }: { onNavigate: () => void }) {
  const params = parseHash(useSyncExternalStore(onHash, hashNow, () => "")).params; // follows hashchange; "" when server-rendered
  const open = tasksPlace(params) !== "off";
  const onClick = () => {
    const href = toggleHref(params);
    if (open) location.replace(href);
    else location.hash = href;
    onNavigate();
  };
  return (
    <button type="button" aria-pressed={open} aria-controls={open ? TASKS_REGION_ID : undefined} onClick={onClick} className={cn(ROW, "text-xs aria-pressed:bg-accent aria-pressed:text-foreground", open ? "" : "text-muted-foreground")}>
      <ListChecks aria-hidden className="size-4 flex-none" />Tasks
    </button>
  );
}
