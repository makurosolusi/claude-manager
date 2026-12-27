import { useState } from "react";
import { FieldHint } from "@/components/field.hint.tsx";
import type { Notify } from "@/components/remote.toasts.tsx";
import { Button } from "@/components/ui/button.tsx";
import { Input } from "@/components/ui/input.tsx";
import { COULDNT } from "@/lib/error.copy.ts";
import type { NodeSummary } from "@/lib/nodes.client.ts";
import { editRemote } from "@/lib/remotes.client.ts";
import { editPatch, editProblem, type RemoteEditForm } from "@/lib/remotes.edit.ts";
import { REMOTES_SAY } from "@/lib/remotes.words.ts";

const formOf = (n: NodeSummary): RemoteEditForm => ({ name: n.name, alias: n.alias, localPort: n.remote ? String(n.remote.localPort) : "" });

/** Name, ssh address and tunnel port of a remote, edited in place; server errors (port in use, name taken) stay beside the fields. */
export function RemoteEditInline({ node, notify, onSaved, onCancel }: { node: NodeSummary; notify: Notify; onSaved: () => void; onCancel: () => void }) {
  const [form, setForm] = useState(() => formOf(node));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const t = REMOTES_SAY();
  const hasTunnel = !!node.remote;
  const problem = editProblem(form, hasTunnel);
  const patch = editPatch({ name: node.name, alias: node.alias, localPort: node.remote?.localPort ?? null }, form);
  const save = async () => {
    setBusy(true);
    setError(null);
    try {
      const r = await editRemote(node.name, patch);
      notify(r.warning ? "warning" : "success", r.warning ?? t.saved(form.name.trim()));
      onSaved();
    } catch (e) {
      setError(COULDNT()(t.saveWhat, e instanceof Error ? e.message : String(e)));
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
    <form onSubmit={(e) => { e.preventDefault(); if (!problem && Object.keys(patch).length) void save(); }} className="flex flex-col gap-2 rounded-md bg-foreground/[0.04] p-2">
      <div className="flex flex-wrap gap-2">
        {field(t.name, "name", t.nameHelp)}
        {field(t.sshAddress, "alias", t.help.sshAddress, true)}
        {hasTunnel && field(t.localPort, "localPort", t.help.localPort, true)}
      </div>
      {problem && <p className="text-xs text-muted-foreground">{problem}</p>}
      {error && <p role="alert" className="break-words text-sm text-tone-danger-fg">{error}</p>}
      <div className="flex gap-2">
        <Button type="submit" size="sm" busy={busy && "write"} disabled={busy || problem !== null || Object.keys(patch).length === 0}>{busy ? t.saving : t.save}</Button>
        <Button type="button" size="sm" variant="ghost" disabled={busy} onClick={onCancel}>{t.cancel}</Button>
      </div>
    </form>
  );
}
