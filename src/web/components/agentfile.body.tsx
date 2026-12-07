import { ShieldAlert } from "lucide-react";
import { HirePreviewBody } from "@/components/agent.hire.dialog.tsx";
import { DivisionChoice } from "@/components/division.choice.tsx";
import { CodeFiles, HireCodeConsent } from "@/components/market.code.consent.tsx";
import { MarketHireBody, MarketUpdateBody } from "@/components/market.hire.dialog.tsx";
import type { DivisionView } from "../../server/divisions.types.ts";
import type { PlanView } from "@/lib/agentfile.client.ts";
import {
  type Choices, blockReason, carriesCode, hirePreview, isHire, isRefusal, isUpdate, updatePreview, UNVERIFIED, UNVERIFIED_CODE, versionText,
} from "@/lib/agentfile.plan.ts";

const Tick = ({ checked, onChange, label }: { checked: boolean; onChange: (v: boolean) => void; label: string }) => (
  <label className="flex min-h-11 items-center gap-2 text-foreground"><input type="checkbox" checked={checked} onChange={(e) => onChange(e.target.checked)} />{label}</label>
);

/** Who vouches for the file: a market's signature, or nobody (red when it carries code). */
export function TrustLine({ plan }: { plan: PlanView }) {
  if (plan.signed) return <p className="text-foreground">Signed by <strong className="font-semibold">{plan.signed.market}</strong>, checked.</p>;
  if (carriesCode(plan)) {
    return (
      <p role="alert" className="flex items-start gap-2 rounded-md border border-tone-danger-border bg-tone-danger-bg p-2 font-semibold text-tone-danger-fg">
        <ShieldAlert aria-hidden className="mt-0.5 size-4 shrink-0" />{UNVERIFIED_CODE}
      </p>
    );
  }
  return <p role="status" className="text-tone-warning-fg">{UNVERIFIED}</p>;
}

interface Props {
  plan: PlanView;
  choices: Choices;
  onChoices: (c: Choices) => void;
  /** Teams a hire can join; null while loading. */
  divisions: DivisionView[] | null | Error;
}

/** The install dialog's body for any kind of plan: trust, what changes, consent boxes and (for a hire) the teams. */
export function AgentFileBody({ plan, choices: c, onChoices, divisions }: Props) {
  const set = (patch: Partial<Choices>) => onChoices({ ...c, ...patch });
  const why = blockReason(plan, c);
  return (
    <div className="flex flex-col gap-4 text-foreground">
      <TrustLine plan={plan} />
      {plan.needsSkills && <p role="status" className="text-tone-warning-fg">Needs skills you don't have: {plan.needsSkills.join(", ")}</p>}
      {plan.hint && <p role="status" className="text-muted-foreground">{plan.hint}</p>}
      {plan.message && <p role={isRefusal(plan) ? "alert" : "status"} className={isRefusal(plan) ? "text-tone-danger-fg" : "text-foreground"}>{plan.message}</p>}
      {plan.kind === "market-hire" && <MarketHireBody preview={hirePreview(plan) as Parameters<typeof MarketHireBody>[0]["preview"]} />}
      {plan.kind === "file-hire" && <HirePreviewBody preview={hirePreview(plan)} />}
      {isHire(plan) && carriesCode(plan) && (plan.kind === "market-hire"
        ? <HireCodeConsent code={hirePreview(plan).code!} market={plan.signed?.market ?? ""} id={plan.signed?.id ?? plan.name} accepted={c.codeOk} onAccept={(v) => set({ codeOk: v })} />
        : (
          <section aria-label="Code consent" className="flex flex-col gap-2 rounded-md border p-3">
            <CodeFiles code={hirePreview(plan).code!} />
            <Tick checked={c.codeOk} onChange={(v) => set({ codeOk: v })} label="I've reviewed the code and want to install it" />
          </section>
        ))}
      {isHire(plan) && <DivisionChoice divisions={divisions} picked={c.picked} onChange={(picked) => set({ picked })} />}
      {isUpdate(plan) && (
        <MarketUpdateBody preview={updatePreview(plan)} action={c.action} onAction={(action) => set({ action })} accept={c.accept} onAccept={(accept) => set({ accept })}
          codeOk={c.codeOk} onCodeOk={(codeOk) => set({ codeOk })} error={null} versionText={(v) => versionText(plan, v)} />
      )}
      {plan.kind === "downgrade" && <Tick checked={c.downgradeOk} onChange={(downgradeOk) => set({ downgradeOk })} label="Install the older version" />}
      {why && !isRefusal(plan) && <p className="text-xs text-muted-foreground">{why}</p>}
    </div>
  );
}
