import { useSyncExternalStore } from "react";
import type { OutsideSession } from "../../managers/outside.sessions.ts";
import { LIVE_SAY } from "@/components/live.page.words.ts";
import { FailurePanel } from "@/components/managers.failure.tsx";
import { OtherSessions, type OtherRow } from "@/components/managers.others.tsx";
import { Button } from "@/components/ui/button.tsx";
import { useApi } from "@/lib/api.client.ts";
import { useContinue } from "@/lib/continue.session.ts";
import { useWriteMode } from "@/lib/agent.write.ts";
import { continueOf } from "@/lib/managers.list.ts";
import { useSelfWork } from "@/lib/selfwork.ts";

/** From `sm` the Live table has the Continue column; below it the outside sessions keep their own list, help text included. */
const WIDE = "(min-width: 40rem)";
const isWide = () => typeof matchMedia !== "function" || matchMedia(WIDE).matches;
function onWidth(changed: () => void): () => void {
  if (typeof matchMedia !== "function") return () => {};
  const mq = matchMedia(WIDE);
  mq.addEventListener("change", changed);
  return () => mq.removeEventListener("change", changed);
}

/** Plain sessions only: managers have their own page, so a `manager` row never shows here. */
export const plainSessions = <T extends Pick<OutsideSession, "kind">>(items: readonly T[]): T[] => items.filter((o) => o.kind === "session");

/** Outside sessions the Live table does not list (older than its window): only these get their own section, so none shows twice. */
export const notInTable = <T extends Pick<OutsideSession, "sessionId">>(items: readonly T[], tableIds: ReadonlySet<string>): T[] => items.filter((o) => !tableIds.has(o.sessionId));

/** Plain Claude sessions running outside the host, and the Continue flow for them. */
export function useOutside(tick: number) {
  const { data } = useApi<{ items: OtherRow[] }>("/api/managers/outside", {}, tick);
  const cont = useContinue();
  const canWrite = useWriteMode() !== false;
  const rows = plainSessions(data?.items ?? []);
  const byId = new Map(rows.map((r) => [r.sessionId, r]));
  return { rows, byId, cont, canWrite };
}
export type Outside = ReturnType<typeof useOutside>;

/** The row action of a Live session that runs outside the dashboard: Continue in dashboard (or Copy to a new manager). */
export function ContinueCell({ id, outside: x, primary }: { id: string; outside: Outside; primary?: boolean }) {
  const o = x.byId.get(id);
  if (!o || !x.canWrite) return null;
  const busy = x.cont.busyId === o.sessionId;
  const act = continueOf(o);
  return (
    <Button size="sm" variant={primary ? "default" : "outline"} disabled={busy} title={act.help} onClick={(e) => { e.stopPropagation(); void x.cont.run(o); }} className="max-sm:min-h-11">
      {busy ? LIVE_SAY().working : act.label}
    </Button>
  );
}

/** A failed Continue (409 offers Copy to a new manager or Suspend), then outside sessions the table does not already show; on phones (no Continue column) every outside session, with its help text. */
export function LiveOutside({ outside: x, tableIds }: { outside: Outside; tableIds: ReadonlySet<string> }) {
  const wide = useSyncExternalStore(onWidth, isWide, isWide);
  const rest = wide ? notInTable(x.rows, tableIds) : x.rows;
  const work = useSelfWork(rest.map((r) => r.sessionId));
  const fail = x.cont.fail;
  const failed = fail ? x.rows.find((o) => o.sessionId === fail.sessionId) : undefined;
  const inRest = !!fail && rest.some((o) => o.sessionId === fail.sessionId);
  return (
    <>
      {fail && !inRest && (
        <FailurePanel fail={fail} busy={x.cont.busyId !== null} onSuspend={(id) => failed && void x.cont.run(failed, { suspend: id })} onFork={failed && (() => void x.cont.run(failed, { forceFork: true }))} />
      )}
      <OtherSessions others={rest} work={work} canWrite={x.canWrite} busyId={x.cont.busyId} fail={inRest ? fail : null} onContinue={(o, opts) => void x.cont.run(o, opts)} />
    </>
  );
}
