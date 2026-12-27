import { useEffect, useState, type ReactNode } from "react";
import { Lock, TriangleAlert } from "lucide-react";
import { NoticeBar } from "@/components/notice.bar.tsx";
import { PageHeader } from "@/components/page.header.tsx";
import { Panel } from "@/components/panel.tsx";
import { PolicyAuthority } from "@/components/policy.authority.tsx";
import { PolicySleep } from "@/components/policy.sleep.tsx";
import { PresetSection } from "@/components/preset.section.tsx";
import { ProtectionCard } from "@/components/protection.card.tsx";
import { ProtectionCells } from "@/components/protection.cells.tsx";
import { Button } from "@/components/ui/button.tsx";
import { useWriteMode } from "@/lib/agent.write.ts";
import { tryAgain } from "@/lib/error.copy.ts";
import { NAV_ICON } from "@/lib/icon.map.ts";
import type { PageProps } from "@/lib/page.props.ts";
import { usePolicy, usePolicyWrite } from "@/lib/policy.use.ts";
import type { Failure } from "@/lib/policy.write.ts";
import { usePresets, usePresetWrite } from "@/lib/presets.use.ts";
import { modeSaved } from "@/lib/protection.text.ts";
import type { PolicyMatrix } from "../../policy/policy.types.ts";
import { words } from "../../lang/lang.ts";

const SAY = words(
  {
    undo: "Undo", reload: "Reload", undone: "Undone · back as it was", title: "Protection", intro: "Pick what Claude does by itself and what it asks you first.",
    loading: "Loading…", failed: "Couldn't load the protection", again: tryAgain, retry: "Retry",
    separate: "Protection is separate from presets: switching presets never changes it.", logs: "See it in Activity", advanced: "Advanced", byHand: "Set by hand",
  },
  {
    undo: "Batalkan", reload: "Muat ulang", undone: "Dibatalkan · kembali seperti semula", title: "Protection", intro: "Pilih apa yang Claude lakukan sendiri dan apa yang ditanyakannya dulu kepada Anda.",
    loading: "Memuat…", failed: "Protection gagal dimuat", again: (why) => `${why.replace(/[.!\s]+$/, "")}. Coba lagi.`, retry: "Coba lagi",
    separate: "Protection terpisah dari preset: mengganti preset tidak pernah mengubahnya.", logs: "Lihat di Activity", advanced: "Lanjutan", byHand: "Diatur sendiri",
  },
);

const LOGS_HREF = "#/logs";
const FOCUS = "focus-ring";

/** "Done · Undo"; Undo goes once it is used or a newer change reached the page. */
export function UndoNotice({ text, canUndo, busy, onUndo, onClose }: { text: string; canUndo: boolean; busy: boolean; onUndo: () => void; onClose: () => void }) {
  return (
    <NoticeBar tone="success" onClose={onClose}>
      <span className="inline-flex flex-wrap items-center gap-2">
        {text}
        {canUndo && <Button size="xs" variant="outline" className="max-sm:min-h-11" disabled={busy} onClick={onUndo}>{SAY().undo}</Button>}
      </span>
    </NoticeBar>
  );
}

function FailureNotice({ failure, onClose, onReload }: { failure: Failure; onClose: () => void; onReload: () => void }) {
  return (
    <NoticeBar tone="danger" onClose={onClose}>
      {failure.text}
      {failure.reload && <Button size="xs" variant="outline" className="ml-2" onClick={() => { onClose(); onReload(); }}>{SAY().reload}</Button>}
    </NoticeBar>
  );
}

/** Protection: pick a preset and everything rare under Advanced; the log of what happened lives on the Logs page. `#/policy` is the address since 2.x. */
export function PolicyPage(props: PageProps & { /** Extra rows for the Advanced fold (Settings adds the answer window and Log detail). */ advancedExtra?: ReactNode }) {
  const { dataVersion, params } = props;
  const [retry, setRetry] = useState(0);
  const [note, setNote] = useState<string | null>(null);
  const tick = dataVersion + retry;
  const refetch = () => setRetry((n) => n + 1);
  const { data, error, loading } = usePolicy(tick);
  const presets = usePresets(tick);
  const write = usePolicyWrite(data, refetch);
  const preset = usePresetWrite(presets.data, refetch);
  const busy = write.busy || preset.busy;
  const writable = useWriteMode() === true;
  const advanced = params.get("view") === "advanced" || params.get("sleep") === "report";
  const target = data && advanced ? "advanced" : null;
  useEffect(() => { if (target) document.getElementById(target)?.scrollIntoView(); }, [target]);
  // Old `?view=what-happened` links: that log moved to the Logs page.
  const moved = params.get("view") === "what-happened";
  useEffect(() => { if (moved) location.hash = LOGS_HREF; }, [moved]);
  const done = (text: string) => { setNote(text); refetch(); };
  const cells = (next: PolicyMatrix, text: string) => { preset.close(); write.save({ overrides: next }, text, { overrides: data?.config?.overrides ?? {} }, t.undone); };
  const failed = error ?? presets.error;
  const t = SAY();

  return (
    <div className="flex flex-col gap-4">
      <PageHeader icon={NAV_ICON.policy} title={t.title} description={t.intro} />
      {preset.saved && <UndoNotice text={preset.saved.text} canUndo={preset.canUndo} busy={busy} onUndo={preset.undo} onClose={preset.close} />}
      {write.saved && <UndoNotice text={write.saved.text} canUndo={!write.saved.undone && write.canUndo} busy={busy} onUndo={write.undo} onClose={write.close} />}
      {note && <NoticeBar tone="success" onClose={() => setNote(null)}>{note}</NoticeBar>}
      {preset.failure && <FailureNotice failure={preset.failure} onClose={() => preset.setFailure(null)} onReload={refetch} />}
      {write.failure && <FailureNotice failure={write.failure} onClose={() => write.setFailure(null)} onReload={refetch} />}
      {(loading || presets.loading) && <p role="status" className="text-sm text-muted-foreground">{t.loading}</p>}
      {failed && !(data && presets.data) && (
        <Panel icon={TriangleAlert} title={t.failed}><p className="text-sm text-muted-foreground">{t.again(failed.message)}</p>
          <div><Button variant="outline" onClick={refetch}>{t.retry}</Button></div></Panel>
      )}
      {data && presets.data && <PresetSection data={presets.data} policy={data} writable={writable} busy={busy} error={preset.failure?.text ?? null}
        onChange={(c) => { write.close(); return preset.save(c); }} />}
      {data && (
        <section className="flex flex-col gap-2">
          <p className="text-sm text-muted-foreground">{t.separate}</p>
          <ProtectionCard policy={data} writable={writable} busy={busy}
            onChange={(mode) => { preset.close(); write.save({ protect: mode }, modeSaved(mode, false), { protect: data.protect }, modeSaved(data.protect, true)); }} />
        </section>
      )}
      <a className={`inline-flex min-h-11 items-center self-start text-sm underline underline-offset-4 lg:min-h-0 ${FOCUS}`} href={LOGS_HREF}>{t.logs}</a>
      {data && (
        <details id="advanced" key={String(advanced)} open={advanced} className="scroll-mt-16 rounded-lg bg-card">
          <summary className={`min-h-11 cursor-pointer px-4 py-3 text-[13px] font-medium text-muted-foreground ${FOCUS}`}>{t.advanced}</summary>
          <div className="flex flex-col gap-4 px-4 pb-4">
            <Panel icon={Lock} title={t.byHand}><ProtectionCells policy={data} writable={writable} busy={busy} onSave={cells} /></Panel>
            <PolicySleep policy={data} writable={writable} reportOpen={params.get("sleep") === "report"} onFailure={write.fail} onDone={done} />
            <PolicyAuthority readOnly={!writable} tick={tick} onDone={done} onFailure={write.fail} />
            {props.advancedExtra}
          </div>
        </details>
      )}
    </div>
  );
}
