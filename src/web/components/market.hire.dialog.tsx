import { useState } from "react";
import { ArrowUpCircle, Flame, UserPlus } from "lucide-react";
import type { MarketHirePreview } from "../../market/market.hire.ts";
import type { UpdateAction, UpdatePreview } from "../../market/market.update.ts";
import { HirePreviewBody } from "@/components/agent.hire.dialog.tsx";
import { ConfirmDialog } from "@/components/confirm.dialog.tsx";
import { Button } from "@/components/ui/button.tsx";
import type { Notice } from "@/lib/agent.write.ts";
import { toFailure } from "@/lib/agent.write.ts";
import { sendJson } from "@/lib/api.write.ts";
import { diffLines } from "@/lib/line.diff.ts";
import { MARKET_API } from "@/lib/market.view.ts";

/** What hiring from a market copies, with the market's own facts and the standing warning. */
export function MarketHireBody({ preview: p }: { preview: MarketHirePreview }) {
  return (
    <div className="flex flex-col gap-3">
      <p className="text-foreground"><strong className="font-semibold">Agents run with your tools. Review before hiring.</strong> {p.market.id} v{p.market.version} from {p.market.name}, signature checked.</p>
      {p.market.stale && <p role="status" className="text-tone-warning-fg">The market did not answer; this is the last copy we have.</p>}
      <HirePreviewBody preview={p} />
    </div>
  );
}

const DIFF_CLASS = { "+": "bg-tone-success-bg text-tone-success-fg", "-": "bg-tone-danger-bg text-tone-danger-fg", " ": "" } as const;

/** Prompt diff of an update (plain text, one row per line). */
export function PromptDiff({ current, next }: { current: string | null; next: string | null }) {
  const lines = diffLines(current ?? "", next ?? "");
  if (!lines) return <p className="text-muted-foreground">The prompt is too large to compare here.</p>;
  const changed = lines.filter((l) => l.op !== " ");
  if (changed.length === 0) return <p className="text-muted-foreground">The prompt is unchanged.</p>;
  return (
    <pre aria-label="Prompt changes" className="max-h-56 overflow-auto rounded-md border p-2 font-mono text-xs whitespace-pre-wrap">
      {changed.map((l, i) => <span key={i} className={`block ${DIFF_CLASS[l.op]}`}>{l.op} {l.text}{"\n"}</span>)}
    </pre>
  );
}

interface UpdateProps { preview: UpdatePreview; action: UpdateAction | null; onAction: (a: UpdateAction) => void; accept: boolean; onAccept: (v: boolean) => void; error: string | null }

/** What an update changes; new tools need an explicit tick, an edited copy needs Keep mine or Take update. */
export function MarketUpdateBody({ preview: p, action, onAction, accept, onAccept, error }: UpdateProps) {
  const choice = (a: UpdateAction, label: string, hint: string) => (
    <label className="flex min-h-11 items-start gap-2 rounded-md border p-2">
      <input type="radio" name="update-action" className="mt-1" checked={action === a} onChange={() => onAction(a)} />
      <span><span className="font-medium text-foreground">{label}</span><span className="block text-xs">{hint}</span></span>
    </label>
  );
  return (
    <div className="flex flex-col gap-3 text-foreground">
      <p><strong className="font-semibold">{p.name}</strong>: v{p.from} to v{p.to}</p>
      <PromptDiff current={p.prompt.current} next={p.prompt.next} />
      {p.toolsAdded.length > 0 && (
        <div role="alert" className="rounded-md border border-tone-danger-border bg-tone-danger-bg p-2 text-tone-danger-fg">
          <p className="font-semibold">This version adds tools: {p.toolsAdded.join(", ")}</p>
          <label className="mt-1 flex min-h-11 items-center gap-2"><input type="checkbox" checked={accept} onChange={(e) => onAccept(e.target.checked)} />I accept the new tools</label>
        </div>
      )}
      <HirePreviewBody preview={p} />
      {p.edited && (
        <fieldset className="flex flex-col gap-2 text-muted-foreground">
          <legend className="mb-1 font-medium text-foreground">You edited this agent after hiring it</legend>
          {choice("keep", "Keep mine", "Your text stays; the update is marked as seen.")}
          {choice("take", "Take update", "Replaces your copy; your version is backed up first.")}
        </fieldset>
      )}
      {error && <p role="alert" className="text-tone-danger-fg">{error}</p>}
    </div>
  );
}

export const FireBody = ({ edited }: { edited: boolean }) => (
  <p className="text-foreground">
    {edited ? "You edited this agent after hiring it. Firing removes it anyway; a backup of your edited copy is saved first." : "Removes it from your team and from every roster."}
  </p>
);

type Dialog = { kind: "hire"; preview: MarketHirePreview } | { kind: "update"; preview: UpdatePreview } | { kind: "fire" };
interface Props {
  /** `author/slug` on the market. */
  id: string;
  market: string;
  /** Local name once hired. */
  installed: { name: string; update: boolean } | null;
  edited: boolean;
  /** When set, Hire is disabled and this reason is shown (the market revoked what Hire would copy). */
  blockedReason?: string | null;
  etag: string;
  onNotice: (n: Notice) => void;
  onReload: () => void;
}

/** Hire / Update / Fire for one market agent: preview first, then the owner confirms. Hidden in read-only mode by the caller. */
export function MarketActions({ id, market, installed, edited, blockedReason, etag, onNotice, onReload }: Props) {
  const [dialog, setDialog] = useState<Dialog | null>(null);
  const [busy, setBusy] = useState(false);
  const [action, setAction] = useState<UpdateAction | null>(null);
  const [accept, setAccept] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const close = () => { setDialog(null); setAction(null); setAccept(false); setError(null); };
  const fail = (err: unknown) => { const f = toFailure(err); onNotice({ tone: "danger", text: f.text }); if (f.reload) onReload(); close(); };

  async function open(kind: "hire" | "update") {
    setBusy(true);
    try {
      if (kind === "hire") setDialog({ kind, preview: (await sendJson<{ preview: MarketHirePreview }>("POST", `${MARKET_API}/hire`, { market, id, dryRun: true }, etag)).preview });
      else setDialog({ kind, preview: (await sendJson<{ preview: UpdatePreview }>("POST", `${MARKET_API}/update`, { name: installed!.name, dryRun: true }, etag)).preview });
    } catch (err) {
      fail(err);
    } finally {
      setBusy(false);
    }
  }

  async function confirm() {
    if (!dialog) return;
    if (dialog.kind === "update") {
      const p = dialog.preview;
      if (p.edited && !action) return setError("Choose Keep mine or Take update.");
      if (p.toolsAdded.length > 0 && !accept) return setError("Tick “I accept the new tools” to continue.");
    }
    setBusy(true);
    try {
      if (dialog.kind === "hire") {
        const r = await sendJson<{ name: string }>("POST", `${MARKET_API}/hire`, { market, id, name: dialog.preview.name }, etag);
        onNotice({ tone: "success", text: `Hired ${r.name} from ${market}.`, live: true });
      } else if (dialog.kind === "update") {
        await sendJson("POST", `${MARKET_API}/update`, { name: installed!.name, version: dialog.preview.to, ...(action ? { action } : {}), acceptNewTools: accept }, etag);
        onNotice({ tone: "success", text: `Updated ${installed!.name} to v${dialog.preview.to}.`, live: true });
      } else {
        await sendJson("POST", `${MARKET_API}/fire`, { name: installed!.name, force: edited }, etag);
        onNotice({ tone: "success", text: `Fired ${installed!.name}.`, live: true });
      }
      close();
      onReload();
    } catch (err) {
      fail(err);
    } finally {
      setBusy(false);
    }
  }

  const title = dialog?.kind === "hire" ? `Hire ${dialog.preview.name}?` : dialog?.kind === "update" ? `Update ${installed?.name}?` : `Fire ${installed?.name}?`;
  return (
    <>
      {!installed && <Button disabled={busy || !!blockedReason} aria-describedby={blockedReason ? "hire-blocked" : undefined} onClick={() => void open("hire")}><UserPlus aria-hidden />{busy ? "Checking…" : "Hire"}</Button>}
      {!installed && blockedReason && <p id="hire-blocked" className="basis-full text-sm text-tone-danger-fg">{blockedReason}</p>}
      {installed?.update && <Button disabled={busy} onClick={() => void open("update")}><ArrowUpCircle aria-hidden />Update</Button>}
      {installed && <Button variant="outline" disabled={busy} onClick={() => setDialog({ kind: "fire" })}><Flame aria-hidden />Fire</Button>}
      <ConfirmDialog
        open={!!dialog} busy={busy} title={title} destructive={dialog?.kind === "fire"}
        confirmLabel={dialog?.kind === "hire" ? "Hire" : dialog?.kind === "update" ? "Apply update" : edited ? "Fire and back up" : "Fire"}
        onCancel={close} onConfirm={() => void confirm()}
        body={dialog?.kind === "hire" ? <MarketHireBody preview={dialog.preview} />
          : dialog?.kind === "update" ? <MarketUpdateBody preview={dialog.preview} action={action} onAction={setAction} accept={accept} onAccept={setAccept} error={error} />
          : dialog ? <FireBody edited={edited} /> : null}
      />
    </>
  );
}
