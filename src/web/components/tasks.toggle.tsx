import { useSyncExternalStore } from "react";
import { ListChecks } from "lucide-react";
import { TASKS_REGION_ID } from "@/components/tasks.panel.tsx";
import { Tooltip } from "@/components/ui/tooltip.tsx";
import { ROW } from "@/components/workspace.recents.tsx";
import { cn } from "@/lib/cn.ts";
import { parseHash } from "@/lib/hash.route.ts";
import { tasksPlace, toggleHref } from "@/lib/tasks.route.ts";
import { words } from "../../lang/lang.ts";

const onHash = (fn: () => void) => (addEventListener("hashchange", fn), () => removeEventListener("hashchange", fn));
const hashNow = () => location.hash;

const SAY = words({ tasks: "Tasks" }, { tasks: "Tasks" });

/** The sidebar Tasks entry: a toggle that opens Tasks beside the chat; a second click closes it back to that chat, replacing the entry so Back does not reopen it. */
export function TasksToggle({ onNavigate, compact }: { onNavigate: () => void; compact?: boolean }) {
  const params = parseHash(useSyncExternalStore(onHash, hashNow, () => "")).params; // follows hashchange; "" when server-rendered
  const open = tasksPlace(params) !== "off";
  const onClick = () => {
    const href = toggleHref(params);
    if (open) location.replace(href);
    else location.hash = href;
    onNavigate();
  };
  if (compact) {
    return (
      <Tooltip side="right" content={SAY().tasks}>
        <button type="button" aria-label={SAY().tasks}aria-pressed={open} aria-controls={open ? TASKS_REGION_ID : undefined} onClick={onClick}
          className="inline-flex size-9 flex-none items-center justify-center rounded-md text-muted-foreground hover:bg-accent hover:text-foreground focus-ring aria-pressed:bg-accent aria-pressed:text-foreground max-sm:size-11">
          <ListChecks aria-hidden className="size-4" />
        </button>
      </Tooltip>
    );
  }
  return (
    <button type="button" aria-pressed={open} aria-controls={open ? TASKS_REGION_ID : undefined} onClick={onClick} className={cn(ROW, "text-xs aria-pressed:bg-accent aria-pressed:text-foreground", open ? "" : "text-muted-foreground")}>
      <ListChecks aria-hidden className="size-4 flex-none" />{SAY().tasks}
    </button>
  );
}
