import { Save } from "lucide-react";
import type { BrainItem, BrainSections } from "../../brain/brain.types.ts";
import { BrainHistory } from "@/components/brain.history.tsx";
import { Button } from "@/components/ui/button.tsx";
import type { BrainApi } from "@/lib/brain.client.ts";
import { brainSummary } from "@/lib/brain.model.ts";
import { useBrain } from "@/lib/brain.use.ts";
import { hashHref } from "@/lib/hash.route.ts";

export interface BrainPanelProps {
  /** The manager's project brain; undefined while the host has not reported one. */
  brainKey?: string;
  managerId: string;
  readOnly: boolean;
  /** Bumped on each "Brain updated" row so the summary refetches. */
  refresh: number;
  checkpointBusy: boolean;
  onCheckpoint: () => void;
  api?: BrainApi;
}

const LINK = "text-sm underline underline-offset-4 outline-hidden focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring max-sm:flex max-sm:min-h-11 max-sm:items-center";

function Block({ title, items, empty }: { title: string; items: BrainItem[]; empty: string }) {
  return (
    <section className="flex flex-col gap-1">
      <h3 className="text-xs font-semibold text-muted-foreground">{title}</h3>
      {items.length === 0 ? <p className="text-sm text-muted-foreground">{empty}</p> : (
        <ul className="flex flex-col gap-1">
          {items.map((i) => <li key={i.id} className="line-clamp-3 text-sm break-words">{i.text}</li>)}
        </ul>
      )}
    </section>
  );
}

/** Goal, open tasks and the last five decisions; text only, never HTML. */
export function BrainSummary({ sections }: { sections: BrainSections }) {
  const s = brainSummary(sections);
  return (
    <div className="flex flex-col gap-3">
      <Block title="Goal" items={s.goal} empty="No goal yet." />
      <Block title="Open tasks" items={s.tasks} empty="No open tasks." />
      <Block title="Recent decisions" items={s.decisions} empty="No decisions yet." />
    </div>
  );
}

/** The Memory tab: summary, history, **Open brain**, and **Checkpoint now** (owner only). */
export function BrainPanel({ brainKey, managerId, readOnly, refresh, checkpointBusy, onCheckpoint, api }: BrainPanelProps) {
  const { load } = useBrain(brainKey ?? null, api, refresh);
  return (
    <div className="flex flex-col gap-3 p-4">
      {!brainKey || load.state === "none" ? (
        <p className="text-sm text-muted-foreground">No brain for this project yet. It fills in as this manager works.</p>
      ) : load.state === "ready" ? (
        <>
          <BrainSummary sections={load.view.sections} />
          {/* Undo and editing stay on the brain page, which handles a stale save. */}
          <BrainHistory items={load.history} readOnly busy={null} onUndo={() => {}} />
        </>
      ) : load.state === "loading" ? (
        <p role="status" className="text-sm text-muted-foreground">Loading…</p>
      ) : (
        <p role="alert" className="text-sm break-words text-tone-danger-fg">Couldn't load the brain.</p>
      )}
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
        {brainKey && <a href={hashHref(`/managers/brain/${encodeURIComponent(brainKey)}`, { m: managerId })} className={LINK}>Open brain</a>}
        {!readOnly && (
          <Button size="sm" variant="outline" disabled={checkpointBusy} className="max-sm:min-h-11" onClick={onCheckpoint}>
            <Save aria-hidden /> Checkpoint now
          </Button>
        )}
      </div>
    </div>
  );
}
