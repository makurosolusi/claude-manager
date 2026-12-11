import { useId, useState } from "react";
import { Button } from "@/components/ui/button.tsx";
import { Input } from "@/components/ui/input.tsx";
import { MORNING, sleepBlocker, wakeChips } from "@/lib/policy.status.ts";
import { Choice } from "@/components/choice.tsx";
import { SLEEP_DEFAULT_CONTINUES, SLEEP_DEFAULT_SCOPE, SLEEP_MAX_CONTINUES } from "../../policy/policy.sleep.constants.ts";
import type { PolicyResponse, SleepScope } from "../../server/policy.types.ts";

export const SLEEP_COPY = "While you're away, agents keep working. Anything that would ask you is skipped and saved for the morning report.";
/** "Apply to" choices: title and one line of help each. */
export const SLEEP_SCOPE_TEXT: Record<SleepScope, [string, string]> = {
  managers: ["Manager sessions only", "Managers started from this dashboard skip prompts. Your own Claude sessions still ask you."],
  all: ["All Claude sessions on this machine", "Every session skips prompts. Written to ~/.claude/settings.json until you wake."],
};
export const SLEEP_SCOPE_HELP = "A manager that is already running gets this the next time it starts; until then its prompts are skipped for you.";
const FOCUS = "outline-hidden focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring";

/** Ways to sleep without a wake time: no end, or a length. Sent as `until` or `for` of PUT /api/policy/sleep. */
export const SLEEP_SPANS: { label: string; body: { until: string } | { for: string } }[] = [
  { label: "Until I wake it", body: { until: "off" } },
  { label: "For 8 h", body: { for: "8h" } }, { label: "For 1 d", body: { for: "1d" } }, { label: "For 3 d", body: { for: "3d" } },
];
export type SleepWhen = { until: string } | { for: string };

interface Props { policy: PolicyResponse; busy: boolean; onStart: (when: SleepWhen, maxContinues: number, scope: SleepScope) => void }

/** Sleep mode start form: wake time with quick chips, a preview of the night, extra rounds under Advanced. */
export function SleepForm({ policy, busy, onStart }: Props) {
  const id = useId();
  const [until, setUntil] = useState(MORNING);
  const [span, setSpan] = useState<number | null>(null); // index into SLEEP_SPANS; null = the wake time above
  const [turns, setTurns] = useState(String(SLEEP_DEFAULT_CONTINUES));
  const [scope, setScope] = useState<SleepScope>(SLEEP_DEFAULT_SCOPE);
  const n = Number(turns);
  const turnsOk = turns.trim() !== "" && Number.isInteger(n) && n >= 0 && n <= SLEEP_MAX_CONTINUES;
  const blocker = sleepBlocker(policy);
  return (
    <form className="flex flex-col gap-3" onSubmit={(e) => { e.preventDefault(); if (!blocker && turnsOk && (span !== null || until)) onStart(span === null ? { until } : SLEEP_SPANS[span]!.body, n, scope); }}>
      <p className="text-sm text-muted-foreground">{SLEEP_COPY}</p>
      <div className="flex flex-col gap-2">
        <label className="text-sm" htmlFor={`${id}-until`}>Wake at</label>
        <div className="flex flex-wrap items-center gap-2">
          <Input id={`${id}-until`} type="time" required value={until} onChange={(e) => { setUntil(e.target.value); setSpan(null); }} className="w-32 max-sm:min-h-11" />
          {wakeChips().map((c) => (
            <Button key={c.label} type="button" size="sm" variant={span === null && until === c.value ? "secondary" : "outline"} aria-pressed={span === null && until === c.value} className="max-sm:min-h-11"
              onClick={() => { setUntil(c.value); setSpan(null); }}>{c.label}</Button>
          ))}
        </div>
        <div className="flex flex-wrap items-center gap-2" role="group" aria-label="Or sleep without a wake time">
          {SLEEP_SPANS.map((c, i) => (
            <Button key={c.label} type="button" size="sm" variant={span === i ? "secondary" : "outline"} aria-pressed={span === i} className="max-sm:min-h-11"
              onClick={() => setSpan(i)}>{c.label}</Button>
          ))}
        </div>
      </div>
      <fieldset className="flex flex-col gap-2">
        <legend className="mb-2 text-sm">Apply to</legend>
        <div className="grid gap-2 md:grid-cols-2" role="radiogroup" aria-label="Apply to" aria-describedby={`${id}-scope-help`}>
          {(["managers", "all"] as const).map((k) => (
            <Choice key={k} name={`${id}-scope`} checked={scope === k} onChange={() => setScope(k)} title={SLEEP_SCOPE_TEXT[k][0]}
              badge={k === SLEEP_DEFAULT_SCOPE ? "recommended" : undefined} text={SLEEP_SCOPE_TEXT[k][1]} />
          ))}
        </div>
        <p id={`${id}-scope-help`} className="text-xs text-muted-foreground">{SLEEP_SCOPE_HELP}</p>
      </fieldset>
      <ul className="flex list-disc flex-col gap-1 pl-5 text-sm" aria-label="Overnight">
        <li>{policy.protect === "off" ? "Protection is off, so nothing of claude-manager's asks you." : "Saved for you: anything that would ask you."}</li>
        <li>{span === 0 ? "Sleeps until you wake it. Nothing ends it by itself." : span !== null ? `Wakes by itself ${SLEEP_SPANS[span]!.label.replace("For ", "")} from now.` : `Wakes by itself at ${until || "the time you pick"}.`}</li>
      </ul>
      <details className="text-sm">
        <summary className={`min-h-11 cursor-pointer py-2 text-muted-foreground sm:min-h-0 ${FOCUS}`}>Advanced</summary>
        <div className="mt-2 flex flex-col gap-2">
          <label htmlFor={`${id}-turns`} className="flex flex-wrap items-center gap-2">
            Keep going after a manager stops: up to
            <Input id={`${id}-turns`} type="number" min={0} max={SLEEP_MAX_CONTINUES} step={1} inputMode="numeric" value={turns} aria-invalid={!turnsOk}
              aria-describedby={`${id}-turns-help`} className="w-20 max-sm:min-h-11" onChange={(e) => setTurns(e.target.value)} />
            more rounds a day
          </label>
          <p id={`${id}-turns-help`} className="text-xs text-muted-foreground">
            {turnsOk ? "When a manager finishes, it is sent back to work this many times a day so the night isn't wasted. The count restarts at midnight." : `Enter a whole number from 0 to ${SLEEP_MAX_CONTINUES}.`}
          </p>
          <ul className="flex list-disc flex-col gap-1 pl-5 text-xs text-muted-foreground">
            {scope === "all" && <li>A project-scope policy moves to user scope for the night and comes back when you wake.</li>}
            <li>The manager may edit and commit in this project; an edited build script, test or git hook could run commands indirectly — review the night&apos;s commits when you wake.</li>
          </ul>
        </div>
      </details>
      <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-end">
        {blocker && <p className="text-xs text-muted-foreground">{blocker}.</p>}
        <Button type="submit" disabled={busy || !!blocker || !turnsOk || (span === null && !until)} className="max-sm:min-h-11 max-sm:w-full">{busy ? "Starting…" : "Start sleep mode"}</Button>
      </div>
    </form>
  );
}
