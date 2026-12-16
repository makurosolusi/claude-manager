import { useCallback, useEffect, useState } from "react";
import { errorText, useApi } from "../lib/api.ts";
import { fmtDate } from "../lib/format.ts";
import type { Block, Intake, IntakeState } from "../lib/types.ts";
import { Button } from "../ui/button.tsx";
import { Input } from "../ui/input.tsx";
import { useNotify } from "./Toasts.tsx";

const STATES: { state: IntakeState; text: string }[] = [
  { state: "open", text: "Open: reports come in" },
  { state: "paused", text: "Paused: new reports are refused" },
  { state: "stopped", text: "Stopped: reports and readers are refused" },
];

/** The comma-separated project list of a form field as keys. */
export const splitList = (s: string): string[] => s.split(",").map((p) => p.trim()).filter(Boolean);

function Blocks() {
  const api = useApi();
  const notify = useNotify();
  const [blocks, setBlocks] = useState<Block[]>([]);
  const [kind, setKind] = useState<Block["kind"]>("project");
  const [value, setValue] = useState("");
  const [note, setNote] = useState("");
  const load = useCallback(() => api.call<{ blocks: Block[] }>("GET", "/v1/admin/blocks").then((r) => setBlocks(r.blocks)).catch((e: unknown) => notify({ text: errorText(e), tone: "error" })), [api, notify]);
  useEffect(() => { void load(); }, [load]);
  const add = async () => {
    try {
      // A project key is stored as it is; a sender id or address is hashed by the server (raw).
      await api.call("POST", "/v1/admin/blocks", { kind, note, ...(kind === "project" ? { value: value.trim() } : { raw: value.trim() }) });
      setValue("");
      setNote("");
      await load();
    } catch (e) {
      notify({ text: errorText(e), tone: "error" });
    }
  };
  const remove = async (b: Block) => {
    try {
      await api.call("DELETE", "/v1/admin/blocks", { kind: b.kind, value: b.value });
      await load();
    } catch (e) {
      notify({ text: errorText(e), tone: "error" });
    }
  };
  return (
    <div className="flex flex-col gap-2">
      <h2 className="text-base font-semibold">Blocks</h2>
      <p className="text-sm text-muted-foreground">A blocked sender, address or project still gets an "accepted" answer; nothing is stored.</p>
      <div className="flex flex-wrap gap-2">
        <select className="h-9 rounded-md border border-input bg-transparent px-2 text-sm" aria-label="Block kind" value={kind} onChange={(e) => setKind(e.target.value as Block["kind"])}>
          <option value="project">project</option>
          <option value="sender">sender id</option>
          <option value="ip">address</option>
        </select>
        <Input className="max-w-64" aria-label="Block value" placeholder={kind === "project" ? "project key" : "sender id or address"} value={value} onChange={(e) => setValue(e.target.value)} />
        <Input className="max-w-64" aria-label="Block note" placeholder="Note" value={note} onChange={(e) => setNote(e.target.value)} />
        <Button disabled={!value.trim()} onClick={() => void add()}>Block</Button>
      </div>
      <ul className="text-sm">
        {blocks.map((b) => (
          <li key={`${b.kind}:${b.value}`} className="flex items-center gap-2 py-1">
            <span className="font-medium">{b.kind}</span><code className="truncate">{b.value}</code>
            <span className="text-muted-foreground">{b.note} · {b.hits} hits{b.lastHitAt ? `, last ${fmtDate(b.lastHitAt)}` : ""}</span>
            <Button size="xs" variant="outline" onClick={() => void remove(b)}>Unblock</Button>
          </li>
        ))}
        {blocks.length === 0 && <li className="text-muted-foreground">No blocks.</li>}
      </ul>
    </div>
  );
}

/** Intake control (open, pause, stop; optionally for some projects, with a message) and the blocks. */
export function IntakeView({ onChanged }: { onChanged: () => void }) {
  const api = useApi();
  const notify = useNotify();
  const [intake, setIntake] = useState<Intake | null>(null);
  const [projects, setProjects] = useState("");
  useEffect(() => {
    api.call<Intake>("GET", "/v1/admin/intake").then((i) => { setIntake(i); setProjects(i.projects.join(", ")); }).catch((e: unknown) => notify({ text: errorText(e), tone: "error" }));
  }, [api, notify]);
  if (!intake) return <p className="text-muted-foreground">Loading…</p>;
  const save = async (state: IntakeState) => {
    try {
      const next = await api.call<Intake>("PUT", "/v1/admin/intake", { state, projects: state === "paused" ? splitList(projects) : [], message: intake.message });
      setIntake(next);
      notify({ text: `Intake is ${next.state}` });
      onChanged();
    } catch (e) {
      notify({ text: errorText(e), tone: "error" });
    }
  };
  return (
    <section className="flex flex-col gap-6">
      <div className="flex flex-col gap-2">
        <h2 className="text-base font-semibold">Intake</h2>
        <p className="text-sm">Now: <strong>{intake.state}</strong>{intake.projects.length > 0 && ` for ${intake.projects.join(", ")}`}</p>
        <Input className="max-w-lg" aria-label="Message" placeholder="Message shown to senders (200 characters)" maxLength={200} value={intake.message} onChange={(e) => setIntake({ ...intake, message: e.target.value })} />
        <Input className="max-w-lg" aria-label="Paused projects" placeholder="Pause only these projects (comma separated, empty means all)" value={projects} onChange={(e) => setProjects(e.target.value)} />
        <div className="flex flex-wrap gap-2">
          {STATES.map((s) => <Button key={s.state} variant={intake.state === s.state ? "default" : "outline"} onClick={() => void save(s.state)}>{s.text}</Button>)}
        </div>
      </div>
      <Blocks />
    </section>
  );
}
