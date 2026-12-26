import { ShieldAlert } from "lucide-react";
import type { CodePreview } from "../../market/market.hire.ts";
import type { CodeChange } from "../../market/market.update.ts";
import { fmtBytes } from "@/lib/machine.ts";
import { SAY } from "@/lib/market.hire.words.ts";

/** In-app listing page of a market agent (its Overview shows the code files). */
export const listingHref = (market: string, id: string): string => `#/market?market=${encodeURIComponent(market)}&agent=${encodeURIComponent(id)}`;

/** Body of the hire request: `acceptCode` only once the owner ticked the box. */
export const withCodeConsent = <T extends object>(body: T, code: CodePreview | undefined, accepted: boolean): T & { acceptCode?: true } => (code && accepted ? { ...body, acceptCode: true } : body);

/** True while a bundle's code still waits for the owner's tick. */
export const codeBlocked = (needsConsent: boolean, accepted: boolean): boolean => needsConsent && !accepted;

/** The standing warning for code that runs on the owner's computer; a dot, never a coloured edge. */
export function CodeWarning() {
  return (
    <p role="alert" className="flex items-center gap-2 font-semibold text-tone-danger-fg">
      <ShieldAlert aria-hidden className="size-4 shrink-0" />{SAY().codeWarning}
    </p>
  );
}

/** Files of a bundled skill: path, size and an "executable" mark. */
export function CodeFiles({ code }: { code: CodePreview }) {
  return (
    <div className="flex flex-col gap-1">
      <ul aria-label={SAY().codeFiles} className="flex max-h-40 flex-col gap-1 overflow-auto rounded-md bg-foreground/[0.04] text-xs">
        {code.files.map((f) => (
          <li key={f.path} className="flex items-center gap-2 px-2 py-1">
            <code className="min-w-0 flex-1 break-all font-mono text-foreground">{f.path}</code>
            {f.mode === "0755" ? <span className="rounded-sm bg-tone-danger-bg px-1 text-tone-danger-fg">{SAY().executable}</span> : null}
            <span className="tabular-nums">{fmtBytes(f.size)}</span>
          </li>
        ))}
      </ul>
      <p className="text-xs">{SAY().fileTotal(code.files.length, fmtBytes(code.totalBytes))}</p>
    </div>
  );
}

interface ConsentProps { checked: boolean; onChange: (v: boolean) => void; label: string }
const Tick = ({ checked, onChange, label }: ConsentProps) => (
  <label className="flex min-h-11 items-center gap-2 text-foreground"><input type="checkbox" checked={checked} onChange={(e) => onChange(e.target.checked)} />{label}</label>
);

/** Hire: warning, file list, link to the listing and the unchecked consent box. */
export function HireCodeConsent({ code, market, id, accepted, onAccept }: { code: CodePreview; market: string; id: string; accepted: boolean; onAccept: (v: boolean) => void }) {
  return (
    <section aria-label={SAY().consent} className="flex flex-col gap-2 rounded-md bg-foreground/[0.04] p-3">
      <CodeWarning />
      <CodeFiles code={code} />
      <a className="w-fit text-xs underline" href={listingHref(market, id)} target="_blank" rel="noreferrer noopener">{SAY().viewListing}</a>
      <Tick checked={accepted} onChange={onAccept} label={SAY().consentHire} />
    </section>
  );
}

const CHANGE_KINDS = ["added", "removed", "changed"] as const;

/** Update: which code files were added, removed or changed, with the warning and the consent box. */
export function UpdateCodeConsent({ changed, accepted, onAccept }: { changed: CodeChange; accepted: boolean; onAccept: (v: boolean) => void }) {
  return (
    <section aria-label={SAY().consent} className="flex flex-col gap-2 rounded-md bg-foreground/[0.04] p-3">
      <CodeWarning />
      {CHANGE_KINDS.filter((k) => changed[k].length > 0).map((k) => (
        <div key={k}><p className="text-xs font-medium">{SAY().changes[k]} ({changed[k].length})</p>
          <ul aria-label={SAY().changeFiles(SAY().changes[k])} className="text-xs">{changed[k].map((p) => <li key={p}><code className="font-mono break-all">{p}</code></li>)}</ul></div>
      ))}
      <Tick checked={accepted} onChange={onAccept} label={SAY().consentUpdate} />
    </section>
  );
}
