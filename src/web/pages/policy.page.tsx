import { useEffect, useState } from "react";
import { NoticeBar } from "@/components/notice.bar.tsx";
import { PageHeader } from "@/components/page.header.tsx";
import { Panel } from "@/components/panel.tsx";
import { PolicyAuthority } from "@/components/policy.authority.tsx";
import { PolicyDecisions } from "@/components/policy.decisions.tsx";
import { PolicySleep } from "@/components/policy.sleep.tsx";
import { ProtectionCard } from "@/components/protection.card.tsx";
import { ProtectionCells } from "@/components/protection.cells.tsx";
import { WhatHappened } from "@/components/protection.notices.tsx";
import { Button } from "@/components/ui/button.tsx";
import { useWriteMode } from "@/lib/agent.write.ts";
import { tryAgain } from "@/lib/error.copy.ts";
import { NAV_ICON } from "@/lib/icon.map.ts";
import type { PageProps } from "@/lib/page.props.ts";
import { usePolicy, usePolicyWrite } from "@/lib/policy.use.ts";
import { modeSaved } from "@/lib/protection.text.ts";
import type { PolicyMatrix } from "../../policy/policy.types.ts";

const FOCUS = "outline-hidden focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring";

/** "Done · Undo"; Undo goes once it is used or a newer change reached the page. */
export function UndoNotice({ text, canUndo, busy, onUndo, onClose }: { text: string; canUndo: boolean; busy: boolean; onUndo: () => void; onClose: () => void }) {
  return (
    <NoticeBar tone="success" onClose={onClose}>
      <span className="inline-flex flex-wrap items-center gap-2">
        {text}
        {canUndo && <Button size="xs" variant="outline" disabled={busy} onClick={onUndo}>Undo</Button>}
      </span>
    </NoticeBar>
  );
}

/** Protection: one choice, what happened, and everything rare under Advanced. `#/policy` is the address since 2.x. */
export function PolicyPage(props: PageProps) {
  const { dataVersion, params } = props;
  const [retry, setRetry] = useState(0);
  const [note, setNote] = useState<string | null>(null);
  const tick = dataVersion + retry;
  const refetch = () => setRetry((n) => n + 1);
  const { data, error, loading } = usePolicy(tick);
  const write = usePolicyWrite(data, refetch);
  const writable = useWriteMode() === true;
  const advanced = params.get("view") === "advanced" || params.get("sleep") === "report";
  const happened = params.get("view") === "what-happened";
  const target = !data ? null : advanced ? "advanced" : happened ? "what-happened" : null;
  useEffect(() => { if (target) document.getElementById(target)?.scrollIntoView(); }, [target]);
  const done = (text: string) => { setNote(text); refetch(); };
  const cells = (next: PolicyMatrix, text: string) => write.save({ overrides: next }, text, { overrides: data?.config?.overrides ?? {} }, "Undone · back as it was");

  return (
    <div className="flex flex-col gap-4">
      <PageHeader icon={NAV_ICON.policy} title="Protection" description="Off by default: your agents just work. Turn it on if you want to be asked first." />
      {write.saved && <UndoNotice text={write.saved.text} canUndo={!write.saved.undone && write.canUndo} busy={write.busy} onUndo={write.undo} onClose={write.close} />}
      {note && <NoticeBar tone="success" onClose={() => setNote(null)}>{note}</NoticeBar>}
      {write.failure && (
        <NoticeBar tone="danger" onClose={() => write.setFailure(null)}>
          {write.failure.text}
          {write.failure.reload && <Button size="xs" variant="outline" className="ml-2" onClick={() => { write.setFailure(null); refetch(); }}>Reload</Button>}
        </NoticeBar>
      )}
      {loading && <p role="status" className="text-sm text-muted-foreground">Loading…</p>}
      {error && !data && (
        <Panel title="Couldn't load the protection"><p className="text-sm text-muted-foreground">{tryAgain(error.message)}</p>
          <div><Button variant="outline" onClick={refetch}>Retry</Button></div></Panel>
      )}
      {data && <ProtectionCard policy={data} writable={writable} busy={write.busy}
        onChange={(mode) => write.save({ protect: mode }, modeSaved(mode, false), { protect: data.protect }, modeSaved(data.protect, true))} />}
      <div id="what-happened" className="scroll-mt-16"><WhatHappened {...props} /></div>
      {data && (
        <details id="advanced" key={String(advanced)} open={advanced} className="scroll-mt-16 rounded-lg border bg-card">
          <summary className={`min-h-11 cursor-pointer px-4 py-3 text-[13px] font-medium text-muted-foreground ${FOCUS}`}>Advanced</summary>
          <div className="flex flex-col gap-4 px-4 pb-4">
            <Panel title="Set by hand"><ProtectionCells policy={data} writable={writable} busy={write.busy} onSave={cells} /></Panel>
            <PolicySleep policy={data} writable={writable} reportOpen={params.get("sleep") === "report"} onFailure={write.fail} onDone={done} />
            <PolicyAuthority readOnly={!writable} tick={tick} onDone={done} onFailure={write.fail} />
            <PolicyDecisions tick={tick} />
          </div>
        </details>
      )}
    </div>
  );
}
