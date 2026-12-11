import { useState } from "react";
import { RotateCcw } from "lucide-react";
import { ConfirmDialog } from "@/components/confirm.dialog.tsx";
import { NodeAddForm } from "@/components/node.add.form.tsx";
import { NodeCard } from "@/components/node.card.tsx";
import { PageHeader } from "@/components/page.header.tsx";
import { Panel } from "@/components/panel.tsx";
import { Button } from "@/components/ui/button.tsx";
import { useApi } from "@/lib/api.client.ts";
import { couldnt } from "@/lib/error.copy.ts";
import { NAV_ICON } from "@/lib/icon.map.ts";
import { NODES_PATH, removeNode, type NodeSummary } from "@/lib/nodes.client.ts";

export const NO_NODES = "No nodes yet. Add a machine you can reach over SSH and it reports here.";

/** `#/nodes`: remote machines the manager works with; add, see their state, read and ack their reports, switch attended mode, remove. No polling: Refresh and every action reload. */
export function NodesPage({ dataVersion }: { dataVersion: number }) {
  const [version, setVersion] = useState(0);
  const { data, error, loading } = useApi<{ nodes: NodeSummary[] }>(NODES_PATH, {}, dataVersion + version);
  const [removing, setRemoving] = useState<NodeSummary | null>(null);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const refresh = () => setVersion((n) => n + 1);
  const [liveTick, setLiveTick] = useState(0);
  const pressRefresh = () => { setLiveTick((n) => n + 1); refresh(); };
  const tick = dataVersion + version;

  const confirmRemove = async () => {
    if (!removing) return;
    setBusy(true);
    setProblem(null);
    try {
      const r = await removeNode(removing.name);
      if (r.warning) setProblem(r.warning);
      setRemoving(null);
      refresh();
    } catch (e) {
      setProblem(couldnt("remove the node", e instanceof Error ? e.message : String(e)));
      setRemoving(null);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="flex flex-col gap-4">
      <PageHeader icon={NAV_ICON.nodes} title="Nodes" description="Remote machines that report to this one. Their reports are text they wrote, shown as data."
        actions={<Button variant="outline" className="max-sm:min-h-11" disabled={loading} onClick={pressRefresh}><RotateCcw aria-hidden />Refresh</Button>} />
      <Panel title="Add a node"><NodeAddForm onAdded={refresh} /></Panel>
      <Panel title="Nodes" count={data?.nodes.length}>
        {error && !data ? <p role="alert" className="text-sm text-tone-danger-fg">{couldnt("load nodes", error.message)}</p>
          : !data ? <p className="text-sm text-muted-foreground">Loading…</p>
          : data.nodes.length === 0 ? <p className="text-sm text-muted-foreground">{NO_NODES}</p>
          : <ul className="flex flex-col gap-3">{data.nodes.map((n) => <NodeCard key={n.name} node={n} tick={tick} liveTick={liveTick} onChanged={refresh} onRemove={setRemoving} />)}</ul>}
        {problem && <p role="alert" className="text-sm text-tone-danger-fg">{problem}</p>}
      </Panel>
      <ConfirmDialog open={removing !== null} title="Remove this node?" destructive busy={busy} confirmLabel="Remove"
        body={<>{removing?.name} leaves the list and its unacknowledged reports are dropped. The remote machine is told to stop reporting if it can be reached.</>}
        onConfirm={() => void confirmRemove()} onCancel={() => setRemoving(null)} />
    </div>
  );
}
