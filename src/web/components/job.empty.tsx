import { ArrowRight, CalendarClock, Plus, Repeat, Send } from "lucide-react";
import { Button } from "@/components/ui/button.tsx";
import { exampleJobs, type JobForm } from "@/lib/job.form.model.ts";
import { words } from "../../lang/lang.ts";

const SAY = words(
  {
    title: "Create your first job", what: "A job hands an agent a brief and runs it on a schedule or in a loop, on its own, within the limits you set. Runs never push or deploy.",
    newJob: "New job", examples: "Examples", use: "Use this example",
  },
  {
    title: "Buat tugas terjadwal pertama", what: "Tugas terjadwal memberi agent sebuah pengarahan, lalu menjalankannya sesuai jadwal atau berulang, sendiri, dalam batas yang Anda tetapkan. Tidak pernah melakukan push atau deploy.",
    newJob: "Tugas terjadwal baru", examples: "Contoh", use: "Pakai contoh ini",
  },
);

const ICONS = [CalendarClock, Send, Repeat];

/** The Jobs page with no jobs: what a job is, a Create button, and two examples that open the form filled in. */
export function JobsEmpty({ canWrite, onStart }: { canWrite: boolean; onStart: (initial?: Partial<JobForm>) => void }) {
  const t = SAY();
  return (
    <section aria-labelledby="jobs-empty-h" className="flex flex-col items-center gap-6 rounded-lg border border-dashed px-4 py-10 text-center sm:px-8">
      <div className="flex max-w-md flex-col items-center gap-2">
        <h2 id="jobs-empty-h" className="text-lg font-semibold">{t.title}</h2>
        <p className="text-sm text-muted-foreground">{t.what}</p>
        {canWrite && <Button className="mt-2 max-sm:min-h-11" onClick={() => onStart()}><Plus aria-hidden />{t.newJob}</Button>}
      </div>
      <ul className="grid w-full max-w-2xl grid-cols-1 gap-3 text-left sm:grid-cols-2" aria-label={t.examples}>
        {exampleJobs().map((x, i) => {
          const Icon = ICONS[i] ?? CalendarClock;
          const body = (
            <>
              <span className="flex items-center gap-2 font-medium"><Icon aria-hidden className="size-4 text-muted-foreground" />{x.title}</span>
              <span className="text-sm text-muted-foreground">{x.text}</span>
              {canWrite && <span className="mt-auto flex items-center gap-1 pt-1 text-xs font-medium">{t.use}<ArrowRight aria-hidden className="size-3.5" /></span>}
            </>
          );
          return (
            <li key={x.title} className="flex">
              {canWrite
                ? <button type="button" onClick={() => onStart(x.form)} className="flex min-h-11 w-full flex-col gap-1.5 rounded-lg border bg-card p-4 text-left outline-hidden hover:bg-surface-hover focus-visible:ring-[3px] focus-visible:ring-ring/50">{body}</button>
                : <div className="flex w-full flex-col gap-1.5 rounded-lg border bg-card p-4">{body}</div>}
            </li>
          );
        })}
      </ul>
    </section>
  );
}
