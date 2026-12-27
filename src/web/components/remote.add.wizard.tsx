import { useState, type FormEvent } from "react";
import { CircleCheck, CircleX } from "lucide-react";
import { FieldHint } from "@/components/field.hint.tsx";
import type { Notify } from "@/components/remote.toasts.tsx";
import { Button } from "@/components/ui/button.tsx";
import { Input } from "@/components/ui/input.tsx";
import { COULDNT } from "@/lib/error.copy.ts";
import { addRemote, testRemote, type SshTestResult } from "@/lib/remotes.client.ts";
import { suggestName } from "@/lib/remotes.view.ts";
import { REMOTES_SAY } from "@/lib/remotes.words.ts";

const msg = (e: unknown) => (e instanceof Error ? e.message : String(e));
type Step = "alias" | "testing" | "failed" | "named";

/** Adds a remote in three moves: type the ssh address, Test connection (a failure is explained with a fix), then name it and Save. */
export function RemoteAddWizard({ notify, onAdded, onClose, hosts = [] }: { notify: Notify; onAdded: () => void; onClose: () => void; /** ssh config names to pick from; pressing one tests it. */ hosts?: readonly string[] }) {
  const [alias, setAlias] = useState("");
  const [name, setName] = useState("");
  const [step, setStep] = useState<Step>("alias");
  const [result, setResult] = useState<SshTestResult | null>(null);
  const [saving, setSaving] = useState(false);
  const testing = step === "testing";
  const t = REMOTES_SAY();

  const test = async (address: string) => {
    if (!address.trim() || testing) return;
    setStep("testing");
    try {
      const r = await testRemote(address.trim());
      setResult(r);
      if (r.ok) { setName((n) => n || suggestName(address)); setStep("named"); } else setStep("failed");
    } catch (err) {
      setResult(null);
      setStep("alias");
      notify("danger", COULDNT()(t.testWhat, msg(err)));
    }
  };
  const save = async (e: FormEvent) => {
    e.preventDefault();
    setSaving(true);
    try {
      const r = await addRemote(name.trim(), alias.trim());
      notify(r.warning ? "warning" : "success", r.warning ? `${t.added(name.trim())}. ${r.warning}` : t.added(name.trim()));
      onAdded();
      onClose();
    } catch (err) {
      notify("danger", COULDNT()(t.addWhat, msg(err)));
    } finally {
      setSaving(false);
    }
  };
  const reset = (v: string) => { setAlias(v); if (step !== "alias") { setStep("alias"); setResult(null); } };
  const st = result?.status;
  return (
    <section aria-label={t.addTitle} className="flex flex-col gap-3 rounded-lg bg-card p-3">
      <div className="flex items-center justify-between gap-2"><h2 className="text-sm font-semibold">{t.addTitle}</h2><Button size="sm" variant="ghost" onClick={onClose}>{t.close}</Button></div>
      {hosts.length > 0 && (
        <div role="group" aria-label={t.hosts} className="flex flex-col gap-1">
          <p className="text-sm text-muted-foreground">{t.hosts}</p>
          <div className="flex flex-wrap gap-2">
            {hosts.map((h) => <Button key={h} type="button" size="sm" variant="outline" aria-pressed={alias === h} disabled={testing || saving} className="max-w-full truncate font-mono aria-pressed:bg-accent max-sm:min-h-11"
              onClick={() => { reset(h); setName(""); void test(h); }}>{h}</Button>)}
          </div>
        </div>
      )}
      <form onSubmit={(e) => { e.preventDefault(); void test(alias); }} className="flex flex-wrap items-end gap-2">
        <label className="flex min-w-0 flex-1 basis-56 flex-col gap-1 text-sm"><span className="flex items-center gap-1">{t.sshStep}<FieldHint text={t.help.sshAddress} label={t.sshAddress} /></span>
          <Input autoFocus value={alias} onChange={(e) => reset(e.target.value)} disabled={testing || saving} autoComplete="off" spellCheck={false} placeholder={t.sshPlaceholder} className="font-mono max-sm:min-h-11" /></label>
        <Button type="submit" variant="outline" busy={testing && "web"} disabled={!alias.trim() || testing || saving}>{testing ? t.testing : t.test}</Button>
      </form>
      <div aria-live="polite">
        {testing && <p className="text-sm text-muted-foreground">{t.connecting}</p>}
        {step === "failed" && result && (
          <div role="alert" className="flex flex-col gap-1 rounded-md bg-tone-danger-bg p-2 text-sm text-tone-danger-fg">
            <p className="flex items-center gap-1.5 font-medium"><CircleX aria-hidden className="size-4" />{result.title}</p>
            {result.fix && <p>{result.fix}</p>}
            {result.detail && <p className="break-words font-mono text-xs opacity-80">{result.detail}</p>}
          </div>
        )}
        {step === "named" && (
          <p className="flex flex-wrap items-center gap-x-2 text-sm text-tone-success-fg"><CircleCheck aria-hidden className="size-4" />{t.connected}
            <span className="text-muted-foreground">{t.found(st?.version)}{st?.signedIn === true ? t.signedInThere : st?.signedIn === false ? t.signedOutThere : ""}{st?.dashboardPort ? t.onPort(st.dashboardPort) : ""}</span></p>
        )}
      </div>
      {step === "named" && (
        <form onSubmit={(e) => void save(e)} className="flex flex-wrap items-end gap-2">
          <label className="flex min-w-0 flex-1 basis-56 flex-col gap-1 text-sm">{t.nameStep}
            <Input value={name} onChange={(e) => setName(e.target.value)} disabled={saving} autoComplete="off" spellCheck={false} className="max-sm:min-h-11" /></label>
          <Button type="submit" busy={saving && "write"} disabled={!name.trim() || saving}>{saving ? t.saving : t.save}</Button>
        </form>
      )}
    </section>
  );
}
