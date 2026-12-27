import { useState } from "react";
import { Moon, Sunrise } from "lucide-react";
import { Button, buttonVariants } from "@/components/ui/button.tsx";
import { useWriteMode } from "@/lib/agent.write.ts";
import { TONE_CLASSES } from "@/lib/color.tokens.ts";
import { sleepBanner } from "@/lib/policy.status.ts";
import { usePolicy } from "@/lib/policy.use.ts";
import { policyFailure, wakeUp } from "@/lib/policy.write.ts";
import type { PolicyResponse } from "../../server/policy.types.ts";

const BTN = "max-sm:min-h-11 max-sm:w-full";

/** Sleep banner: asleep, expired-not-finalized and ended-within-24h variants; nothing while awake. */
export function SleepBannerBar({ policy, readOnly, onChanged }: { policy: PolicyResponse | undefined; readOnly: boolean; onChanged: () => void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const b = sleepBanner(policy ?? null, readOnly);
  if (!b || !policy) return null;
  const finish = async () => {
    setBusy(true);
    setError(null);
    try { await wakeUp(policy.etag); onChanged(); } catch (e) { setError(policyFailure(e).text); } finally { setBusy(false); }
  };
  const Icon = b.tone === "success" ? Sunrise : Moon;
  return (
    <div role="status" className={`flex flex-col gap-3 rounded-md px-3 py-2.5 text-sm sm:flex-row sm:items-center ${TONE_CLASSES[b.tone].badge}`}>
      <Icon aria-hidden className="hidden size-4 shrink-0 sm:block" />
      <div className="min-w-0 flex-1">
        <p>{b.text}</p>
        {b.hint && <p className="mt-1 font-mono text-xs break-words">{b.hint}</p>}
        {error && <p role="alert" className="mt-1 text-xs">{error}</p>}
      </div>
      {b.cta?.href && <a href={b.cta.href} className={buttonVariants({ className: BTN })}>{b.cta.label}</a>}
      {b.cta && !b.cta.href && <Button busy={busy && "run"} disabled={busy} onClick={finish} className={BTN}>{busy ? "Working…" : b.cta.label}</Button>}
    </div>
  );
}

/** Self-fetching banner. */
export function SleepBanner({ tick }: { tick: number }) {
  const [bump, setBump] = useState(0);
  const { data } = usePolicy(tick + bump);
  return <SleepBannerBar policy={data} readOnly={useWriteMode() === false} onChanged={() => setBump((n) => n + 1)} />;
}
