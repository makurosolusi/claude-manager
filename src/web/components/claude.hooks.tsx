import { useState } from "react";
import type { HookRow } from "../../server/claude.types.ts";
import { ConfirmDialog } from "@/components/confirm.dialog.tsx";
import { Async, ClaudeNotice, Empty, Scroll, TABLE, TAP, TD, TH } from "@/components/claude.ui.tsx";
import { SourceBadge } from "@/components/claude.source.badge.tsx";
import { Button } from "@/components/ui/button.tsx";
import { hashHref } from "@/lib/hash.route.ts";
import { normHooks, removeHook, useClaude, useClaudeWrite, type HooksView } from "@/lib/claude.api.ts";

export const OURS_NOTE = "claude-manager's hooks are managed on the Policy page (Agents → Policy)";
export const SCOPE_NOTE = "Hooks from plugins and from skill or agent frontmatter are not listed yet.";

/** Hooks table: event, matcher, type, masked summary and source. claude-manager's own hooks link to Policy and have no Remove. Hook-free. */
export function HooksTable({ hooks, readOnly, busy = false, onAskRemove }: { hooks: HookRow[]; readOnly: boolean; busy?: boolean; onAskRemove: (h: HookRow) => void }) {
  return (
    <Scroll>
      <table className={TABLE}>
        <thead><tr><th className={TH}>Event</th><th className={TH}>Matcher</th><th className={TH}>Type</th><th className={TH}>Summary</th><th className={TH}>Source</th>{!readOnly && <th className={TH}><span className="sr-only">Remove</span></th>}</tr></thead>
        <tbody className="divide-y">
          {hooks.map((h) => (
            <tr key={`${h.scope}:${h.plugin ?? ""}:${h.event}:${h.group}:${h.index}`}>
              <td className={`${TD} font-mono text-xs`}>{h.event}</td>
              <td className={`${TD} font-mono text-xs break-all`}>{h.matcher ?? "*"}</td>
              <td className={`${TD} text-xs`}>{h.type}</td>
              <td className={`${TD} max-w-72 font-mono text-xs break-all`}>{h.summary}</td>
              <td className={TD}>
                <div className="flex flex-wrap items-center gap-1.5">
                  <SourceBadge scope={h.scope} ours={h.ours} />
                  {h.ours && <a href={hashHref("/policy")} className="rounded-sm text-xs underline outline-hidden focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring max-sm:py-3">Policy</a>}
                  {h.plugin && <span className="text-xs text-muted-foreground">{h.plugin}</span>}
                </div>
              </td>
              {!readOnly && <td className={TD}>{h.removable && <Button size="xs" variant="outline" disabled={busy} onClick={() => onAskRemove(h)} className={TAP}>Remove hook</Button>}</td>}
            </tr>
          ))}
        </tbody>
      </table>
    </Scroll>
  );
}

/** Hooks tab: fetches `/hooks` only. Remove always goes through a confirm and sends the etag of that hook's file. */
export function HooksTab({ project, readOnly }: { project: string | undefined; readOnly: boolean }) {
  const [tick, setTick] = useState(0);
  const reload = () => setTick((t) => t + 1);
  const [ask, setAsk] = useState<HookRow | null>(null);
  const state = useClaude<unknown>("/hooks", project, tick);
  const w = useClaudeWrite(reload);
  const view: HooksView | undefined = state.data === undefined ? undefined : normHooks(state.data);
  return (
    <div className="flex flex-col gap-3">
      <ClaudeNotice notice={w.notice} onClose={w.clear} onReload={reload} />
      <Async state={{ ...state, data: view }} what="hooks" reload={reload}>
        {(v) => !v.hooks.length ? <Empty>No hooks yet. Add a "hooks" entry to a settings file and it shows up here.</Empty> : (
          <>
            <HooksTable hooks={v.hooks} readOnly={readOnly} busy={w.pending !== null} onAskRemove={setAsk} />
            {v.hooks.some((h) => h.ours) && <p className="text-xs text-muted-foreground">{OURS_NOTE}.</p>}
          </>
        )}
      </Async>
      <p className="text-xs text-muted-foreground">{SCOPE_NOTE}</p>
      <ConfirmDialog
        open={ask !== null} title="Remove this hook?" destructive confirmLabel="Remove hook" busy={w.pending !== null}
        body={ask ? <>Removes <code className="break-all">{ask.event}</code> hook <code className="break-all">{ask.summary}</code> from {ask.scope} settings. A backup of the file is kept.</> : null}
        onCancel={() => setAsk(null)}
        onConfirm={() => { const h = ask; setAsk(null); if (h) void w.run("remove", async () => { await removeHook(project, h, view?.etags[h.scope] ?? "none"); }); }}
      />
    </div>
  );
}
