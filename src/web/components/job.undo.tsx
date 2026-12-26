import { useCallback, useState } from "react";
import { Toast } from "@/components/toaster.tsx";
import { couldnt, COULDNT } from "@/lib/error.copy.ts";
import { undoRestores } from "@/lib/job.sentence.ts";
import { jobAction, jobSubject, type JobView } from "@/lib/jobs.client.ts";
import { words } from "../../lang/lang.ts";

const SAY = words(
  {
    paused: (name: string) => `Paused: ${name}.`, resumed: (name: string) => `Resumed: ${name}.`, undo: "Undo",
    failed: (name: string, why: string) => couldnt(`undo the change to ${name}`, why),
  },
  {
    paused: (name) => `Dijeda: ${name}.`, resumed: (name) => `Dilanjutkan: ${name}.`, undo: "Batalkan",
    failed: (name, why) => COULDNT("id")(`membatalkan perubahan pada ${name}`, why),
  },
);

/** The toast of a Pause or Resume. `answer` takes the job as it was before; `onChanged` runs after an Undo. */
export function useJobUndo(onChanged: () => void) {
  const [last, setLast] = useState<{ action: "pause" | "resume"; job: JobView; undo: boolean } | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const close = useCallback(() => setLast(null), []);
  const closeProblem = useCallback(() => setProblem(null), []);
  const answer = useCallback((action: "pause" | "resume", job: JobView) => {
    setProblem(null);
    setLast({ action, job, undo: undoRestores(action, job, Date.now()) });
  }, []);
  const undo = async (action: "pause" | "resume", job: JobView) => {
    try {
      await jobAction(action === "pause" ? "resume" : "pause", job.id);
      onChanged();
    } catch (e) {
      setProblem(SAY().failed(jobSubject(job), e instanceof Error ? e.message : String(e)));
    }
  };
  const t = SAY();
  const toast = (
    <>
      {last && (
        <Toast key={`${last.action}:${last.job.id}`} tone="success" onClose={close} action={last.undo ? { label: t.undo, onClick: () => void undo(last.action, last.job) } : undefined}>
          {(last.action === "pause" ? t.paused : t.resumed)(jobSubject(last.job))}
        </Toast>
      )}
      {problem && <Toast tone="danger" onClose={closeProblem}>{problem}</Toast>}
    </>
  );
  return { answer, toast };
}
