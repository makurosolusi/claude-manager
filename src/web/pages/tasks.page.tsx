import { PageHeader } from "@/components/page.header.tsx";
import { TasksView } from "@/components/tasks.view.tsx";
import { useWriteMode } from "@/lib/agent.write.ts";
import { NAV_ICON } from "@/lib/icon.map.ts";
import { crumbs } from "@/lib/shell.routes.ts";
import { useRecents, useRoots } from "@/lib/workspace.use.ts";

/** `#/tasks`: the tasks of all projects on one page. */
export function TasksPage({ params }: { params: URLSearchParams }) {
  const recents = useRecents(undefined);
  const readOnly = useWriteMode() === false;
  const { roots } = useRoots();
  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col">
      <div className="shrink-0 px-3 sm:px-4">
        <PageHeader title={crumbs("/tasks")[0]!.label} icon={NAV_ICON.tasks} />
      </div>
      <TasksView params={params} root={undefined} recents={recents} readOnly={readOnly} roots={roots} global />
    </div>
  );
}
