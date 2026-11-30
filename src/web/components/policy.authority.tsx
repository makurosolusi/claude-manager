import { useState } from "react";
import { Info } from "lucide-react";
import { ConfirmDialog } from "@/components/confirm.dialog.tsx";
import { NoticeBar } from "@/components/notice.bar.tsx";
import { Panel } from "@/components/panel.tsx";
import { TemporaryList } from "@/components/policy.authority.overlays.tsx";
import { ScopeEditor } from "@/components/policy.authority.scope.tsx";
import { Button } from "@/components/ui/button.tsx";
import { Tooltip } from "@/components/ui/tooltip.tsx";
import { useApi } from "@/lib/api.client.ts";
import { AUTHORITY_PATH, type AuthorityResponse, type DelegationPatch, revokeAllOverlays, revokeOverlay, saveDelegation, todayLine } from "@/lib/authority.client.ts";
import { canUndo, type SavePin, writeTag } from "@/lib/etag.pin.ts";
import { CAP_VERB } from "@/lib/policy.matrix.ts";
import type { Overlay } from "../../policy/policy.overlays.ts";
import type { DelegationConfig } from "../../policy/policy.types.ts";

export const AUTHORITY_TITLE = "What managers may grant";
export const AUTHORITY_HEADER = "Managers can give their workers these permissions for a while, without asking you.";
export const OVERLAYS_NOTE = "Each one lets an agent do one thing without asking you, until it ends. A Block you set is never lifted.";
export const POLICY_OFF_NOTE = "Turn the policy on for this to apply.";

/** The patch that puts a saved delegation back exactly as it was. */
export const undoPatch = (prev: DelegationConfig): DelegationPatch => ({ caps: [...prev.caps], maxTtlMin: prev.maxTtlMin });

/** "Saved · Undo" (8 s, polite); after Undo it only says the settings are back, and after a newer change Undo is gone. */
export function SavedNotice({ undone, canUndo: undo = true, busy, onUndo, onClose }: { undone: boolean; canUndo?: boolean; busy: boolean; onUndo: () => void; onClose: () => void }) {
  return (
    <NoticeBar tone="success" onClose={onClose}>
      <span className="inline-flex flex-wrap items-center gap-2">
        {undone ? "Undone · what managers may grant is back as it was" : "Saved"}
        {!undone && undo && <Button size="xs" variant="outline" className="max-sm:min-h-11" disabled={busy} onClick={onUndo}>Undo</Button>}
      </span>
    </NoticeBar>
  );
}

interface Props { readOnly: boolean; tick: number; onDone: (text: string) => void; onFailure: (e: unknown) => void }

/** The data-free body of the card, so tests can render it. */
export function AuthorityBody({ data, readOnly, busy, onSave, onRevoke, onRevokeAll }: {
  data: AuthorityResponse; readOnly: boolean; busy: boolean; onSave: (p: DelegationPatch) => void;
  onRevoke: (o: Overlay) => void; onRevokeAll: () => void;
}) {
  return (
    <>
      <p className="text-sm">{AUTHORITY_HEADER}</p>
      {!data.policyEnabled && <p className="text-xs text-muted-foreground">{POLICY_OFF_NOTE}</p>}
      <ScopeEditor delegation={data.delegation} readOnly={readOnly} busy={busy} onSave={onSave} />
      <h3 className="flex items-center gap-1.5 text-xs font-medium text-muted-foreground">
        Temporary permissions
        <Tooltip focusable className="outline-hidden focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring" content={todayLine(data.today)}><Info aria-label="Grants today" className="size-3.5" /></Tooltip>
      </h3>
      <p className="text-xs text-muted-foreground">{OVERLAYS_NOTE}</p>
      <TemporaryList overlays={data.overlays} readOnly={readOnly} busy={busy} onRevoke={onRevoke} onRevokeAll={onRevokeAll} />
    </>
  );
}

/** Policy page card: what managers may grant, and every temporary permission now in effect. Shown even when the policy is off. */
export function PolicyAuthority({ readOnly, tick, onDone, onFailure }: Props) {
  const [reload, setReload] = useState(0);
  const [busy, setBusy] = useState(false);
  const [confirmAll, setConfirmAll] = useState(false);
  const [saved, setSaved] = useState<{ prev: DelegationConfig; undone: boolean } | null>(null);
  const [pin, setPin] = useState<SavePin | null>(null);
  const { data } = useApi<AuthorityResponse>(AUTHORITY_PATH, {}, tick + reload);
  if (!data) return null;
  const run = async (work: () => Promise<unknown>, done: string) => {
    setBusy(true);
    try {
      await work();
      setConfirmAll(false);
      onDone(done);
      setReload((n) => n + 1);
    } catch (e) {
      onFailure(e);
    } finally {
      setBusy(false);
    }
  };
  const save = async (patch: DelegationPatch, prev: DelegationConfig, etag: string, undone: boolean) => {
    setBusy(true);
    try {
      const res = await saveDelegation(patch, etag);
      setPin({ etag: res.etag, page: data.etag });
      setSaved({ prev, undone });
      setReload((n) => n + 1);
    } catch (e) {
      onFailure(e);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Panel title={AUTHORITY_TITLE}>
      {saved && <SavedNotice undone={saved.undone} canUndo={canUndo(pin, data.etag)} busy={busy} onClose={() => setSaved(null)} onUndo={() => { if (pin) void save(undoPatch(saved.prev), data.delegation, pin.etag, true); }} />}
      <AuthorityBody data={data} readOnly={readOnly} busy={busy}
        onSave={(p) => void save(p, data.delegation, writeTag(pin, data.etag), false)}
        onRevoke={(o) => run(() => revokeOverlay(o), `Revoked: ${o.row} may no longer ${CAP_VERB[o.cap]} without asking.`)} onRevokeAll={() => setConfirmAll(true)} />
      <ConfirmDialog open={confirmAll} busy={busy} destructive title="Revoke all temporary permissions?" confirmLabel="Revoke all"
        body={`All ${data.overlays.length} temporary permissions end now, including the ones from sleep mode. What each agent may do stays as you set it.`}
        onConfirm={() => run(revokeAllOverlays, "Revoked all temporary permissions.")} onCancel={() => setConfirmAll(false)} />
    </Panel>
  );
}
