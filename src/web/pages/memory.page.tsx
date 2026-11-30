import { useState } from "react";
import type { BrainListRow } from "../../brain/brain.types.ts";
import { GlobalNotes } from "@/components/brain.global.tsx";
import { PageHeader } from "@/components/page.header.tsx";
import { RelativeTime } from "@/components/relative.time.tsx";
import { Button } from "@/components/ui/button.tsx";
import { useWriteMode } from "@/lib/agent.write.ts";
import { useApi } from "@/lib/api.client.ts";
import { couldnt } from "@/lib/error.copy.ts";
import { fmtProject, plural } from "@/lib/format.ts";
import { hashHref } from "@/lib/hash.route.ts";
import { NAV_ICON } from "@/lib/icon.map.ts";

/** `#/memory/_global`; a project key has no underscore, so it never collides. */
export const GLOBAL_KEY = "_global";
const ROW = "flex min-h-11 min-w-0 flex-wrap items-center gap-x-3 gap-y-0.5 px-4 py-2.5 outline-hidden hover:bg-surface-hover focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-solid focus-visible:outline-ring";
const href = (key: string) => hashHref(`/memory/${encodeURIComponent(key)}`);
const notesOf = (r: BrainListRow) => Object.values(r.counts).reduce((a, b) => a + b, 0);

/** Global first, then one row per project with notes (newest change first, as the server sends them). */
export function MemoryList({ items }: { items: readonly BrainListRow[] }) {
  return (
    <ul className="flex flex-col divide-y overflow-hidden rounded-lg border bg-card">
      <li>
        <a href={href(GLOBAL_KEY)} className={ROW}>
          <span className="flex min-w-0 flex-1 flex-col"><span className="text-sm font-medium">Global</span><span className="text-xs text-muted-foreground">Notes for every project</span></span>
        </a>
      </li>
      {items.map((r) => (
        <li key={r.key}>
          <a href={href(r.key)} className={ROW}>
            <span className="flex min-w-0 flex-1 flex-col">
              <span className="truncate text-sm font-medium">{r.cwd ? fmtProject(r.cwd) : r.key}</span>
              {r.cwd && <span className="truncate font-mono text-xs text-muted-foreground" title={r.cwd}>{r.cwd}</span>}
            </span>
            <span className="shrink-0 text-xs text-muted-foreground tabular-nums">{plural(notesOf(r), "note")} · <RelativeTime iso={r.updatedAt} /></span>
          </a>
        </li>
      ))}
    </ul>
  );
}

/** `#/memory`: what managers remember. Reads the files through the server, so it works with the host down. */
export function MemoryPage({ dataVersion }: { dataVersion: number }) {
  const [retry, setRetry] = useState(0);
  const { data, error } = useApi<{ items: BrainListRow[] }>("/api/brain", {}, dataVersion + retry);
  return (
    <div className="flex flex-col gap-4">
      <PageHeader icon={NAV_ICON.memory} title="Memory" description="What your managers remember about each project." />
      {error && !data && (
        <p role="alert" className="text-sm text-tone-danger-fg">{couldnt("load the memory", error.message)} <Button size="xs" variant="outline" onClick={() => setRetry((n) => n + 1)}>Try again</Button></p>
      )}
      {!data && !error && <p role="status" className="text-sm text-muted-foreground">Loading…</p>}
      {(data || error) && <MemoryList items={data?.items ?? []} />}
      {data?.items.length === 0 && <p className="text-sm text-muted-foreground">No project notes yet. They fill in as managers work.</p>}
    </div>
  );
}

/** `#/memory/_global`: the notes every project starts with; no project is open, so nothing can be moved into one. */
export function MemoryGlobalPage() {
  const readOnly = useWriteMode() !== true;
  return (
    <div className="flex flex-col gap-4">
      <PageHeader icon={NAV_ICON.memory} title="Global memory" description="Notes every project starts with." />
      <GlobalNotes brainKey={null} readOnly={readOnly} />
    </div>
  );
}
