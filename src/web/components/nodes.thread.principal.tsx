import { useEffect, useState } from "react";
import { NodeThreadView } from "@/components/nodes.thread.tsx";
import { fetchPrincipalThread } from "@/lib/nodes.thread.ts";
import { THREAD_SAY } from "@/lib/nodes.words.ts";

/** On a node: "Conversation with <principal>", the node's own reports and what its principal (the laptop) sent. Renders nothing on a machine that is not a node. */
export function PrincipalThread({ now }: { now: number }) {
  const [principal, setPrincipal] = useState<string | null>(null);
  useEffect(() => {
    let alive = true;
    // A failed probe only hides the section: the page's own panels report real errors.
    fetchPrincipalThread({ limit: 1 }).then((p) => alive && setPrincipal(p.principal), () => alive && setPrincipal(null));
    return () => { alive = false; };
  }, []);
  if (principal === null) return null;
  return (
    <section aria-label={THREAD_SAY().withName(principal)} className="flex flex-col gap-2 rounded-md bg-foreground/[0.04] p-3">
      <h3 className="text-sm font-medium">{THREAD_SAY().withName(principal)}</h3>
      <NodeThreadView name={principal} unread={0} now={now} pager={(q) => fetchPrincipalThread(q)} peer={principal} />
    </section>
  );
}
