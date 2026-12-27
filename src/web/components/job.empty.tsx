import { useState } from "react";
import { AskBox } from "@/components/job.ask.box.tsx";
import { canRead, loadSentence } from "@/lib/job.ask.ts";
import { words } from "../../lang/lang.ts";

const SAY = words(
  { title: "Nothing scheduled yet", what: "Write what you want and when, and it happens by itself." },
  { title: "Belum ada jadwal", what: "Tulis apa yang Anda mau dan kapan, lalu berjalan sendiri." },
);

/** The Schedule page with no jobs: the sentence box itself. `onRead` opens the sheet, which reads it. */
export function JobsEmpty({ canWrite, onRead }: { canWrite: boolean; onRead: (sentence: string) => void }) {
  const t = SAY();
  const [text, setText] = useState(loadSentence);
  const read = (sentence: string) => { if (canRead(sentence)) onRead(sentence.trim()); };
  return (
    <section aria-labelledby="jobs-empty-h" className="flex flex-col items-center gap-4 rounded-lg bg-card px-4 py-10 sm:px-8">
      <div className="flex max-w-md flex-col items-center gap-2 text-center">
        <h2 id="jobs-empty-h" className="text-lg font-semibold">{t.title}</h2>
        {canWrite && <p className="text-sm text-muted-foreground">{t.what}</p>}
      </div>
      {canWrite && <div className="w-full max-w-2xl min-w-0"><AskBox id="jobs-empty-sentence" text={text} reading={false} onText={setText} onRead={read} /></div>}
    </section>
  );
}
