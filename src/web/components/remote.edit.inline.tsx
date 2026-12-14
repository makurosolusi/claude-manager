import { useState } from "react";
import { FieldHint } from "@/components/field.hint.tsx";
import type { Notify } from "@/components/remote.toasts.tsx";
import { Button } from "@/components/ui/button.tsx";
import { Input } from "@/components/ui/input.tsx";
import { couldnt } from "@/lib/error.copy.ts";
import type { NodeSummary } from "@/lib/nodes.client.ts";
import { editRemote } from "@/lib/remotes.client.ts";
import { editPatch, editProblem, type RemoteEditForm } from "@/lib/remotes.edit.ts";
import { REMOTE_HELP } from "@/lib/remotes.help.ts";

const formOf = (n: NodeSummary): RemoteEditForm => ({ name: n.name, alias: n.alias, localPort: n.remote ? String(n.remote.localPort) : "" });

/** Name, ssh address and tunnel port of a remote, edited in place; server errors (port in use, name taken) stay beside the fields. */
export function RemoteEditInline({ node, notify, onSaved, onCancel }: { node: NodeSummary; notify: Notify; onSaved: () => void; onCancel: () => void }) {
  const [form, setForm] = useState(() => formOf(node));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const hasTunnel = !!node.remote;
  const problem = editProblem(form, hasTunnel);
  const patch = editPatch({ name: node.name, alias: node.alias, localPort: node.remote?.localPort ?? null }, form);
  const save = async () => {
    setBusy(true);
    setError(null);
    try {
      const r = await editRemote(node.name, patch);
      notify(r.warning ? "warning" : "success", r.warning ?? `Saved ${form.name.trim()}`);
      onSaved();
    } catch (e) {
      setError(couldnt("save the remote", e instanceof Error ? e.message : String(e)));
    } finally {
      setBusy(false);
    }
  };
  const field = (label: string, key: keyof RemoteEditForm, help: string, mono = false) => (
    <label className="flex min-w-0 flex-1 basis-40 flex-col gap-1 text-xs"><span className="flex items-center gap-1">{label}<FieldHint text={help} label={label} /></span>
      <Input value={form[key]} onChange={(e) => setForm((f) => ({ ...f, [key]: e.target.value }))} disabled={busy} autoComplete="off" spellCheck={false} inputMode={key === "localPort" ? "numeric" : undefined} className={mono ? "font-mono max-sm:min-h-11" : "max-sm:min-h-11"} />
    </label>
  );
  return (
    <form onSubmit={(e) => { e.preventDefault(); if (!problem && Object.keys(patch).length) void save(); }} className="flex flex-col gap-2 rounded-md border bg-muted/30 p-2">
      <div className="flex flex-wrap gap-2">
        {field("Name", "name", "The name shown here and used by the nodes and remotes commands.")}
        {field("SSH address", "alias", REMOTE_HELP.sshAddress, true)}
        {hasTunnel && field("Local port", "localPort", REMOTE_HELP.localPort, true)}
      </div>
      {problem && <p className="text-xs text-muted-foreground">{problem}</p>}
      {error && <p role="alert" className="break-words text-sm text-tone-danger-fg">{error}</p>}
      <div className="flex gap-2">
        <Button type="submit" size="sm" disabled={busy || problem !== null || Object.keys(patch).length === 0}>{busy ? "Saving…" : "Save"}</Button>
        <Button type="button" size="sm" variant="ghost" disabled={busy} onClick={onCancel}>Cancel</Button>
      </div>
    </form>
  );
}
