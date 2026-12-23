import { useEffect, useState } from "react";
import type { Draft } from "@/components/request.similar.tsx";
import { usualFor, usualLine } from "@/lib/request.usual.ts";

/** Looked for once he pauses, not at every key. */
const PAUSE_MS = 600;

/** One quiet line above the message box while he writes a big piece of work: what that kind usually takes in this project. */
export function UsualRequest({ draft, project }: { draft: Draft; project: string | undefined }) {
  const [line, setLine] = useState<string | null>(null);
  useEffect(() => {
    if (!project) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let asked = 0;
    const off = draft.listen((text) => {
      clearTimeout(timer);
      const n = ++asked;
      if (!text.trim()) { setLine(null); return; }
      timer = setTimeout(() => {
        usualFor(project, Date.now()).then((usual) => { if (n === asked) setLine(usualLine(text, usual)); }, (e: unknown) => console.warn("usual times not read", e));
      }, PAUSE_MS);
    });
    return () => { off(); clearTimeout(timer); asked++; setLine(null); };
  }, [draft, project]);
  return line && <p role="status" title="Measured from finished requests of this kind in this project" className="px-2 text-xs text-muted-foreground">{line}</p>;
}
