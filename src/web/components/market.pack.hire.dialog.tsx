import { useEffect, useState } from "react";
import { Modal } from "@/components/managers.dialog.tsx";
import { NoticeBar } from "@/components/notice.bar.tsx";
import { PlanBody } from "@/components/market.pack.plan.tsx";
import { Button } from "@/components/ui/button.tsx";
import type { PackHirePlanView } from "../../server/market.types.ts";
import { toFailure } from "@/lib/agent.write.ts";
import { hirePack, previewPackHire, suggestedDivisionId } from "@/lib/market.packs.ts";

export interface PackTarget { market: string; id: string; name: string }
export interface PackHired { divisionId: string; name: string; hired: number; reused: number; warning: string | null }

interface Props { target: PackTarget | null; etag: string; onClose: () => void; onHired: (h: PackHired) => void; onReload: () => void }

/** Hire a division pack: dry run first (plan, editable division id), then one all-or-nothing hire. */
export function PackHireDialog({ target, etag, onClose, onHired, onReload }: Props) {
  return (
    <Modal open={!!target} title={`Hire ${target?.name ?? "division"}?`} onClose={onClose} wide>
      {target && <PackHireForm target={target} etag={etag} onClose={onClose} onHired={onHired} onReload={onReload} />}
    </Modal>
  );
}

/** Body of the dialog (mounted only while open, so each opening starts from a fresh dry run). */
export function PackHireForm({ target, etag, onClose, onHired, onReload }: Omit<Props, "target"> & { target: PackTarget }) {
  const [plan, setPlan] = useState<PackHirePlanView | null>(null);
  const [divisionId, setDivisionId] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [checking, setChecking] = useState(true);

  // The dry run: the plan carries the division id the server would use, which pre-fills the field.
  const check = async () => {
    try {
      const p = await previewPackHire(target.market, target.id, "", etag);
      setPlan(p);
      setDivisionId(p.divisionId);
      setError(null);
    } catch (err) {
      setError(toFailure(err).text);
    } finally {
      setChecking(false);
    }
  };
  useEffect(() => { void check(); }, []);

  async function confirm() {
    if (!plan) return;
    setBusy(true);
    setError(null);
    try {
      const r = await hirePack(target.market, target.id, plan.pack.version, divisionId.trim(), etag);
      onHired({ divisionId: r.divisionId, name: plan.pack.name, hired: r.hired.length, reused: r.reused.length, warning: r.warning });
      onReload();
      onClose();
    } catch (err) {
      const f = toFailure(err);
      const free = suggestedDivisionId(err);
      if (free) setDivisionId(free);
      setError(free ? `${f.text} Use the suggested id or pick another.` : f.text);
      if (f.reload) onReload();
    } finally {
      setBusy(false);
    }
  }

  return (
    <form className="flex flex-col gap-4 text-sm" onSubmit={(e) => { e.preventDefault(); void confirm(); }}>
      {checking && !plan && <p role="status" className="text-muted-foreground">Checking the pack…</p>}
      {plan && <PlanBody plan={plan} divisionId={divisionId} onDivisionId={setDivisionId} disabled={busy} />}
      {error && <p role="alert" className="text-tone-danger-fg">{error}</p>}
      <div className="flex justify-end gap-2">
        <Button type="button" variant="outline" className="max-sm:min-h-11" disabled={busy} onClick={onClose}>Cancel</Button>
        <Button type="submit" className="max-sm:min-h-11" disabled={!plan || busy || checking || !divisionId.trim()}>{busy ? "Hiring…" : "Hire division"}</Button>
      </div>
    </form>
  );
}

const TOAST_MS = 12_000;

/** Floating success toast after a pack hire, linking to the new division. */
export function PackHiredNotice({ hired, onClose }: { hired: PackHired | null; onClose: () => void }) {
  if (!hired) return null;
  return (
    <div className="fixed inset-x-4 bottom-4 z-50 sm:left-auto sm:w-96 [&>div]:bg-card [&>div]:shadow-lg">
      <NoticeBar tone={hired.warning ? "warning" : "success"} onClose={onClose} autoDismissMs={TOAST_MS}>
        <p className="font-medium">Hired {hired.name}: {hired.hired} new, {hired.reused} reused</p>
        {hired.warning && <p className="text-xs">{hired.warning}</p>}
        <a className="mt-1 inline-flex min-h-9 items-center underline underline-offset-2 max-sm:min-h-11" href={`#/divisions/${encodeURIComponent(hired.divisionId)}`}>Open division</a>
      </NoticeBar>
    </div>
  );
}
