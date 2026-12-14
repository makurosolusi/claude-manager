import { useState, type FormEvent } from "react";
import { CircleCheck, CircleX } from "lucide-react";
import { FieldHint } from "@/components/field.hint.tsx";
import type { Notify } from "@/components/remote.toasts.tsx";
import { Button } from "@/components/ui/button.tsx";
import { Input } from "@/components/ui/input.tsx";
import { couldnt } from "@/lib/error.copy.ts";
import { addRemote, testRemote, type SshTestResult } from "@/lib/remotes.client.ts";
import { REMOTE_HELP } from "@/lib/remotes.help.ts";
import { suggestName } from "@/lib/remotes.view.ts";

const msg = (e: unknown) => (e instanceof Error ? e.message : String(e));
type Step = "alias" | "testing" | "failed" | "named";

/** Adds a remote in three moves: type the ssh address, Test connection (a failure is explained with a fix), then name it and Save. */
export function RemoteAddWizard({ notify, onAdded, onClose }: { notify: Notify; onAdded: () => void; onClose: () => void }) {
  const [alias, setAlias] = useState("");
  const [name, setName] = useState("");
  const [step, setStep] = useState<Step>("alias");
  const [result, setResult] = useState<SshTestResult | null>(null);
  const [saving, setSaving] = useState(false);
  const testing = step === "testing";

  const test = async (e: FormEvent) => {
    e.preventDefault();
    if (!alias.trim() || testing) return;
    setStep("testing");
    try {
      const r = await testRemote(alias.trim());
      setResult(r);
      if (r.ok) { setName((n) => n || suggestName(alias)); setStep("named"); } else setStep("failed");
    } catch (err) {
      setResult(null);
      setStep("alias");
      notify("danger", couldnt("test the connection", msg(err)));
    }
  };
  const save = async (e: FormEvent) => {
    e.preventDefault();
    setSaving(true);
    try {
      const r = await addRemote(name.trim(), alias.trim());
      notify(r.warning ? "warning" : "success", r.warning ? `Added ${name.trim()}. ${r.warning}` : `Added ${name.trim()}`);
      onAdded();
      onClose();
    } catch (err) {
      notify("danger", couldnt("add the remote", msg(err)));
    } finally {
      setSaving(false);
    }
  };
  const reset = (v: string) => { setAlias(v); if (step !== "alias") { setStep("alias"); setResult(null); } };
  const st = result?.status;
  return (
    <section aria-label="Add a remote" className="flex flex-col gap-3 rounded-lg border bg-card p-3">
      <div className="flex items-center justify-between gap-2"><h2 className="text-sm font-semibold">Add a remote</h2><Button size="sm" variant="ghost" onClick={onClose}>Close</Button></div>
      <form onSubmit={(e) => void test(e)} className="flex flex-wrap items-end gap-2">
        <label className="flex min-w-0 flex-1 basis-56 flex-col gap-1 text-sm"><span className="flex items-center gap-1">1. SSH address<FieldHint text={REMOTE_HELP.sshAddress} label="SSH address" /></span>
          <Input value={alias} onChange={(e) => reset(e.target.value)} disabled={testing || saving} autoComplete="off" spellCheck={false} placeholder="build-box or me@10.0.0.5" className="font-mono max-sm:min-h-11" /></label>
        <Button type="submit" variant="outline" disabled={!alias.trim() || testing || saving}>{testing ? "Testing…" : "Test connection"}</Button>
      </form>
      <div aria-live="polite">
        {testing && <p className="text-sm text-muted-foreground">Connecting over SSH… this can take up to a minute.</p>}
        {step === "failed" && result && (
          <div role="alert" className="flex flex-col gap-1 rounded-md border border-tone-danger-border bg-tone-danger-bg p-2 text-sm text-tone-danger-fg">
            <p className="flex items-center gap-1.5 font-medium"><CircleX aria-hidden className="size-4" />{result.title}</p>
            {result.fix && <p>{result.fix}</p>}
            {result.detail && <p className="break-words font-mono text-xs opacity-80">{result.detail}</p>}
          </div>
        )}
        {step === "named" && (
          <p className="flex flex-wrap items-center gap-x-2 text-sm text-tone-success-fg"><CircleCheck aria-hidden className="size-4" />Connected.
            <span className="text-muted-foreground">{st?.version ? `Found claude-manager v${st.version}` : "Found claude-manager"}{st?.signedIn === true ? ", Claude signed in" : st?.signedIn === false ? ", Claude not signed in there" : ""}{st?.dashboardPort ? `, dashboard on port ${st.dashboardPort}` : ""}</span></p>
        )}
      </div>
      {step === "named" && (
        <form onSubmit={(e) => void save(e)} className="flex flex-wrap items-end gap-2">
          <label className="flex min-w-0 flex-1 basis-56 flex-col gap-1 text-sm">2. Name
            <Input value={name} onChange={(e) => setName(e.target.value)} disabled={saving} autoComplete="off" spellCheck={false} className="max-sm:min-h-11" /></label>
          <Button type="submit" disabled={!name.trim() || saving}>{saving ? "Saving…" : "Save"}</Button>
        </form>
      )}
    </section>
  );
}
