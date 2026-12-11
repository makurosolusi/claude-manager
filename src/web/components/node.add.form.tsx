import { useState, type FormEvent } from "react";
import { Button } from "@/components/ui/button.tsx";
import { Input } from "@/components/ui/input.tsx";
import { couldnt } from "@/lib/error.copy.ts";
import { addNode } from "@/lib/nodes.client.ts";

/** Name and SSH alias of a new node; the server checks the remote, joins it and stores it. */
export function NodeAddForm({ onAdded }: { onAdded: () => void }) {
  const [name, setName] = useState("");
  const [alias, setAlias] = useState("");
  const [busy, setBusy] = useState(false);
  const [line, setLine] = useState<{ text: string; bad: boolean } | null>(null);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setLine({ text: "Checking the node over SSH… this can take a minute.", bad: false });
    try {
      const r = await addNode(name.trim(), alias.trim());
      setName("");
      setAlias("");
      setLine({ text: r.warning ? `Added ${r.node.name}. ${r.warning}` : `Added ${r.node.name}.`, bad: false });
      onAdded();
    } catch (err) {
      setLine({ text: couldnt("add the node", err instanceof Error ? err.message : String(err)), bad: true });
    } finally {
      setBusy(false);
    }
  };

  return (
    <form onSubmit={(e) => void submit(e)} className="flex flex-col gap-2">
      <div className="flex flex-wrap items-end gap-2">
        <label className="flex flex-col gap-1 text-sm">Name
          <Input value={name} onChange={(e) => setName(e.target.value)} disabled={busy} autoComplete="off" spellCheck={false} placeholder="build-box" />
        </label>
        <label className="flex flex-col gap-1 text-sm">SSH alias
          <Input value={alias} onChange={(e) => setAlias(e.target.value)} disabled={busy} autoComplete="off" spellCheck={false} placeholder="host from ~/.ssh/config" />
        </label>
        <Button type="submit" className="max-sm:min-h-11" disabled={busy || !name.trim() || !alias.trim()}>{busy ? "Adding…" : "Add node"}</Button>
      </div>
      {line && <p role={line.bad ? "alert" : "status"} className={`text-sm ${line.bad ? "text-tone-danger-fg" : "text-muted-foreground"}`}>{line.text}</p>}
    </form>
  );
}
