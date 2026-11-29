import { useId, useState } from "react";
import { Moon } from "lucide-react";
import { ConfirmDialog } from "@/components/confirm.dialog.tsx";
import { Panel } from "@/components/panel.tsx";
import { SleepReportView } from "@/components/policy.sleep.report.tsx";
import { SleepActive, SleepEnded } from "@/components/policy.sleep.status.tsx";
import { Button } from "@/components/ui/button.tsx";
import { Input } from "@/components/ui/input.tsx";
import { defaultWake, sleepBlocker, sleepFixList } from "@/lib/policy.status.ts";
import { startSleep, wakeUp } from "@/lib/policy.write.ts";
import { SLEEP_DEFAULT_CONTINUES, SLEEP_MAX_CONTINUES } from "../../policy/policy.sleep.constants.ts";
import type { PolicyResponse } from "../../server/policy.types.ts";

interface Props {
  policy: PolicyResponse;
  /** True only for a writable dashboard; read-only shows state, never controls. */
  writable: boolean;
  reportOpen: boolean;
  /** A write succeeded: the page refetches and shows `text`. */
  onDone: (text: string) => void;
  /** A write failed: the page shows the message (412 with Reload). */
  onFailure: (err: unknown) => void;
}

/** The settings "Fix and start sleep mode" changes, shown first in its confirm dialog. */
export function SleepFixes({ fixes }: { fixes: string[] }) {
  return (
    <div className="mb-3">
      <p className="font-medium">First, these settings change for the night and come back when you wake:</p>
      <ul className="list-disc space-y-1 pl-5">{fixes.map((f) => <li key={f}>{f}</li>)}</ul>
    </div>
  );
}

/** Sleep mode card of the Policy page: start form with confirm, asleep status with Wake up, ended summary and the report. */
export function PolicySleep({ policy, writable, reportOpen, onDone, onFailure }: Props) {
  const id = useId();
  const s = policy.sleep;
  const [until, setUntil] = useState(defaultWake);
  const [turns, setTurns] = useState(String(SLEEP_DEFAULT_CONTINUES));
  const [ask, setAsk] = useState<"start" | "wake" | null>(null);
  const [busy, setBusy] = useState(false);
  const active = s?.state === "asleep" || s?.state === "expired";
  const n = Number(turns);
  const turnsOk = turns.trim() !== "" && Number.isInteger(n) && n >= 0 && n <= SLEEP_MAX_CONTINUES;
  const blocker = sleepBlocker(policy);
  // Settings sleep needs that the owner hasn't set: one tap changes them for the night instead of a "go change X" hint.
  const fixes = blocker ? [] : sleepFixList(policy);
  const startLabel = fixes.length ? "Fix and start sleep mode" : "Start sleep mode";

  const run = async (fn: () => Promise<unknown>, text: string) => {
    setBusy(true);
    try { await fn(); setAsk(null); onDone(text); } catch (e) { setAsk(null); onFailure(e); } finally { setBusy(false); }
  };
  const wake = () => run(() => wakeUp(policy.etag), "Woke up. Settings are back to how they were.");
  const start = () => run(() => startSleep({ until: until || undefined, maxContinues: n, ...(fixes.length ? { fix: true } : {}) }, policy.etag), `Sleep mode on until ${until}.`);

  return (
    <Panel title="Sleep mode" action={<Moon aria-hidden className="size-3.5 text-muted-foreground" />}>
      {s && active && <SleepActive s={s} writable={writable} busy={busy} onWake={() => (s.state === "expired" ? wake() : setAsk("wake"))} />}
      {s && !active && <SleepEnded s={s} />}
      {!active && (writable ? (
        <form className="flex flex-col gap-3" onSubmit={(e) => { e.preventDefault(); if (!blocker && turnsOk) setAsk("start"); }}>
          <p className="text-sm text-muted-foreground">While you sleep the manager decides on its own and owner-only actions (push, publish, deploy) are queued for you, except for agents whose Push you set to Allow.</p>
          <div className="grid gap-3 sm:grid-cols-2">
            <label className="flex flex-col gap-1 text-sm" htmlFor={`${id}-until`}>Wake at
              <Input id={`${id}-until`} type="time" required value={until} onChange={(e) => setUntil(e.target.value)} />
            </label>
            <label className="flex flex-col gap-1 text-sm" htmlFor={`${id}-turns`}>Max extra turns per manager session
              <Input id={`${id}-turns`} type="number" min={0} max={SLEEP_MAX_CONTINUES} step={1} inputMode="numeric" value={turns} aria-invalid={!turnsOk} onChange={(e) => setTurns(e.target.value)} />
            </label>
          </div>
          <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
            <Button type="submit" disabled={busy || !!blocker || !turnsOk || !until} title={blocker ?? undefined} className="max-sm:min-h-11 max-sm:w-full">{startLabel}</Button>
            {(blocker || !turnsOk) && <p className="text-xs text-muted-foreground">{blocker ?? `Extra turns must be a whole number from 0 to ${SLEEP_MAX_CONTINUES}.`}</p>}
          </div>
        </form>
      ) : !s && <p className="text-sm text-muted-foreground">Sleep mode is off.</p>)}
      {reportOpen && s && <SleepReportView since={s.since} refresh={s} />}
      <ConfirmDialog open={ask === "start"} busy={busy} title={`${startLabel}?`} confirmLabel={startLabel} onConfirm={start} onCancel={() => setAsk(null)}
        body={(
          <>
            {fixes.length > 0 && <SleepFixes fixes={fixes} />}
            <ul className="list-disc space-y-1 pl-5">
              <li>The manager decides on its own.</li>
              <li>Owner-only actions (push, publish, deploy, recursive delete) are queued for you, never run, unless you set that agent's Push to Allow.</li>
              <li>Every Claude Code session on this machine gets a denial instead of a permission prompt until you wake it.</li>
              <li>Sleep never loosens a main-session rule you set yourself (your deny/ask overrides stay).</li>
              <li>The manager may edit and commit in this project; an edited build script, test or git hook could run commands indirectly — review the night's commits when you wake.</li>
              <li>Up to {n} extra turns per manager session.</li>
              <li>Wakes automatically at {until}.</li>
            </ul>
          </>
        )} />
      <ConfirmDialog open={ask === "wake"} busy={busy} title="Wake up?" confirmLabel="Wake up" onConfirm={wake} onCancel={() => setAsk(null)}
        body="Prompts come back and the settings return to how they were. The report stays." />
    </Panel>
  );
}
