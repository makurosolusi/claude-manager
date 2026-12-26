import { useId, useState } from "react";
import { words } from "../../lang/lang.ts";
import { fmtInt } from "@/lib/format.ts";
import { ShieldAlert } from "lucide-react";
import { AnsweredLine, BTN, ApprovalReadOnlyHint, GONE_TEXT, useAnswer } from "@/components/approval.parts.tsx";
import { RelativeTime } from "@/components/relative.time.tsx";
import { ToneBadge } from "@/components/tone.badge.tsx";
import { Button } from "@/components/ui/button.tsx";
import { Input } from "@/components/ui/input.tsx";
import { useWriteMode } from "@/lib/agent.write.ts";
import { worstRisk, type Risk } from "@/lib/approval.summary.ts";
import type { ToneKey } from "@/lib/color.tokens.ts";
import { revokeTemporary } from "@/lib/authority.client.ts";
import { answerPolicyRequest, ManagersApiError } from "@/lib/managers.client.ts";
import { needAnchor } from "@/lib/needs.jump.ts";
import { refreshInbox } from "@/lib/use.managers.ts";
import type { RequestView } from "../../server/policy.requests.api.ts";

interface Props {
  request: RequestView;
  deviceNames: Record<string, string>;
  onAnswered?: (r: RequestView) => void;
  readOnly?: boolean;
  /** The request left the pending list without an answer from this card. */
  gone?: boolean;
}

type Temporary = NonNullable<RequestView["temporary"]>;
const RISK_TONE: Record<Risk, ToneKey> = { low: "neutral", medium: "warning", high: "danger" };
const SAY = words(
  {
    stale: "Policy changed since; reload", unavailable: (why: string) => `Preview unavailable: ${why}`, preview: "Preview", snapshot: "Snapshot only: no settings file changes.",
    revoked: "Revoked", until: (time: string) => `Allowed until ${time}`, revoke: "Revoke now", answered: "Already answered", status: (status: string) => `Policy request ${status}`,
    reload: "Reload", approved: "Approved", denied: "Denied", region: "Policy change request", risk: { low: "low risk", medium: "medium risk", high: "high risk" },
    change: "Change the policy?", unknown: "unknown", blocked: (count: number) => (count > 1 ? `Blocked ${count} times` : "Blocked"),
    note: "Note to the manager (optional)", approve: "Approve", day: "Allow for 24 h", deny: "Deny",
  },
  {
    stale: "Aturan sudah berubah; muat ulang", unavailable: (why) => `Preview tidak tersedia: ${why}`, preview: "Preview", snapshot: "Hanya cuplikan: tidak ada perubahan file pengaturan.",
    revoked: "Sudah dicabut", until: (time) => `Diizinkan sampai ${time}`, revoke: "Cabut sekarang", answered: "Sudah dijawab", status: (status) => `Permintaan perubahan aturan: ${status}`,
    reload: "Muat ulang", approved: "Disetujui", denied: "Ditolak", region: "Permintaan perubahan aturan", risk: { low: "risiko rendah", medium: "risiko sedang", high: "risiko tinggi" },
    change: "Ubah aturan?", unknown: "tidak diketahui", blocked: (count) => (count > 1 ? `Diblokir ${fmtInt(count)} kali` : "Diblokir"),
    note: "Catatan untuk manager (opsional)", approve: "Setujui", day: "Izinkan selama 24 jam", deny: "Tolak",
  },
);

/** Settings and cell preview of what Approve would write (a disclosure, closed by default). */
function Preview({ request }: { request: RequestView }) {
  const p = request.preview;
  if (request.previewError) return <p className="text-xs text-tone-danger-fg">{SAY().unavailable(request.previewError)}</p>;
  if (!p) return null;
  const lines = p.settings.filter((s) => s.op !== "keep");
  return (
    <details className="text-sm">
      <summary className="min-h-6 cursor-pointer rounded-sm text-xs text-muted-foreground outline-hidden focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring">{SAY().preview}</summary>
      <ul className="mt-2 flex flex-col gap-1 font-mono text-xs">
        {p.cells.map((c) => <li key={`${c.row}.${c.capability}`} className="break-all">{c.row}.{c.capability}: {c.before} → {c.after}</li>)}
        {p.snapshotOnly ? <li className="font-sans text-muted-foreground">{SAY().snapshot}</li> : lines.map((s, i) => <li key={i} className="break-all">{s.op} {s.list ?? "settings"} {typeof s.value === "string" ? s.value : JSON.stringify(s.value)}</li>)}
      </ul>
    </details>
  );
}

/** "Allowed until 14:00 · Revoke now" after an Allow for 24 h; Revoke now removes the owner overlays that answer made. */
export function TemporaryLine({ temporary, readOnly }: { temporary: Temporary; readOnly?: boolean }) {
  const [revoked, setRevoked] = useState(false);
  const { busy, error, send } = useAnswer(() => false);
  const until = new Date(temporary.until).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", hour12: false });
  const t = SAY();
  if (revoked) return <AnsweredLine text={t.revoked} at={new Date().toISOString()} />;
  return (
    <div className="flex flex-wrap items-center gap-2">
      <AnsweredLine text={t.until(until)} />
      {!readOnly && Date.parse(temporary.until) > Date.now() && <Button variant="outline" disabled={busy} className={BTN} onClick={() => send(() => revokeTemporary(temporary), () => setRevoked(true))}>{t.revoke}</Button>}
      {error && <p role="alert" className="text-xs text-tone-danger-fg">{error}</p>}
    </div>
  );
}

/** A pending policy change request: before → after with risk, reasons, blocked count, preview, Approve / Deny with an optional note. */
export function PolicyRequestCard({ request, onAnswered, readOnly, gone = false }: Props) {
  const noteId = useId();
  const mode = useWriteMode();
  const ro = readOnly ?? mode === false;
  const [note, setNote] = useState("");
  const [done, setDone] = useState<{ text: string; at?: string; stale?: boolean; temporary?: Temporary } | null>(null);
  const { busy, error, send } = useAnswer((e: ManagersApiError) => {
    const stale = /changed/i.test(e.serverMessage);
    if (stale || /answered/i.test(e.serverMessage)) setDone(stale ? { text: SAY().stale, stale: true } : { text: SAY().answered });
    return stale || /answered/i.test(e.serverMessage);
  });
  const t = SAY();
  if (request.status !== "pending" && !done) {
    return request.temporary ? <TemporaryLine temporary={request.temporary} readOnly={ro} /> : <AnsweredLine text={t.status(request.status)} at={request.answeredAt} />;
  }
  if (gone && !done) return <AnsweredLine text={GONE_TEXT} />;
  if (done?.temporary) return <TemporaryLine temporary={done.temporary} readOnly={ro} />;
  if (done) {
    return (
      <div className="flex flex-wrap items-center gap-2">
        <AnsweredLine {...done} />
        {done.stale && <Button variant="outline" className={BTN} onClick={refreshInbox}>{t.reload}</Button>}
      </div>
    );
  }
  const answer = (decision: "approve" | "temporary" | "deny") => send(() => answerPolicyRequest(request.id, decision, note.trim() || undefined), (res) => {
    const temporary = res.request.temporary;
    setDone({ text: decision === "deny" ? t.denied : t.approved,at: new Date().toISOString(), temporary });
    onAnswered?.({ ...request, status: decision === "deny" ? "denied" : "approved", answer: decision, temporary });
  });
  const allAllow = request.changes.every((c) => c.decision === "allow");
  const risk = worstRisk(request.changes);
  const blocked = [request.blocked?.worker, request.blocked?.tool].filter(Boolean).join(" · ");
  return (
    <article id={needAnchor(`policy:${request.id}`)} aria-label={t.region}className="flex min-w-0 flex-col gap-3 rounded-lg border bg-card p-4">
      <header className="flex flex-wrap items-center gap-2">
        <ToneBadge tone={RISK_TONE[risk]} icon={ShieldAlert}>{t.risk[risk]}</ToneBadge>
        <h3 className="text-sm font-medium text-foreground">{t.change}</h3>
        <span className="ml-auto text-xs text-muted-foreground"><RelativeTime iso={request.createdAt} clock /></span>
      </header>
      <ul className="flex flex-col gap-1">
        {request.changes.map((c) => (
          <li key={`${c.row}.${c.capability}`} className="font-mono text-sm break-all">{c.row}.{c.capability}: {c.before ?? t.unknown} → <strong>{c.decision}</strong></li>
        ))}
      </ul>
      {request.reasons.map((r, i) => <p key={i} className="text-sm text-muted-foreground break-words">{r}</p>)}
      {(request.count > 1 || blocked) && <p className="text-xs text-muted-foreground">{t.blocked(request.count)}{blocked ? ` · ${blocked}` : ""}</p>}
      <Preview request={request} />
      {ro ? <ApprovalReadOnlyHint /> : (
        <>
          <label htmlFor={noteId} className="flex flex-col gap-1 text-xs text-muted-foreground">{t.note}
            <Input id={noteId} value={note} maxLength={500} disabled={busy} className="max-sm:min-h-11" onChange={(e) => setNote(e.target.value)} />
          </label>
          <div className="flex flex-wrap gap-2">
            <Button disabled={busy} className={BTN} onClick={() => answer("approve")}>{t.approve}</Button>
            {allAllow && <Button variant="outline" disabled={busy} className={BTN} onClick={() => answer("temporary")}>{t.day}</Button>}
            <Button variant="outline" disabled={busy} className={BTN} onClick={() => answer("deny")}>{t.deny}</Button>
          </div>
        </>
      )}
      {error && <p role="alert" className="text-xs text-tone-danger-fg">{error}</p>}
    </article>
  );
}
