import { useState } from "react";
import type { ClaudeScope, HookRow } from "../../server/claude.types.ts";
import { ConfirmDialog } from "@/components/confirm.dialog.tsx";
import { Async, ClaudeNotice, Empty } from "@/components/claude.ui.tsx";
import { filterHooks, hookCount, hookSummary, HooksList } from "@/components/claude.hooks.group.tsx";
import { HOOK_SAY } from "@/lib/claude.extras.words.ts";
import { ClaudeListToolbar } from "@/components/claude.list.toolbar.tsx";
import { normHooks, removeHook, useClaude, useClaudeWrite, type HooksView } from "@/lib/claude.api.ts";

export const SCOPE_NOTE = HOOK_SAY("en").scopeNote;

/** Hooks tab: fetches `/hooks` only. Remove always goes through a confirm and sends the etag of that hook's file. */
export function HooksTab({ project, readOnly, q = "" }: { project: string | undefined; readOnly: boolean; q?: string }) {
  const [tick, setTick] = useState(0);
  const reload = () => setTick((t) => t + 1);
  const [ask, setAsk] = useState<HookRow | null>(null);
  const state = useClaude<unknown>("/hooks", project, tick);
  const w = useClaudeWrite(reload);
  const view: HooksView | undefined = state.data === undefined ? undefined : normHooks(state.data);
  const t = HOOK_SAY();
  return (
    <div className="flex flex-col gap-3">
      <ClaudeNotice notice={w.notice} onClose={w.clear} onReload={reload} />
      <ClaudeListToolbar tab="hooks" project={project} q={q} placeholder={t.search} />
      <Async state={{ ...state, data: view }} what={t.what} reload={reload}>
        {(v) => {
          const shown = filterHooks(v.hooks, q);
          if (!v.hooks.length) return <Empty>{t.empty}</Empty>;
          return shown.length ? (
            <>
              <p className="text-xs text-muted-foreground">{t.inFiles(hookCount(v.hooks.length))}</p>
              <HooksList hooks={shown} readOnly={readOnly} busy={w.pending !== null} onAskRemove={setAsk} />
            </>
          ) : <Empty>{t.noMatches}</Empty>;
        }}
      </Async>
      <p className="text-xs text-muted-foreground">{t.scopeNote}</p>
      <ConfirmDialog
        open={ask !== null} title={t.removeTitle} destructive confirmLabel={t.removeConfirm} busy={w.pending !== null}
        body={ask ? t.removeBody(hookSummary(ask), ask.scope as ClaudeScope) : null}
        onCancel={() => setAsk(null)}
        onConfirm={() => { const h = ask; setAsk(null); if (h) void w.run("remove", async () => { await removeHook(project, h, view?.etags[h.scope] ?? "none"); }); }}
      />
    </div>
  );
}
