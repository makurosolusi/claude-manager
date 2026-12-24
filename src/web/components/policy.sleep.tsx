import { useState } from "react";
import { Moon } from "lucide-react";
import { Panel } from "@/components/panel.tsx";
import { TemporaryList } from "@/components/policy.authority.overlays.tsx";
import { SleepForm, type SleepWhen } from "@/components/policy.sleep.form.tsx";
import { SleepReportView } from "@/components/policy.sleep.report.tsx";
import { SleepActive, SleepEnded } from "@/components/policy.sleep.status.tsx";
import { useApi } from "@/lib/api.client.ts";
import { AUTHORITY_PATH, type AuthorityResponse } from "@/lib/authority.client.ts";
import { isReportRead, markReportRead } from "@/lib/policy.status.ts";
import { startSleep, wakeUp } from "@/lib/policy.write.ts";
import type { PolicyResponse, SleepScope } from "../../server/policy.types.ts";
import { words } from "../../lang/lang.ts";

const SAY = words(
  {
    tonight: (n: number) => `Allowed tonight (${n})`, title: "Sleep mode", off: "Sleep mode is off.",
    awake: "Awake. Agents ask you again, and the settings are back to how they were.",
    onUntil: (at: string | null) => `Sleep mode is on until ${at ?? "you wake it"}. Wake now any time to undo it.`,
    onFor: (span: string) => `Sleep mode is on for ${span}. Wake now any time to undo it.`,
  },
  {
    tonight: (n) => `Diizinkan malam ini (${n})`, title: "Mode tidur", off: "Mode tidur mati.",
    awake: "Sudah bangun. Agent bertanya kepada Anda lagi, dan pengaturan kembali seperti semula.",
    onUntil: (at) => `Mode tidur menyala sampai ${at ?? "Anda bangunkan"}. Bangunkan kapan saja untuk membatalkannya.`,
    onFor: (span) => `Mode tidur menyala selama ${span.replace("h", " jam").replace("d", " hari")}. Bangunkan kapan saja untuk membatalkannya.`,
  },
);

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

/** What sleep mode allows tonight (its temporary permissions), collapsed, read-only. */
export function NightOverlays({ tick }: { tick: number }) {
  const { data } = useApi<AuthorityResponse>(AUTHORITY_PATH, {}, tick);
  const night = data?.overlays.filter((o) => o.by === "sleep") ?? [];
  if (!night.length) return null;
  return (
    <details className="text-sm">
      <summary className="min-h-11 cursor-pointer py-2 text-muted-foreground outline-hidden focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring sm:min-h-0">
        {SAY().tonight(night.length)}
      </summary>
      <TemporaryList overlays={night} readOnly />
    </details>
  );
}

/** Sleep mode card: the start form; while asleep a status with Wake now; after waking an unread report with Mark as read. */
export function PolicySleep({ policy, writable, reportOpen, onDone, onFailure }: Props) {
  const s = policy.sleep;
  const [busy, setBusy] = useState(false);
  const [read, setRead] = useState<string | null>(() => (s && isReportRead(s.since) ? s.since : null));
  const active = s?.state === "asleep" || s?.state === "expired";
  const unread = s?.state === "ended" && read !== s.since;

  const run = async (fn: () => Promise<unknown>, text: string) => {
    setBusy(true);
    try { await fn(); onDone(text); } catch (e) { onFailure(e); } finally { setBusy(false); }
  };
  const t = SAY();
  const wake = () => run(() => wakeUp(policy.etag), t.awake);
  const start = (when: SleepWhen, maxContinues: number, scope: SleepScope) =>
    run(() => startSleep({ ...when, maxContinues, scope }, policy.etag), "until" in when ? t.onUntil(when.until === "off" ? null : when.until) : t.onFor(when.for));

  return (
    <Panel title={t.title} action={<Moon aria-hidden className="size-3.5 text-muted-foreground" />}>
      {s && active && <SleepActive s={s} writable={writable} busy={busy} onWake={wake} />}
      {s && active && <NightOverlays tick={Date.parse(s.since)} />}
      {s && unread && <SleepEnded s={s} onRead={() => { markReportRead(s.since); setRead(s.since); }} />}
      {!active && (writable ? <SleepForm policy={policy} busy={busy} onStart={start} />
        : <p className="text-sm text-muted-foreground">{t.off}</p>)}
      {reportOpen && s && <SleepReportView since={s.since} refresh={s} />}
    </Panel>
  );
}
