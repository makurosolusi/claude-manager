import { useEffect, useState } from "react";
import { CircleCheck } from "lucide-react";
import { words } from "../../lang/lang.ts";
import { fmtUsd } from "@/lib/format.ts";
import type { JobDone } from "@/components/job.form.tsx";
import { hostState } from "@/lib/system.status.ts";
import { Toast } from "@/components/toaster.tsx";
import { getJson } from "@/lib/api.client.ts";
import { hashHref } from "@/lib/hash.route.ts";
import { browserTimeZone, fmtRun } from "@/lib/job.schedule.ts";
import { jobTitle, kindLabel, runNowDone } from "@/lib/jobs.client.ts";
import { useInbox } from "@/lib/use.managers.ts";
import type { BudgetLevel } from "../../host/host.smart.types.ts";
import type { BudgetView } from "../../server/smart.budget.api.ts";

/** Why a Run now cannot start yet: the host is not running, or a budget (the global one, or the job's own day cap) holds it. */
export type RunWait = "host" | "budget" | "cap" | null;

/** The wait of a Run now; null when the host's next tick can start it, "pending" until the host and the budget are known. */
export function runWait(host: ReturnType<typeof hostState>, level: BudgetLevel | undefined, job: Pick<JobDone["job"], "spentToday" | "caps">, budgetKnown = true): RunWait | "pending" {
  if (host === "checking" || !budgetKnown) return "pending"; // neutral first, so the toast never flips from "starts" to "waiting"
  if (host === "down" || host === "stopped") return "host";
  if (level === "paused" || level === "runaway") return "budget";
  if (job.spentToday >= job.caps.usdPerDay) return "cap";
  return null;
}

const SAY = words(
  {
    title: { created: "created", edited: "saved", started: "starts within a minute", ran: "ran just now" },
    wait: { host: "will start when the host is running", budget: "is waiting for budget", cap: "can't run today: its daily limit is spent" },
    hostBack: (agent: string) => `${agent} runs once the host is back; start it from Managers.`,
    budgetLifts: (agent: string) => `${agent} runs once the budget pause lifts; no job starts while it holds.`,
    spent: (usd: number) => `Today's $${usd} limit for this job is spent: the host pauses it (budget) instead of running it.`,
    tick: (agent: string) => `${agent} runs on the host's next tick, within the job's limits.`,
    nextRun: (at: string) => `Next run ${at}.`, firstRun: (at: string) => `First run ${at}.`,
    requested: (name: string) => `Run requested for the ${name} job`, job: (name: string, what: string) => `The ${name} job ${what}`,
    checking: "Checking the host and the budget…", open: "Open job",
  },
  {
    title: { created: "dibuat", edited: "disimpan", started: "mulai dalam semenit", ran: "baru saja berjalan" },
    wait: { host: "akan mulai saat host berjalan", budget: "menunggu anggaran", cap: "tidak bisa berjalan hari ini: batas hariannya habis" },
    hostBack: (agent) => `${agent} berjalan setelah host aktif lagi; mulai dari halaman Managers.`,
    budgetLifts: (agent) => `${agent} berjalan setelah jeda anggaran dicabut; tidak ada jadwal yang mulai selama dijeda.`,
    spent: (usd) => `Batas ${fmtUsd(usd)} hari ini untuk jadwal ini sudah habis: host menjedanya (anggaran), bukan menjalankannya.`,
    tick: (agent) => `${agent} berjalan pada putaran host berikutnya, dalam batas jadwal ini.`,
    nextRun: (at) => `Berikutnya ${at}.`, firstRun: (at) => `Pertama kali ${at}.`,
    requested: (name) => `Jadwal ${name} diminta berjalan`, job: (name, what) => `Jadwal ${name} ${what}`,
    checking: "Memeriksa host dan anggaran…", open: "Buka jadwal",
  },
);

/** The toast line under the title: what the job does and when it next runs. */
export function doneText({ job, how }: JobDone, wait: RunWait = null): string {
  if (how === "ran") return runNowDone({ job, ran: true });
  const t = SAY();
  if (how === "started") {
    return wait === "host" ? t.hostBack(jobTitle(job))
      : wait === "budget" ? t.budgetLifts(jobTitle(job))
      : wait === "cap" ? t.spent(job.caps.usdPerDay)
      : t.tick(jobTitle(job));
  }
  const when = job.nextDueAt ? ` ${(how === "edited" ? t.nextRun : t.firstRun)(fmtRun(new Date(job.nextDueAt), browserTimeZone()))}` : "";
  return `${jobTitle(job)}: ${kindLabel(job)}.${when}`;
}

/** The budget as answered for this Run now, never a held one: the toast must not speak from an old level. Undefined until answered. */
function useBudgetNow(run: JobDone | null): { level?: BudgetLevel } | undefined {
  const [got, setGot] = useState<{ run: JobDone; level?: BudgetLevel }>();
  useEffect(() => {
    if (!run) return;
    const ctrl = new AbortController();
    getJson<BudgetView>("/api/budget", {}, ctrl.signal).then(
      (view) => setGot({ run, level: view.state.level }),
      (cause: unknown) => {
        if (ctrl.signal.aborted) return;
        console.warn(`budget check for job ${run.job.id} failed`, cause);
        setGot({ run }); // the toast goes on without a budget answer
      },
    );
    return () => ctrl.abort();
  }, [run]);
  return got && got.run === run ? got : undefined;
}

/** Floating toast after a create, an edit or a Run now; says plainly when a Run now has to wait, and a warning keeps it open. */
export function JobToast({ done, onClose, link = true }: { done: JobDone | null; onClose: () => void; link?: boolean }) {
  const { error, loaded } = useInbox();
  const budget = useBudgetNow(done?.how === "started" ? done : null);
  if (!done) return null;
  const t = SAY();
  const state = done.how === "started" ? runWait(hostState(error, loaded), budget?.level, done.job, !!budget) : null;
  const pending = state === "pending";
  const wait = pending ? null : state;
  return (
    <Toast tone={done.warning || wait ? "warning" : pending ? "info" : "success"} onClose={onClose}>
        <p className="flex items-center gap-1.5 font-medium"><CircleCheck aria-hidden className="size-4" />{done.said ?? (pending ? t.requested(jobTitle(done.job)) : t.job(jobTitle(done.job), wait ? t.wait[wait] : t.title[done.how]))}</p>
        <p className="text-xs break-words">{done.name ?? (pending ? t.checking : doneText(done, wait))}</p>
        {done.warning && <p className="mt-1 text-xs">{done.warning}</p>}
        {link && <a className="mt-1 inline-flex min-h-9 items-center underline underline-offset-2 max-sm:min-h-11" href={hashHref(`/jobs/${done.job.id}`)}>{t.open}</a>}
    </Toast>
  );
}
