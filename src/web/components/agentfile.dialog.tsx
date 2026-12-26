import { useEffect, useRef, useState } from "react";
import type { DivisionsResponse, DivisionView } from "../../server/divisions.types.ts";
import { lazyPage } from "@/lib/lazy.page.tsx";
import { ConfirmDialog } from "@/components/confirm.dialog.tsx";
import { pickableDivisions } from "@/components/division.choice.tsx";
import { toFailure } from "@/lib/agent.write.ts";
import { installAgentFile, previewAgentFile, type PlanView } from "@/lib/agentfile.client.ts";
import { AGENTS_CHANGED_EVENT, type AgentFileOffer, installAgentFileListeners, onAgentFileOffer } from "@/lib/agentfile.drop.ts";
import {
  blockReason, confirmLabelOf, doneText, installChoice, isHire, isRefusal, NO_CHOICES, titleOf, type Choices,
} from "@/lib/agentfile.plan.ts";
import { getJson } from "@/lib/api.client.ts";
import { ApiWriteError } from "@/lib/api.write.ts";

// Shown only once a file is offered: downloaded right after first paint (lazy.page.tsx).
const AgentFileBody = lazyPage("AgentFileBody", () => import("@/components/agentfile.body.tsx").then((m) => m.AgentFileBody), { quiet: true });

type View =
  | { phase: "loading" }
  | { phase: "error"; text: string }
  | { phase: "plan"; plan: PlanView; etag: string }
  | { phase: "done"; name: string; text: string };

const STALE = "Your agents changed while this was open. Close it and open the file again.";
const errorText = (err: unknown): string => (err instanceof ApiWriteError && err.status === 412 ? STALE : toFailure(err).text);

/** One offered file: checks it on the server, shows what installing it does, installs on Confirm. */
function AgentFileDialog({ offer, onClose }: { offer: AgentFileOffer; onClose: () => void }) {
  const [view, setView] = useState<View>(offer.error === undefined ? { phase: "loading" } : { phase: "error", text: offer.error });
  const [choices, setChoices] = useState<Choices>(NO_CHOICES);
  const [divisions, setDivisions] = useState<DivisionView[] | null | Error>(null);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const alive = useRef(true);
  // Set again on mount: StrictMode runs an effect, its cleanup, then the effect once more.
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);

  useEffect(() => {
    if (offer.error !== undefined) return;
    // One read gives the etag the install will be checked against and the teams a hire can join.
    getJson<DivisionsResponse>("/api/divisions")
      .then(async (d) => {
        const plan = await previewAgentFile(offer.text, d.etag);
        if (!alive.current) return;
        setDivisions(pickableDivisions(d.items));
        setView({ phase: "plan", plan, etag: d.etag });
      })
      .catch((err: unknown) => { if (alive.current) setView({ phase: "error", text: errorText(err) }); });
  }, [offer]);

  async function confirm() {
    if (view.phase !== "plan") return;
    setBusy(true);
    setFailure(null);
    try {
      const r = await installAgentFile(offer.text!, installChoice(view.plan, choices), view.etag);
      window.dispatchEvent(new Event(AGENTS_CHANGED_EVENT));
      if (alive.current) setView({ phase: "done", name: r.name, text: doneText(view.plan, r, choices.picked) });
    } catch (err) {
      // A stale etag or a refusal under the lock: say so here, the owner can close and open the file again.
      if (alive.current) setFailure(errorText(err));
    } finally {
      if (alive.current) setBusy(false);
    }
  }

  const plan = view.phase === "plan" ? view.plan : null;
  const terminal = view.phase === "error" || (plan !== null && isRefusal(plan));
  return (
    <ConfirmDialog
      open busy={busy} onCancel={onClose}
      title={view.phase === "done" ? `Installed ${view.name}` : plan ? titleOf(plan) : view.phase === "error" ? "Can't install this file" : "Checking the file…"}
      cancelLabel={view.phase === "done" || terminal ? "Close" : "Cancel"}
      confirmLabel={view.phase === "done" ? "View agent" : plan ? confirmLabelOf(plan, choices) : "Install"}
      confirmDisabled={view.phase === "done" ? false : !plan || terminal || blockReason(plan, choices) !== null}
      onConfirm={() => { if (view.phase === "done") { location.hash = `#/agents/${encodeURIComponent(view.name)}`; onClose(); } else void confirm(); }}
      body={
        <div className="flex flex-col gap-3">
          <p className="text-xs">{offer.name}</p>
          {view.phase === "loading" && <p role="status">Checking the file…</p>}
          {view.phase === "error" && <p role="alert" className="text-tone-danger-fg">{view.text}</p>}
          {view.phase === "done" && <p role="status" className="text-foreground">{view.text}</p>}
          {plan && <AgentFileBody plan={plan} choices={choices} onChoices={setChoices} divisions={isHire(plan) ? divisions : null} />}
          {failure && <p role="alert" className="text-tone-danger-fg">{failure}</p>}
        </div>
      }
    />
  );
}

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
