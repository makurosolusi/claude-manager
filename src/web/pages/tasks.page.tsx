import { TasksView } from "@/components/tasks.view.tsx";
import { useWriteMode } from "@/lib/agent.write.ts";
import { useRecents, useRoots } from "@/lib/workspace.use.ts";

/** `#/tasks`: the tasks of all projects on one page. */
export function TasksPage({ params }: { params: URLSearchParams }) {
  const recents = useRecents(undefined);
  const readOnly = useWriteMode() === false;
  const { roots } = useRoots();
  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col">
      <TasksView params={params} root={undefined} recents={recents} readOnly={readOnly} roots={roots} global />
    </div>
  );
}
