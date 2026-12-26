// Apart from feedback.client, which is part of the first load: only the Inbox and Settings pages draw the whole view.
import { useEffect, useState } from "react";
import { getFeedback, type FeedbackView } from "./feedback.client.ts";

/** The feedback view, re-read whenever `tick` changes. */
export function useFeedback(tick: number): { data: FeedbackView | undefined; error: Error | undefined } {
  const [state, setState] = useState<{ data: FeedbackView | undefined; error: Error | undefined }>({ data: undefined, error: undefined });
  useEffect(() => {
    const ctrl = new AbortController();
    getFeedback(ctrl.signal).then(
      (data) => setState({ data, error: undefined }),
      (error: unknown) => { if (!ctrl.signal.aborted) setState((s) => ({ data: s.data, error: error instanceof Error ? error : new Error(String(error)) })); },
    );
    return () => ctrl.abort();
  }, [tick]);
  return state;
}

/** How many reports are new, re-read whenever `tick` changes; undefined until the first answer. */
export const useNewCount = (tick: number): number | undefined => useFeedback(tick).data?.newCount;
