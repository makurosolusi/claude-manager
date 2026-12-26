import { useRef, useState } from "react";
import { Moon, Sunrise } from "lucide-react";
import { useManagerLabel } from "@/components/notes.author.tsx";
import { Button } from "@/components/ui/button.tsx";
import { clockOf, defaultWake, extendedUntil, SLEEP_EXTEND_HOURS, sleepChoices, sleepStarter, timeLeft, type SleepChoice } from "@/lib/policy.status.ts";
import { policyFailure, startSleep, wakeUp } from "@/lib/policy.write.ts";
import { refreshSleep } from "@/lib/sleep.live.ts";
import { MENU_ITEM } from "@/components/workspace.header.tsx";
import { words } from "../../lang/lang.ts";
import type { SleepState } from "../../server/policy.types.ts";

const SETTINGS_HREF = "#/settings/protection";

const SAY = words(
  {
    asleepUntil: (at: string) => `Asleep until ${at}`, over: "Sleep time is over", awake: "Awake", stillNo: "Agents still can't ask you until you wake.",
    keep: "Agents keep working and save anything that would ask you for the morning report.", more: "More options in Settings", left: (t: string) => `${t} left`,
    by: (who: string) => `Started by ${who}`, why: (r: string) => `Why: ${r}`, wake: "Wake now", until: "Until", sleep: "Sleep",
  },
  {
    asleepUntil: (at) => `Tidur sampai ${at}`, over: "Waktu tidur sudah habis", awake: "Bangun", stillNo: "Agent masih tidak bisa bertanya sampai Anda bangunkan.",
    keep: "Agent tetap bekerja, dan hal yang perlu ditanyakan disimpan untuk laporan pagi.", more: "Pilihan lain di Settings", left: (t) => `${t} lagi`,
    by: (who) => `Dimulai oleh ${who}`, why: (r) => `Alasan: ${r}`, wake: "Bangunkan sekarang", until: "Sampai", sleep: "Tidur",
  },
);

interface Props {
  state: SleepState;
  /** True while the owner is asleep (the current sleep, not an expired one). */
  asleep: boolean;
  /** Why nothing can be changed here (read-only dashboard, managed settings); null when it can. */
  blockedBy: string | null;
  now?: Date;
}

/** The body of the Sleep popover: awake = how long to sleep, asleep = who started it, until when, Wake now and +2 h. Every change goes through the dashboard's sleep API, then the shared store reads it back. */
export function SleepPanel({ state, asleep, blockedBy, now = new Date() }: Props) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const root = useRef<HTMLDivElement>(null);
  const sleep = state.sleep;
  const run = async (change: () => Promise<unknown>) => {
    setBusy(true);
    setError(null);
    try {
      await change();
      await refreshSleep();
      (root.current?.closest("[popover]") as HTMLElement | null)?.hidePopover?.();
    } catch (e) {
      setError(policyFailure(e).text);
      void refreshSleep();
    } finally {
      setBusy(false);
    }
  };
  const off = busy || !!blockedBy;
  // The end has passed but nobody woke it (the dashboard did not finish it yet, or cannot): prompts stay denied, so Wake is the one action.
  const over = !asleep && !!sleep && sleep.state !== "ended";
  const t = SAY();
  return (
    <div ref={root} className="w-72 max-w-full p-3 text-sm">
      <p className="flex items-center gap-2 font-medium">
        {asleep || over ? <Moon aria-hidden className="size-4 text-brand" /> : <Sunrise aria-hidden className="size-4 text-muted-foreground" />}
        {asleep ? t.asleepUntil(clockOf(sleep!.until)) : over ? t.over : t.awake}
      </p>
      {asleep && <Details sleep={sleep!} now={now} />}
      {over && <p className="mt-1 text-muted-foreground">{t.stillNo}</p>}
      {!asleep && !over && <p className="mt-1 text-muted-foreground">{t.keep}</p>}
      {blockedBy && <p role="note" className="mt-2 rounded-md border border-tone-warning-border bg-tone-warning-bg px-2 py-1.5 text-xs text-tone-warning-fg">{blockedBy}</p>}
      {error && <p role="alert" className="mt-2 text-xs text-tone-danger-fg">{error}</p>}
      {asleep && <Asleep state={state} off={off} run={run} />}
      {over && <Over state={state} off={off} run={run} />}
      {!asleep && !over && <Awake state={state} off={off} run={run} now={now} />}
      <a href={SETTINGS_HREF} className="mt-3 block text-xs text-muted-foreground underline underline-offset-2 hover:text-foreground">{t.more}</a>
    </div>
  );
}

function Details({ sleep, now }: { sleep: NonNullable<SleepState["sleep"]>; now: Date }) {
  const who = sleepStarter(sleep.by, useManagerLabel());
  return (
    <ul className="mt-1 space-y-0.5 text-muted-foreground">
      <li>{SAY().left(timeLeft(sleep.until, now.getTime()))}</li>
      {who && <li>{SAY().by(who)}</li>}
      {sleep.reason && <li className="[overflow-wrap:anywhere]">{SAY().why(sleep.reason)}</li>}
    </ul>
  );
}

type Run = (change: () => Promise<unknown>) => Promise<void>;

function Asleep({ state, off, run }: { state: SleepState; off: boolean; run: Run }) {
  const more = extendedUntil(state.sleep!.until);
  return (
    <div className="mt-3 flex gap-2">
      <Button size="sm" disabled={off} onClick={() => void run(() => wakeUp(state.etag))}>{SAY().wake}</Button>
      {more && <Button size="sm" variant="outline" disabled={off} onClick={() => void run(() => startSleep({ until: more }, state.etag))}>+{SLEEP_EXTEND_HOURS} h</Button>}
    </div>
  );
}

function Over({ state, off, run }: { state: SleepState; off: boolean; run: Run }) {
  return <div className="mt-3 flex gap-2"><Button size="sm" disabled={off} onClick={() => void run(() => wakeUp(state.etag))}>{SAY().wake}</Button></div>;
}

function Awake({ state, off, run, now }: { state: SleepState; off: boolean; run: Run; now: Date }) {
  const [custom, setCustom] = useState(() => defaultWake(now));
  const start = (c: SleepChoice) => void run(() => startSleep(c.input, state.etag));
  return (
    <div className="mt-2">
      <div className="-mx-3 flex flex-col">
        {sleepChoices(now).map((c) => (
          <button key={c.key} type="button" disabled={off} onClick={() => start(c)} className={`${MENU_ITEM} disabled:opacity-50`}>{c.label}</button>
        ))}
      </div>
      <form className="mt-2 flex items-center gap-2" onSubmit={(e) => { e.preventDefault(); void run(() => startSleep({ until: custom }, state.etag)); }}>
        <label className="flex min-w-0 flex-1 items-center gap-2 text-muted-foreground">{SAY().until}
          <input type="time" value={custom} required onChange={(e) => setCustom(e.target.value)} disabled={off} className="min-h-8 min-w-0 flex-1 rounded-md border bg-background px-2 text-foreground max-sm:min-h-11" />
        </label>
        <Button type="submit" size="sm" variant="outline" disabled={off || !custom}>{SAY().sleep}</Button>
      </form>
    </div>
  );
}
