import type { MarketHirePreview } from "../../market/market.hire.ts";
import type { UpdateAction, UpdatePreview } from "../../market/market.update.ts";
import { HirePreviewBody } from "@/components/agent.hire.dialog.tsx";
import { UpdateCodeConsent } from "@/components/market.code.consent.tsx";
import { diffLines } from "@/lib/line.diff.ts";
import { SAY } from "@/lib/market.hire.words.ts";

/** What hiring from a market copies, with the market's own facts and the standing warning. */
export function MarketHireBody({ preview: p }: { preview: MarketHirePreview }) {
  return (
    <div className="flex flex-col gap-3">
      <p className="text-foreground"><strong className="font-semibold">{SAY().runWarning}</strong> {SAY().checked(p.market.id, p.market.version, p.market.name)}</p>
      {p.market.stale && <p role="status" className="text-tone-warning-fg">{SAY().stale}</p>}
      <HirePreviewBody preview={p} />
    </div>
  );
}

const DIFF_CLASS = { "+": "bg-tone-success-bg text-tone-success-fg", "-": "bg-tone-danger-bg text-tone-danger-fg", " ": "" } as const;

/** Prompt diff of an update (plain text, one row per line). */
export function PromptDiff({ current, next }: { current: string | null; next: string | null }) {
  const lines = diffLines(current ?? "", next ?? "");
  if (!lines) return <p className="text-muted-foreground">{SAY().promptTooLarge}</p>;
  const changed = lines.filter((l) => l.op !== " ");
  if (changed.length === 0) return <p className="text-muted-foreground">{SAY().promptSame}</p>;
  return (
    <pre aria-label={SAY().promptChanges} className="max-h-56 overflow-auto rounded-md border p-2 font-mono text-xs whitespace-pre-wrap">
      {changed.map((l, i) => <span key={i} className={`block ${DIFF_CLASS[l.op]}`}>{l.op} {l.text}{"\n"}</span>)}
    </pre>
  );
}

interface UpdateProps { preview: UpdatePreview; action: UpdateAction | null; onAction: (a: UpdateAction) => void; accept: boolean; onAccept: (v: boolean) => void; codeOk?: boolean; onCodeOk?: (v: boolean) => void; error: string | null;
  /** How a version reads ("v1.2.0" by default; an agent file shows its export date). */ versionText?: (v: string) => string }

/** What an update changes; new tools need an explicit tick, an edited copy needs Keep mine or Take update. */
export function MarketUpdateBody({ preview: p, action, onAction, accept, onAccept, codeOk = false, onCodeOk, error, versionText = (v) => `v${v}` }: UpdateProps) {
  const choice = (a: UpdateAction, label: string, hint: string) => (
    <label className="flex min-h-11 items-start gap-2 rounded-md border p-2">
      <input type="radio" name="update-action" className="mt-1" checked={action === a} onChange={() => onAction(a)} />
      <span><span className="font-medium text-foreground">{label}</span><span className="block text-xs">{hint}</span></span>
    </label>
  );
  return (
    <div className="flex flex-col gap-3 text-foreground">
      <p><strong className="font-semibold">{p.name}</strong>: {SAY().versions(versionText(p.from), versionText(p.to))}</p>
      <PromptDiff current={p.prompt.current} next={p.prompt.next} />
      {p.toolsAdded.length > 0 && (
        <div role="alert" className="rounded-md border border-tone-danger-border bg-tone-danger-bg p-2 text-tone-danger-fg">
          <p className="font-semibold">{SAY().addsTools(p.toolsAdded.join(", "))}</p>
          <label className="mt-1 flex min-h-11 items-center gap-2"><input type="checkbox" checked={accept} onChange={(e) => onAccept(e.target.checked)} />{SAY().acceptTools}</label>
        </div>
      )}
      {p.codeConsent && p.codeChanged && <UpdateCodeConsent changed={p.codeChanged} accepted={codeOk} onAccept={(v) => onCodeOk?.(v)} />}
      <HirePreviewBody preview={p} />
      {p.edited && (
        <fieldset className="flex flex-col gap-2 text-muted-foreground">
          <legend className="mb-1 font-medium text-foreground">{SAY().youEdited}</legend>
          {p.bundleEdited && <p className="text-xs">{SAY().skillEdited}</p>}
          {choice("keep", SAY().keepMine, p.bundleEdited ? SAY().keepBoth : SAY().keepText)}
          {choice("take", SAY().takeUpdate, p.bundleEdited ? SAY().takeBoth : SAY().takeText)}
        </fieldset>
      )}
      {error && <p role="alert" className="text-tone-danger-fg">{error}</p>}
    </div>
  );
}

export const FireBody = ({ edited }: { edited: boolean }) => (
  <p className="text-foreground">
    {edited ? SAY().fireEdited : SAY().firePlain}
  </p>
);
