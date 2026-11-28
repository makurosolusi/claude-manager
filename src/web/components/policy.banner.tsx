import { useState } from "react";
import { Moon, ShieldAlert, Sunrise } from "lucide-react";
import { Button, buttonVariants } from "@/components/ui/button.tsx";
import { TONE_CLASSES } from "@/lib/color.tokens.ts";
import { useWriteMode } from "@/lib/agent.write.ts";
import { toFailure } from "@/components/policy.flow.tsx";
import { policyBanner, sleepBanner } from "@/lib/policy.status.ts";
import { wakeUp } from "@/lib/policy.write.ts";
import { usePolicy } from "@/lib/policy.use.ts";
import type { PolicyResponse } from "../../server/policy.types.ts";

const POLICY_HREF = "#/policy";
const BTN = "max-sm:min-h-11 max-sm:w-full";

/** Policy status banner (§6.1): no dismiss, shown until the policy is enforced; renders nothing while loading or enforced. */
function PolicyStatusBar({ policy, readOnly }: { policy: PolicyResponse | undefined; readOnly: boolean }) {
  const b = policyBanner(policy ?? null, readOnly);
  // "Set up policy" is not the right nudge while a sleep exists; the sleep banner speaks for that state.
  if (!b || (policy?.sleep && b.status === "not_set_up")) return null;
  const danger = b.tone === "error";
  const hue = TONE_CLASSES[danger ? "danger" : b.tone === "info" ? "info" : "warning"];
  const href = b.cta?.href ?? POLICY_HREF;
  return (
    <div role={danger ? "alert" : "status"} className={`flex flex-col gap-3 rounded-md border px-3 py-2.5 text-sm sm:flex-row sm:items-center ${hue.badge}`}>
      <ShieldAlert aria-hidden className="hidden size-4 shrink-0 sm:block" />
      <div className="min-w-0 flex-1">
        <p>{b.text}</p>
        {b.hint && <p className="mt-1 font-mono text-xs break-words">{b.hint}</p>}
      </div>
      {b.cta && <a href={href} className={buttonVariants({ className: BTN })}>{b.cta.label}</a>}
    </div>
  );
}

/** Sleep banner (PLAN/09 §6.1): asleep, expired-not-finalized and ended-within-24h variants. */
export function SleepBannerBar({ policy, readOnly, onChanged }: { policy: PolicyResponse | undefined; readOnly: boolean; onChanged?: () => void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState(false); // pages that don't refetch (Agents) hide the stale banner until their next sync
  const b = sleepBanner(policy ?? null, readOnly);
  if (!b || !policy || done) return null;
  const finish = async () => {
    setBusy(true);
    setError(null);
    try { await wakeUp(policy.etag); if (onChanged) onChanged(); else setDone(true); } catch (e) { setError(toFailure(e).text); } finally { setBusy(false); }
  };
  const Icon = b.tone === "success" ? Sunrise : Moon;
  return (
    <div role="status" className={`flex flex-col gap-3 rounded-md border px-3 py-2.5 text-sm sm:flex-row sm:items-center ${TONE_CLASSES[b.tone].badge}`}>
      <Icon aria-hidden className="hidden size-4 shrink-0 sm:block" />
      <div className="min-w-0 flex-1">
        <p>{b.text}</p>
        {b.hint && <p className="mt-1 font-mono text-xs break-words">{b.hint}</p>}
        {error && <p role="alert" className="mt-1 text-xs">{error}</p>}
      </div>
      {b.cta?.href && <a href={b.cta.href} className={buttonVariants({ className: BTN })}>{b.cta.label}</a>}
      {b.cta && !b.cta.href && <Button disabled={busy} onClick={finish} className={BTN}>{busy ? "Working…" : b.cta.label}</Button>}
    </div>
  );
}

/** Sleep banner (when a sleep exists) above the policy status banner; renders nothing while loading or when both are quiet. */
export function PolicyBanner({ policy, readOnly, onChanged }: { policy: PolicyResponse | undefined; readOnly: boolean; onChanged?: () => void }) {
  return (
    <>
      <SleepBannerBar policy={policy} readOnly={readOnly} onChanged={onChanged} />
      <PolicyStatusBar policy={policy} readOnly={readOnly} />
    </>
  );
}

/** Self-fetching banner for pages that don't otherwise need the policy (Overview). */
export function PolicyBannerHost({ tick }: { tick: number }) {
  const [bump, setBump] = useState(0);
  const { data } = usePolicy(tick + bump);
  return <PolicyBanner policy={data} readOnly={useWriteMode() === false} onChanged={() => setBump((n) => n + 1)} />;
}
