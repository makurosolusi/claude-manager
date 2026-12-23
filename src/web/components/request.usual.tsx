import { useEffect, useState } from "react";
import type { Draft } from "@/components/request.similar.tsx";
import { usualFor, usualLine } from "@/lib/request.usual.ts";
import { words } from "../../lang/lang.ts";
import type { UsualByKind } from "../../tasks/tasks.usual.kind.ts";

const SAY = words(
  { measured: "Measured from finished requests of this kind in this project" },
  { measured: "Diukur dari permintaan sejenis yang sudah selesai di proyek ini" },
);

/** Looked for once he pauses, not at every key. */
const PAUSE_MS = 600;

/** What the big piece of work he writes now usually takes in this project, or null. */
export function useUsual(draft: Draft, project: string | undefined): string | null {
  // What was measured, not its words: they are read at drawing, so they follow the language.
  const [asking, setAsking] = useState<{ text: string; usual: UsualByKind } | null>(null);
  useEffect(() => {
    if (!project) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let asked = 0;
    const off = draft.listen((text) => {
      clearTimeout(timer);
      const n = ++asked;
      if (!text.trim()) { setAsking(null); return; }
      timer = setTimeout(() => {
        usualFor(project, Date.now()).then((usual) => { if (n === asked) setAsking({ text, usual }); }, (e: unknown) => console.warn("usual times not read", e));
      }, PAUSE_MS);
    });
    return () => { off(); clearTimeout(timer); asked++; setAsking(null); };
  }, [draft, project]);
  return asking && usualLine(asking.text, asking.usual);
}

export const UsualLine = ({ line }: { line: string }) => (
  <p role="status" title={SAY().measured}className="px-2 text-xs text-muted-foreground">{line}</p>
);
