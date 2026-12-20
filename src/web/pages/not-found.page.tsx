import { EmptyState } from "@/components/empty.state.tsx";
import { isMac } from "@/components/command.palette.tsx";
import { workspaceNavHref } from "@/lib/workspace.restore.ts";

/** Shown for an unknown route: a puzzled bot, the address that has no page, a way back to Workspace and the search shortcut. */
export function NotFoundPage({ path }: { path: string }) {
  return (
    <div className="flex flex-col gap-3 py-8">
      <h1 className="sr-only">Page not found</h1>
      <EmptyState bot="researcher" title="Page not found" line={`Rita looked everywhere, but there is no page at ${path}. Check the address, or search with ${isMac() ? "⌘K" : "Ctrl K"}.`}
        action={{ label: "Back to Workspace", href: workspaceNavHref() }} className="[overflow-wrap:anywhere]" />
    </div>
  );
}
