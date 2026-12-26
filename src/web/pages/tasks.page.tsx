import { useState } from "react";
import { Plus } from "lucide-react";
import { PageHeader } from "@/components/page.header.tsx";
import { TasksView } from "@/components/tasks.view.tsx";
import { Button } from "@/components/ui/button.tsx";
import { useWriteMode } from "@/lib/agent.write.ts";
import { NAV_ICON } from "@/lib/icon.map.ts";
import { crumbs } from "@/lib/shell.routes.ts";
import { useRecents, useRoots } from "@/lib/workspace.use.ts";
import { words } from "../../lang/lang.ts";

const SAY = words({ create: "New task" }, { create: "Tugas baru" });

/** `#/tasks`: the tasks of all projects on one page. */
export function TasksPage({ params }: { params: URLSearchParams }) {
  const recents = useRecents(undefined);
  const readOnly = useWriteMode() === false;
  const { roots } = useRoots();
  const [creating, setCreating] = useState(false);
  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col">
      <div className="shrink-0 px-3 sm:px-4">
        <PageHeader title={crumbs("/tasks")[0]!.label} icon={NAV_ICON.tasks}
          actions={!readOnly && <Button size="sm" onClick={() => setCreating(true)} aria-keyshortcuts="n"><Plus aria-hidden />{SAY().create}</Button>} />
      </div>
      <TasksView params={params} root={undefined} recents={recents} readOnly={readOnly} roots={roots} global create={{ open: creating, set: setCreating }} />
    </div>
  );
}
