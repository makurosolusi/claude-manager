import { useEffect, useMemo, useState } from "react";
import type { BrainListRow } from "../../brain/brain.types.ts";
import type { ManagerRow } from "../../server/managers.types.ts";
import { useApi } from "@/lib/api.client.ts";
import { listManagers, whyOf } from "@/lib/managers.client.ts";
import { managersByProject } from "@/lib/projects.view.ts";

/** Running managers by project path and memory (brain key + note count) by project path; both are optional extras, so a failure only logs. */
export function useProjectExtras(tick: number) {
  const [managers, setManagers] = useState<ManagerRow[]>([]);
  useEffect(() => {
    let alive = true;
    listManagers().then(
      (l) => { if (alive) setManagers(l.managers); },
      (e: unknown) => console.warn(`projects: could not list managers for the project faces: ${whyOf(e)}`),
    );
    return () => { alive = false; };
  }, [tick]);
  const brain = useApi<{ items: BrainListRow[] }>("/api/brain", {}, tick);
  useEffect(() => { if (brain.error) console.warn(`projects: could not load memory notes: ${brain.error.message}`); }, [brain.error]);
  const byProject = useMemo(() => managersByProject(managers), [managers]);
  const memory = useMemo(() => new Map((brain.data?.items ?? []).filter((b) => b.cwd).map((b) => [b.cwd!, { key: b.key, notes: Object.values(b.counts).reduce((a, n) => a + n, 0) }])), [brain.data]);
  return { managers: byProject, memory };
}
