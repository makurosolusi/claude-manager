import { useEffect, useState } from "react";
import { ConfirmDialog } from "@/components/confirm.dialog.tsx";
import { FieldHint } from "@/components/field.hint.tsx";
import { Input } from "@/components/ui/input.tsx";
import { couldnt } from "@/lib/error.copy.ts";
import type { NodeSummary } from "@/lib/nodes.client.ts";
import { editRemote } from "@/lib/remotes.client.ts";
import { editPatch, editProblem, type RemoteEditForm } from "@/lib/remotes.edit.ts";
import { REMOTE_HELP } from "@/lib/remotes.help.ts";

const formOf = (n: NodeSummary): RemoteEditForm => ({ name: n.name, alias: n.alias, localPort: n.remote ? String(n.remote.localPort) : "" });

/** Edit a remote's name, ssh address and local tunnel port; server errors (port in use, name taken) show inline and keep the dialog open. */
export function RemoteEditDialog({ node, onClose, onSaved }: { node: NodeSummary | null; onClose: () => void; onSaved: (warning: string | null) => void }) {
  const [form, setForm] = useState<RemoteEditForm>({ name: "", alias: "", localPort: "" });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => { if (node) { setForm(formOf(node)); setError(null); } }, [node]);
  const hasTunnel = !!node?.remote;
  const problem = editProblem(form, hasTunnel);
  const set = (k: keyof RemoteEditForm) => (e: { target: { value: string } }) => setForm((f) => ({ ...f, [k]: e.target.value }));

  const save = async () => {
    if (!node) return;
    const patch = editPatch({ name: node.name, alias: node.alias, localPort: node.remote?.localPort ?? null }, form);
    if (Object.keys(patch).length === 0) { onClose(); return; }
    setBusy(true);
    setError(null);
    try {
      const r = await editRemote(node.name, patch);
      onSaved(r.warning);
    } catch (e) {
      setError(couldnt("save the remote", e instanceof Error ? e.message : String(e)));
    } finally {
      setBusy(false);
    }
  };

  const field = (label: string, key: keyof RemoteEditForm, help: string, mono = false) => (
    <label className="flex flex-col gap-1 text-sm"><span className="flex items-center gap-1.5">{label}<FieldHint text={help} label={label} /></span>
      <Input value={form[key]} onChange={set(key)} disabled={busy} autoComplete="off" spellCheck={false} inputMode={key === "localPort" ? "numeric" : undefined} className={mono ? "font-mono" : undefined} />
    </label>
  );
  return (
    <ConfirmDialog open={node !== null} title={`Edit ${node?.name ?? "remote"}`} confirmLabel="Save" busy={busy} confirmDisabled={problem !== null}
      body={<div className="flex flex-col gap-3">
        {field("Name", "name", "The name shown here and used by the nodes and remotes commands.")}
        {field("SSH address", "alias", REMOTE_HELP.sshAddress, true)}
        {hasTunnel && field("Local port", "localPort", REMOTE_HELP.localPort, true)}
        {problem && <p className="text-sm text-muted-foreground">{problem}</p>}
        {error && <p role="alert" className="break-words text-sm text-tone-danger-fg">{error}</p>}
      </div>}
      onConfirm={() => void save()} onCancel={onClose} />
  );
}
