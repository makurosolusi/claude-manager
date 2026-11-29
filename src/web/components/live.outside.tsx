import type { OutsideSession } from "../../managers/outside.sessions.ts";
import { OtherSessions, type OtherRow } from "@/components/managers.others.tsx";
import { useApi } from "@/lib/api.client.ts";
import { useContinue } from "@/lib/continue.session.ts";
import { useWriteMode } from "@/lib/agent.write.ts";
import { useSelfWork } from "@/lib/selfwork.ts";

/** Plain sessions only: managers have their own page, so a `manager` row never shows here. */
export const plainSessions = <T extends Pick<OutsideSession, "kind">>(items: readonly T[]): T[] => items.filter((o) => o.kind === "session");

/** Plain Claude sessions running outside the host (Continue in dashboard / Copy to a new manager) and their stalled workers. */
export function LiveOutside({ tick }: { tick: number }) {
  const { data } = useApi<{ items: OtherRow[] }>("/api/managers/outside", {}, tick);
  const cont = useContinue();
  const canWrite = useWriteMode() !== false;
  const rows = plainSessions(data?.items ?? []);
  const work = useSelfWork(rows.map((r) => r.sessionId));
  if (rows.length === 0) return null;
  return (
    <OtherSessions others={rows} work={work} canWrite={canWrite} busyId={cont.busyId} fail={cont.fail} onContinue={(o, opts) => void cont.run(o, opts)} />
  );
}
