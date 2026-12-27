import { useState } from "react";
import { Info, ShieldCheck, Timer } from "lucide-react";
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
import { capVerb } from "@/lib/protection.text.ts";
import type { Overlay } from "../../policy/policy.overlays.ts";
import type { DelegationConfig } from "../../policy/policy.types.ts";
import { words } from "../../lang/lang.ts";

const SAY = words(
  {
    title: "What managers may grant", header: "Managers can give their helpers these permissions for a while, without asking you.",
    overlaysNote: "Each one lets an agent do one thing without asking you, until it ends. A Block you set is never lifted.",
    policyOff: "Only matters while protection is on.", undone: "Undone · what managers may grant is back as it was", saved: "Saved", undo: "Undo",
    temporary: "Temporary permissions", grantsToday: "Grants today",
    revoked: (row: string, verb: string) => `Revoked: ${row} may no longer ${verb} without asking.`,
    revokeTitle: "Revoke all temporary permissions?", revokeAll: "Revoke all",
    revokeBody: (n: number) => `All ${n} temporary permissions end now, including the ones from sleep mode. What each agent may do stays as you set it.`,
    revokedAll: "Revoked all temporary permissions.",
  },
  {
    title: "Yang boleh diizinkan manager", header: "Manager bisa memberi helper-nya izin ini untuk sementara, tanpa bertanya kepada Anda.",
    overlaysNote: "Masing-masing membolehkan satu agent melakukan satu hal tanpa bertanya kepada Anda, sampai izinnya berakhir. Blokir yang Anda pasang tidak pernah dibuka.",
    policyOff: "Hanya berpengaruh saat perlindungan menyala.", undone: "Dibatalkan · yang boleh diizinkan manager kembali seperti semula", saved: "Tersimpan", undo: "Batalkan",
    temporary: "Izin sementara", grantsToday: "Izin hari ini",
    revoked: (row, verb) => `Dicabut: ${row} tidak boleh lagi ${verb} tanpa bertanya.`,
    revokeTitle: "Cabut semua izin sementara?", revokeAll: "Cabut semua",
    revokeBody: (n) => `Semua ${n} izin sementara berakhir sekarang, termasuk yang dari mode tidur. Yang boleh dilakukan tiap agent tetap seperti yang Anda atur.`,
    revokedAll: "Semua izin sementara sudah dicabut.",
  },
);
export const AUTHORITY_TITLE = SAY("en").title;
export const AUTHORITY_HEADER = SAY("en").header;
export const POLICY_OFF_NOTE = SAY("en").policyOff;

/** The patch that puts a saved delegation back exactly as it was. */
export const undoPatch = (prev: DelegationConfig): DelegationPatch => ({ caps: [...prev.caps], maxTtlMin: prev.maxTtlMin });

/** "Saved · Undo" (8 s, polite); after Undo it only says the settings are back, and after a newer change Undo is gone. */
export function SavedNotice({ undone, canUndo: undo = true, busy, onUndo, onClose }: { undone: boolean; canUndo?: boolean; busy: boolean; onUndo: () => void; onClose: () => void }) {
  const t = SAY();
  return (
    <NoticeBar tone="success" onClose={onClose}>
      <span className="inline-flex flex-wrap items-center gap-2">
        {undone ? t.undone : t.saved}
        {!undone && undo && <Button size="xs" variant="outline" className="max-sm:min-h-11" disabled={busy} onClick={onUndo}>{t.undo}</Button>}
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
  const t = SAY();
  return (
    <>
      <p className="text-sm">{t.header}</p>
      {!data.policyEnabled && <p className="text-xs text-muted-foreground">{t.policyOff}</p>}
      <ScopeEditor delegation={data.delegation} readOnly={readOnly} busy={busy} onSave={onSave} />
      <h3 className="flex items-center gap-1.5 text-xs font-medium text-muted-foreground">
        <Timer aria-hidden className="size-3.5 shrink-0" />
        {t.temporary}
        <Tooltip focusable className="outline-hidden focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring" content={todayLine(data.today)}><Info aria-label={t.grantsToday} className="size-3.5" /></Tooltip>
      </h3>
      <p className="text-xs text-muted-foreground">{t.overlaysNote}</p>
      <TemporaryList overlays={data.overlays} readOnly={readOnly} busy={busy} onRevoke={onRevoke} onRevokeAll={onRevokeAll} />
    </>
  );
}

/** Advanced on the Protection page: what managers may grant, and every temporary permission now in effect. */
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
  const t = SAY();
  return (
    <Panel icon={ShieldCheck} title={t.title}>
      {saved && <SavedNotice undone={saved.undone} canUndo={canUndo(pin, data.etag)} busy={busy} onClose={() => setSaved(null)} onUndo={() => { if (pin) void save(undoPatch(saved.prev), data.delegation, pin.etag, true); }} />}
      <AuthorityBody data={data} readOnly={readOnly} busy={busy}
        onSave={(p) => void save(p, data.delegation, writeTag(pin, data.etag), false)}
        onRevoke={(o) => run(() => revokeOverlay(o), t.revoked(o.row, capVerb(o.cap)))} onRevokeAll={() => setConfirmAll(true)} />
      <ConfirmDialog open={confirmAll} busy={busy} destructive title={t.revokeTitle} confirmLabel={t.revokeAll}
        body={t.revokeBody(data.overlays.length)}
        onConfirm={() => run(revokeAllOverlays, t.revokedAll)} onCancel={() => setConfirmAll(false)} />
    </Panel>
  );
}
