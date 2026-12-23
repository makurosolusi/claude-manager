import { useId, useState } from "react";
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
const STALE_TEXT = "Policy changed since; reload";

/** Settings and cell preview of what Approve would write (a disclosure, closed by default). */
function Preview({ request }: { request: RequestView }) {
  const p = request.preview;
  if (request.previewError) return <p className="text-xs text-tone-danger-fg">Preview unavailable: {request.previewError}</p>;
  if (!p) return null;
  const lines = p.settings.filter((s) => s.op !== "keep");
  return (
    <details className="text-sm">
      <summary className="min-h-6 cursor-pointer rounded-sm text-xs text-muted-foreground outline-hidden focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring">Preview</summary>
      <ul className="mt-2 flex flex-col gap-1 font-mono text-xs">
        {p.cells.map((c) => <li key={`${c.row}.${c.capability}`} className="break-all">{c.row}.{c.capability}: {c.before} → {c.after}</li>)}
        {p.snapshotOnly ? <li className="font-sans text-muted-foreground">Snapshot only: no settings file changes.</li> : lines.map((s, i) => <li key={i} className="break-all">{s.op} {s.list ?? "settings"} {typeof s.value === "string" ? s.value : JSON.stringify(s.value)}</li>)}
      </ul>
    </details>
  );
}

/** "Allowed until 14:00 · Revoke now" after an Allow for 24 h; Revoke now removes the owner overlays that answer made. */
export function TemporaryLine({ temporary, readOnly }: { temporary: Temporary; readOnly?: boolean }) {
  const [revoked, setRevoked] = useState(false);
  const { busy, error, send } = useAnswer(() => false);
  const until = new Date(temporary.until).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", hour12: false });
  if (revoked) return <AnsweredLine text="Revoked" at={new Date().toISOString()} />;
  return (
    <div className="flex flex-wrap items-center gap-2">
      <AnsweredLine text={`Allowed until ${until}`} />
      {!readOnly && Date.parse(temporary.until) > Date.now() && <Button variant="outline" disabled={busy} className={BTN} onClick={() => send(() => revokeTemporary(temporary), () => setRevoked(true))}>Revoke now</Button>}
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
    if (stale || /answered/i.test(e.serverMessage)) setDone(stale ? { text: STALE_TEXT, stale: true } : { text: "Already answered" });
    return stale || /answered/i.test(e.serverMessage);
  });
  if (request.status !== "pending" && !done) {
    return request.temporary ? <TemporaryLine temporary={request.temporary} readOnly={ro} /> : <AnsweredLine text={`Policy request ${request.status}`} at={request.answeredAt} />;
  }
  if (gone && !done) return <AnsweredLine text={GONE_TEXT} />;
  if (done?.temporary) return <TemporaryLine temporary={done.temporary} readOnly={ro} />;
  if (done) {
    return (
      <div className="flex flex-wrap items-center gap-2">
        <AnsweredLine {...done} />
        {done.stale && <Button variant="outline" className={BTN} onClick={refreshInbox}>Reload</Button>}
      </div>
    );
  }
  const answer = (decision: "approve" | "temporary" | "deny") => send(() => answerPolicyRequest(request.id, decision, note.trim() || undefined), (res) => {
    const temporary = res.request.temporary;
    setDone({ text: decision === "deny" ? "Denied" : "Approved", at: new Date().toISOString(), temporary });
    onAnswered?.({ ...request, status: decision === "deny" ? "denied" : "approved", answer: decision, temporary });
  });
  const allAllow = request.changes.every((c) => c.decision === "allow");
  const risk = worstRisk(request.changes);
  const blocked = [request.blocked?.worker, request.blocked?.tool].filter(Boolean).join(" · ");
  return (
    <article id={needAnchor(`policy:${request.id}`)} aria-label="Policy change request" className="flex min-w-0 flex-col gap-3 rounded-lg border bg-card p-4">
      <header className="flex flex-wrap items-center gap-2">
        <ToneBadge tone={RISK_TONE[risk]} icon={ShieldAlert}>{risk} risk</ToneBadge>
        <h3 className="text-sm font-medium text-foreground">Change the policy?</h3>
        <span className="ml-auto text-xs text-muted-foreground"><RelativeTime iso={request.createdAt} /></span>
      </header>
      <ul className="flex flex-col gap-1">
        {request.changes.map((c) => (
          <li key={`${c.row}.${c.capability}`} className="font-mono text-sm break-all">{c.row}.{c.capability}: {c.before ?? "unknown"} → <strong>{c.decision}</strong></li>
        ))}
      </ul>
      {request.reasons.map((r, i) => <p key={i} className="text-sm text-muted-foreground break-words">{r}</p>)}
      {(request.count > 1 || blocked) && <p className="text-xs text-muted-foreground">{request.count > 1 ? `Blocked ${request.count} times` : "Blocked"}{blocked ? ` · ${blocked}` : ""}</p>}
      <Preview request={request} />
      {ro ? <ApprovalReadOnlyHint /> : (
        <>
          <label htmlFor={noteId} className="flex flex-col gap-1 text-xs text-muted-foreground">Note to the manager (optional)
            <Input id={noteId} value={note} maxLength={500} disabled={busy} className="max-sm:min-h-11" onChange={(e) => setNote(e.target.value)} />
          </label>
          <div className="flex flex-wrap gap-2">
            <Button disabled={busy} className={BTN} onClick={() => answer("approve")}>Approve</Button>
            {allAllow && <Button variant="outline" disabled={busy} className={BTN} onClick={() => answer("temporary")}>Allow for 24 h</Button>}
            <Button variant="outline" disabled={busy} className={BTN} onClick={() => answer("deny")}>Deny</Button>
          </div>
        </>
      )}
      {error && <p role="alert" className="text-xs text-tone-danger-fg">{error}</p>}
    </article>
  );
}
