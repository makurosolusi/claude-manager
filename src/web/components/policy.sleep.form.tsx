import { useId, useState } from "react";
import { Button } from "@/components/ui/button.tsx";
import { Input } from "@/components/ui/input.tsx";
import { MORNING, sleepBlocker, wakeChips } from "@/lib/policy.status.ts";
import { Choice } from "@/components/choice.tsx";
import { SLEEP_DEFAULT_CONTINUES, SLEEP_DEFAULT_SCOPE, SLEEP_MAX_CONTINUES } from "../../policy/policy.sleep.constants.ts";
import type { PolicyResponse, SleepScope } from "../../server/policy.types.ts";
import { words } from "../../lang/lang.ts";

const SAY = words(
  {
    copy: "While you're away, agents keep working. Anything that would ask you is skipped and saved for the morning report.",
    /** "Apply to" choices: title and one line of help each. */
    scope: {
      managers: ["Manager sessions only", "Managers started from this dashboard skip prompts. Your own Claude sessions still ask you."],
      all: ["All Claude sessions on this machine", "Every session skips prompts. Written to ~/.claude/settings.json until you wake."],
    } satisfies Record<SleepScope, [string, string]>,
    scopeHelp: "A manager that is already running gets this the next time it starts; until then its prompts are skipped for you.",
    spans: { open: "Until I wake it", "8h": "For 8 h", "1d": "For 1 d", "3d": "For 3 d" },
    wakeAt: "Wake at", noWakeTime: "Or sleep without a wake time", applyTo: "Apply to", recommended: "recommended", overnight: "Overnight",
    protectOff: "Protection is off, so nothing of claude-manager's asks you.", saved: "Saved for you: anything that would ask you.",
    endless: "Sleeps until you wake it. Nothing ends it by itself.", wakesIn: (span: "8h" | "1d" | "3d") => `Wakes by itself ${{ "8h": "8 h", "1d": "1 d", "3d": "3 d" }[span]} from now.`,
    wakesAt: (at: string | null) => `Wakes by itself at ${at ?? "the time you pick"}.`,
    advanced: "Advanced", keepGoing: "Keep going after a manager stops: up to", rounds: "more rounds a day",
    roundsHelp: "When a manager finishes, it is sent back to work this many times a day so the night isn't wasted. The count restarts at midnight.",
    roundsBad: (max: number) => `Enter a whole number from 0 to ${max}.`,
    projectScope: "A project-scope policy moves to user scope for the night and comes back when you wake.",
    commits: "The manager may edit and commit in this project; an edited build script, test or git hook could run commands indirectly — review the night's commits when you wake.",
    starting: "Starting…", start: "Start sleep mode",
  },
  {
    copy: "Selama Anda pergi, agent terus bekerja. Apa pun yang perlu bertanya kepada Anda dilewati dan disimpan untuk laporan pagi.",
    scope: {
      managers: ["Hanya sesi manager", "Manager yang dimulai dari dashboard ini tidak meminta izin. Sesi Claude Anda sendiri tetap bertanya kepada Anda."],
      all: ["Semua sesi Claude di komputer ini", "Semua sesi tidak meminta izin. Ditulis ke ~/.claude/settings.json sampai Anda bangunkan."],
    },
    scopeHelp: "Manager yang sudah berjalan mendapat ini saat dimulai lagi; sampai saat itu permintaan izinnya dilewati untuk Anda.",
    spans: { open: "Sampai saya bangunkan", "8h": "Selama 8 jam", "1d": "Selama 1 hari", "3d": "Selama 3 hari" },
    wakeAt: "Bangun pukul", noWakeTime: "Atau tidur tanpa jam bangun", applyTo: "Berlaku untuk", recommended: "disarankan", overnight: "Semalam",
    protectOff: "Perlindungan mati, jadi claude-manager tidak menanyakan apa pun kepada Anda.", saved: "Disimpan untuk Anda: apa pun yang perlu bertanya kepada Anda.",
    endless: "Tidur sampai Anda bangunkan. Tidak ada yang mengakhirinya sendiri.", wakesIn: (span) => `Bangun sendiri ${{ "8h": "8 jam", "1d": "1 hari", "3d": "3 hari" }[span]} lagi.`,
    wakesAt: (at) => `Bangun sendiri pukul ${at ?? "yang Anda pilih"}.`,
    advanced: "Lanjutan", keepGoing: "Lanjutkan setelah manager berhenti: paling banyak", rounds: "putaran lagi sehari",
    roundsHelp: "Saat manager selesai, ia disuruh bekerja lagi sebanyak ini dalam sehari agar malamnya tidak terbuang. Hitungan mulai lagi tengah malam.",
    roundsBad: (max) => `Isi angka bulat dari 0 sampai ${max}.`,
    projectScope: "Kebijakan lingkup proyek pindah ke lingkup pengguna selama malam itu dan kembali saat Anda bangun.",
    commits: "Manager boleh mengubah dan commit di proyek ini; skrip build, tes, atau git hook yang diubah bisa menjalankan perintah secara tidak langsung — periksa commit semalam saat Anda bangun.",
    starting: "Memulai…", start: "Mulai mode tidur",
  },
);
export const SLEEP_COPY = SAY("en").copy;
export const SLEEP_SCOPE_TEXT = SAY("en").scope;
export const SLEEP_SCOPE_HELP = SAY("en").scopeHelp;
const FOCUS = "focus-ring";

const span = (key: "open" | "8h" | "1d" | "3d", body: { until: string } | { for: string }) => ({ key, body, get label() { return SAY().spans[key]; } });
/** Ways to sleep without a wake time: no end, or a length. Sent as `until` or `for` of PUT /api/policy/sleep. */
export const SLEEP_SPANS = [span("open", { until: "off" }), span("8h", { for: "8h" }), span("1d", { for: "1d" }), span("3d", { for: "3d" })];
export type SleepWhen = { until: string } | { for: string };

interface Props { policy: PolicyResponse; busy: boolean; onStart: (when: SleepWhen, maxContinues: number, scope: SleepScope) => void }

/** Sleep mode start form: wake time with quick chips, a preview of the night, extra rounds under Advanced. */
export function SleepForm({ policy, busy, onStart }: Props) {
  const id = useId();
  const [until, setUntil] = useState(MORNING);
  const [span, setSpan] = useState<number | null>(null); // index into SLEEP_SPANS; null = the wake time above
  const t = SAY();
  const picked = span === null ? null : SLEEP_SPANS[span]!.key;
  const [turns, setTurns] = useState(String(SLEEP_DEFAULT_CONTINUES));
  const [scope, setScope] = useState<SleepScope>(SLEEP_DEFAULT_SCOPE);
  const n = Number(turns);
  const turnsOk = turns.trim() !== "" && Number.isInteger(n) && n >= 0 && n <= SLEEP_MAX_CONTINUES;
  const blocker = sleepBlocker(policy);
  return (
    <form className="flex flex-col gap-3" onSubmit={(e) => { e.preventDefault(); if (!blocker && turnsOk && (span !== null || until)) onStart(span === null ? { until } : SLEEP_SPANS[span]!.body, n, scope); }}>
      <p className="text-sm text-muted-foreground">{t.copy}</p>
      <div className="flex flex-col gap-2">
        <label className="text-sm" htmlFor={`${id}-until`}>{t.wakeAt}</label>
        <div className="flex flex-wrap items-center gap-2">
          <Input id={`${id}-until`} type="time" required value={until} onChange={(e) => { setUntil(e.target.value); setSpan(null); }} className="w-32 max-sm:min-h-11" />
          {wakeChips().map((c) => (
            <Button key={c.label} type="button" size="sm" variant={span === null && until === c.value ? "secondary" : "outline"} aria-pressed={span === null && until === c.value} className="max-sm:min-h-11"
              onClick={() => { setUntil(c.value); setSpan(null); }}>{c.label}</Button>
          ))}
        </div>
        <div className="flex flex-wrap items-center gap-2" role="group" aria-label={t.noWakeTime}>
          {SLEEP_SPANS.map((c, i) => (
            <Button key={c.label} type="button" size="sm" variant={span === i ? "secondary" : "outline"} aria-pressed={span === i} className="max-sm:min-h-11"
              onClick={() => setSpan(i)}>{c.label}</Button>
          ))}
        </div>
      </div>
      <fieldset className="flex flex-col gap-2">
        <legend className="mb-2 text-sm">{t.applyTo}</legend>
        <div className="grid gap-2 md:grid-cols-2" role="radiogroup" aria-label={t.applyTo} aria-describedby={`${id}-scope-help`}>
          {(["managers", "all"] as const).map((k) => (
            <Choice key={k} name={`${id}-scope`} checked={scope === k} onChange={() => setScope(k)} title={t.scope[k][0]}
              badge={k === SLEEP_DEFAULT_SCOPE ? t.recommended : undefined} text={t.scope[k][1]} />
          ))}
        </div>
        <p id={`${id}-scope-help`} className="text-xs text-muted-foreground">{t.scopeHelp}</p>
      </fieldset>
      <ul className="flex list-disc flex-col gap-1 pl-5 text-sm" aria-label={t.overnight}>
        <li>{policy.protect === "off" ? t.protectOff : t.saved}</li>
        <li>{picked === "open" ? t.endless : picked ? t.wakesIn(picked) : t.wakesAt(until || null)}</li>
      </ul>
      <details className="text-sm">
        <summary className={`min-h-11 cursor-pointer py-2 text-muted-foreground sm:min-h-0 ${FOCUS}`}>{t.advanced}</summary>
        <div className="mt-2 flex flex-col gap-2">
          <label htmlFor={`${id}-turns`} className="flex flex-wrap items-center gap-2">
            {t.keepGoing}
            <Input id={`${id}-turns`} type="number" min={0} max={SLEEP_MAX_CONTINUES} step={1} inputMode="numeric" value={turns} aria-invalid={!turnsOk}
              aria-describedby={`${id}-turns-help`} className="w-20 max-sm:min-h-11" onChange={(e) => setTurns(e.target.value)} />
            {t.rounds}
          </label>
          <p id={`${id}-turns-help`} className="text-xs text-muted-foreground">
            {turnsOk ? t.roundsHelp : t.roundsBad(SLEEP_MAX_CONTINUES)}
          </p>
          <ul className="flex list-disc flex-col gap-1 pl-5 text-xs text-muted-foreground">
            {scope === "all" && <li>{t.projectScope}</li>}
            <li>{t.commits}</li>
          </ul>
        </div>
      </details>
      <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-end">
        {blocker && <p className="text-xs text-muted-foreground">{blocker}.</p>}
        <Button type="submit" disabled={busy || !!blocker || !turnsOk || (span === null && !until)} className="max-sm:min-h-11 max-sm:w-full">{busy ? t.starting : t.start}</Button>
      </div>
    </form>
  );
}
