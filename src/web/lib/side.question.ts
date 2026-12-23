// The one side question of a chat (C27): asked beside the work, answered in a panel of its own, gone when it is closed.
import { useEffect, useRef, useState } from "react";
import { askAside, whyOf } from "./managers.client.ts";

export interface Aside { question: string; answer?: string; costUsd?: number; error?: string }

export function useSideQuestion(id: string) {
  const [aside, setAside] = useState<Aside | null>(null);
  const run = useRef<AbortController | null>(null);
  const close = () => { run.current?.abort(); run.current = null; setAside(null); };
  /** Asks; a question that still runs is ended first, so there is one at a time. */
  const ask = (question: string) => {
    run.current?.abort();
    const mine = (run.current = new AbortController());
    setAside({ question });
    const settle = (a: Aside) => { if (run.current === mine) setAside(a); };
    askAside(id, question, mine.signal).then((r) => settle({ question, ...r }), (e: unknown) => settle({ question, error: whyOf(e) }));
  };
  useEffect(() => () => run.current?.abort(), []);
  return { aside, running: !!aside && aside.answer === undefined && aside.error === undefined, ask, close };
}
