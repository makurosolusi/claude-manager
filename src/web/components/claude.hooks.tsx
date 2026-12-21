import { useState } from "react";
import type { HookRow } from "../../server/claude.types.ts";
import { ConfirmDialog } from "@/components/confirm.dialog.tsx";
import { Async, ClaudeNotice, Empty } from "@/components/claude.ui.tsx";
import { filterHooks, hookCount, hookSummary, HooksList, NO_MATCHES } from "@/components/claude.hooks.group.tsx";
import { ClaudeListToolbar } from "@/components/claude.list.toolbar.tsx";
import { normHooks, removeHook, useClaude, useClaudeWrite, type HooksView } from "@/lib/claude.api.ts";

export const SCOPE_NOTE = "Hooks that come with plugins, skills or agents are not listed here yet.";

/** Hooks tab: fetches `/hooks` only. Remove always goes through a confirm and sends the etag of that hook's file. */
export function HooksTab({ project, readOnly, q = "" }: { project: string | undefined; readOnly: boolean; q?: string }) {
  const [tick, setTick] = useState(0);
  const reload = () => setTick((t) => t + 1);
  const [ask, setAsk] = useState<HookRow | null>(null);
  const state = useClaude<unknown>("/hooks", project, tick);
  const w = useClaudeWrite(reload);
  const view: HooksView | undefined = state.data === undefined ? undefined : normHooks(state.data);
  return (
    <div className="flex flex-col gap-3">
      <ClaudeNotice notice={w.notice} onClose={w.clear} onReload={reload} />
      <ClaudeListToolbar tab="hooks" project={project} q={q} placeholder="Search hooks" />
      <Async state={{ ...state, data: view }} what="hooks" reload={reload}>
        {(v) => {
          const shown = filterHooks(v.hooks, q);
          if (!v.hooks.length) return <Empty>No hooks yet. Hooks run your own scripts at set moments, such as before each tool. Ones you add to a Claude settings file show up here.</Empty>;
          return shown.length ? (
            <>
              <p className="text-xs text-muted-foreground">{hookCount(v.hooks.length)} in your settings files</p>
              <HooksList hooks={shown} readOnly={readOnly} busy={w.pending !== null} onAskRemove={setAsk} />
            </>
          ) : <Empty>{NO_MATCHES}</Empty>;
        }}
      </Async>
      <p className="text-xs text-muted-foreground">{SCOPE_NOTE}</p>
      <ConfirmDialog
        open={ask !== null} title="Remove this hook?" destructive confirmLabel="Remove hook" busy={w.pending !== null}
        body={ask ? <>Stops “{hookSummary(ask)}” by removing it from your {ask.scope} settings. A backup of the file is kept.</> : null}
        onCancel={() => setAsk(null)}
        onConfirm={() => { const h = ask; setAsk(null); if (h) void w.run("remove", async () => { await removeHook(project, h, view?.etags[h.scope] ?? "none"); }); }}
      />
    </div>
  );
}
