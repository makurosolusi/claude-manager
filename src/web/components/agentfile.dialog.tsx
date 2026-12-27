import { useEffect, useRef, useState } from "react";
import { lazyPage } from "@/lib/lazy.page.tsx";
import { type AgentFileOffer, installAgentFileListeners, onAgentFileOffer } from "@/lib/agentfile.drop.ts";

// Shown only once a file is offered: downloaded right after first paint (lazy.page.tsx). The listeners stay in the first load.
const AgentFileDialog = lazyPage("AgentFileDialog", () => import("@/components/agentfile.confirm.tsx").then((m) => m.AgentFileDialog), { quiet: true });

/** Mounted once in the app shell: takes dropped, picked and app-opened agent files one at a time into the install dialog. */
export function AgentFileHost() {
  const [queue, setQueue] = useState<{ id: number; offer: AgentFileOffer }[]>([]);
  const next = useRef(0);
  useEffect(() => {
    // Listen for offers first: the native pull in installAgentFileListeners may answer at once (a cold start).
    const stopOffers = onAgentFileOffer((offer) => setQueue((q) => [...q, { id: next.current++, offer }]));
    const stopListeners = installAgentFileListeners();
    return () => { stopOffers(); stopListeners(); };
  }, []);
  const current = queue[0];
  if (!current) return null;
  return <AgentFileDialog key={current.id} offer={current.offer} onClose={() => setQueue((q) => q.slice(1))} />;
}
