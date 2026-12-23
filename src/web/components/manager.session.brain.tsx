import { Save } from "lucide-react";
import { words } from "../../lang/lang.ts";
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

const SAY = words(
  {
    goal: "Goal", noGoal: "No goal yet.", tasks: "Open tasks", noTasks: "No open tasks.", decisions: "Recent decisions", noDecisions: "No decisions yet.",
    none: "No brain for this project yet. It fills in as this manager works.", loading: "Loading…", failed: "Couldn't load the brain.", open: "Open brain", checkpoint: "Checkpoint now",
  },
  {
    goal: "Tujuan", noGoal: "Belum ada tujuan.", tasks: "Tugas yang belum selesai", noTasks: "Tidak ada tugas yang belum selesai.", decisions: "Keputusan terbaru", noDecisions: "Belum ada keputusan.",
    none: "Belum ada brain untuk proyek ini. Isinya bertambah selagi manager ini bekerja.", loading: "Memuat…", failed: "Tidak bisa memuat brain.", open: "Buka brain", checkpoint: "Simpan checkpoint",
  },
);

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
      <Block title={SAY().goal} items={s.goal} empty={SAY().noGoal} />
      <Block title={SAY().tasks} items={s.tasks} empty={SAY().noTasks} />
      <Block title={SAY().decisions} items={s.decisions} empty={SAY().noDecisions} />
    </div>
  );
}

/** The Memory tab: summary, history, **Open brain**, and **Checkpoint now** (owner only). */
export function BrainPanel({ brainKey, managerId, readOnly, refresh, checkpointBusy, onCheckpoint, api }: BrainPanelProps) {
  const { load } = useBrain(brainKey ?? null, api, refresh);
  return (
    <div className="flex flex-col gap-3 p-4">
      {!brainKey || load.state === "none" ? (
        <p className="text-sm text-muted-foreground">{SAY().none}</p>
      ) : load.state === "ready" ? (
        <>
          <BrainSummary sections={load.view.sections} />
          {/* Undo and editing stay on the brain page, which handles a stale save. */}
          <BrainHistory items={load.history} readOnly busy={null} onUndo={() => {}} />
        </>
      ) : load.state === "loading" ? (
        <p role="status" className="text-sm text-muted-foreground">{SAY().loading}</p>
      ) : (
        <p role="alert" className="text-sm break-words text-tone-danger-fg">{SAY().failed}</p>
      )}
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
        {brainKey && <a href={hashHref(`/managers/brain/${encodeURIComponent(brainKey)}`, { m: managerId })} className={LINK}>{SAY().open}</a>}
        {!readOnly && (
          <Button size="sm" variant="outline" disabled={checkpointBusy} className="max-sm:min-h-11" onClick={onCheckpoint}>
            <Save aria-hidden /> {SAY().checkpoint}
          </Button>
        )}
      </div>
    </div>
  );
}
