import { useState } from "react";
import { Play } from "lucide-react";
import { Button } from "@/components/ui/button.tsx";
import { Input } from "@/components/ui/input.tsx";
import { startManager, whyOf } from "@/lib/managers.client.ts";

interface Props {
  /** Agent file the division's manager runs as (`manager` or `<id>-manager`). */
  agent: string;
  divisionName: string;
}

/** "Start manager" for one division: asks for the project folder, starts the manager with the division's agent, opens it. */
export function DivisionStart({ agent, divisionName }: Props) {
  const [open, setOpen] = useState(false);
  const [cwd, setCwd] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function start() {
    setBusy(true);
    setError(null);
    try {
      const m = await startManager({ cwd: cwd.trim(), agent });
      location.hash = `#/managers/${encodeURIComponent(m.id)}`;
    } catch (err) {
      setError(whyOf(err));
    } finally {
      setBusy(false);
    }
  }

  if (!open) {
    return <Button size="sm" variant="outline" onClick={() => setOpen(true)}><Play aria-hidden />Start manager<span className="sr-only"> for {divisionName}</span></Button>;
  }
  return (
    <form className="flex w-full flex-col gap-2" onSubmit={(e) => { e.preventDefault(); void start(); }}>
      <label className="flex flex-col gap-1 text-[13px]">
        <span className="text-muted-foreground">Project folder for the {divisionName} manager</span>
        <Input value={cwd} onChange={(e) => setCwd(e.target.value)} placeholder="/path/to/project" autoFocus spellCheck={false} />
      </label>
      {error && <p role="alert" className="text-xs text-tone-danger-fg">{error}</p>}
      <div className="flex gap-2">
        <Button type="submit" size="sm" disabled={busy || !cwd.trim()}>{busy ? "Starting…" : "Start"}</Button>
        <Button type="button" size="sm" variant="ghost" onClick={() => setOpen(false)}>Cancel</Button>
      </div>
    </form>
  );
}
