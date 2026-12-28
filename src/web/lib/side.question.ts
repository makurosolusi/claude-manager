// The one side question of a chat (C27): asked beside the work, answered in a panel of its own, gone when it is closed.
import { useEffect, useRef, useState } from "react";
import type { NeedTopic } from "./companion.focus.ts";
import { askAside, whyOf } from "./managers.client.ts";

/** `about`: the item of "Waiting for you" the question is about. */
export interface Aside { question: string; about?: NeedTopic; answer?: string; costUsd?: number; error?: string }

export function useSideQuestion(id: string) {
  const [aside, setAside] = useState<Aside | null>(null);
  const run = useRef<AbortController | null>(null);
  const last = useRef<[sent: string, shown: string, about?: NeedTopic]>(null);
  const close = () => { run.current?.abort(); run.current = null; setAside(null); };
  /** Asks `sent`; a question that still runs is ended first, so there is one at a time. `question`: what he reads as his question, when more is sent than his words. */
  const ask = (sent: string, question = sent, about?: NeedTopic) => {
    run.current?.abort();
    const mine = (run.current = new AbortController());
    last.current = [sent, question, about];
    const asked: Aside = { question, about };
    setAside(asked);
    const settle = (a: Aside) => { if (run.current === mine) setAside(a); };
    askAside(id, sent, mine.signal).then((r) => settle({ ...asked, ...r }), (e: unknown) => settle({ ...asked, error: whyOf(e) }));
  };
  /** The last question once more, as it was sent. */
  const again = () => { if (last.current) ask(...last.current); };
  useEffect(() => () => run.current?.abort(), []);
  return { aside, running: !!aside && aside.answer === undefined && aside.error === undefined, ask, again, close };
}
