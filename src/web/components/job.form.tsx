import { useEffect, useMemo, useRef, useState, type FormEvent, type KeyboardEvent } from "react";
import { CircleAlert } from "lucide-react";
import { ConfirmDialog } from "@/components/confirm.dialog.tsx";
import { LimitsSection } from "@/components/job.form.limits.tsx";
import { agentOptions, projectOptions, WhatSection } from "@/components/job.form.what.tsx";
import { WhenSection } from "@/components/job.form.when.tsx";
import { Sheet } from "@/components/job.sheet.tsx";
import { Button } from "@/components/ui/button.tsx";
import { useApi } from "@/lib/api.client.ts";
import { ApiWriteError } from "@/lib/api.write.ts";
import { couldnt } from "@/lib/error.copy.ts";
import { blockedReason, clearDraft, EMPTY_FORM, isDirty, jobBody, LIMITS, loadDraft, saveDraft, serverField, validateForm, type FieldErrors, type FieldKey, type JobForm } from "@/lib/job.form.model.ts";
import { browserTimeZone } from "@/lib/job.schedule.ts";
import { JOBS_PATH, writeJob, type JobView } from "@/lib/jobs.client.ts";
import { useNow } from "@/lib/now.ts";
import type { AgentsResponse } from "../../server/agents.types.ts";
import type { ClaudeProject } from "../../server/claude.types.ts";
import type { DivisionsResponse } from "../../server/divisions.types.ts";

const WHEN_KEYS: readonly (keyof JobForm)[] = ["preset", "at", "hours", "days", "cron", "type"];
/** The form field a key's edit touches (schedule parts all count as "when"). */
const touchedKey = (k: keyof JobForm): FieldKey => (WHEN_KEYS.includes(k) ? "when" : (k as FieldKey));
/** The element to focus for a field with a problem. */
const focusId = (k: FieldKey, f: JobForm): string =>
  k === "when" ? (f.preset === "custom" ? "job-cron" : f.preset === "hourly" ? "job-hours" : "job-at") : k === "checkCmd" ? "job-check" : `job-${k}`;
const LIMIT_KEYS = new Set<FieldKey>(LIMITS.map((l) => l.key));

/** The form start: `initial` (from an agent page or an example) over the defaults, else this tab's draft. */
export const startForm = (initial?: Partial<JobForm>): JobForm => (initial ? { ...EMPTY_FORM, ...initial } : loadDraft() ?? EMPTY_FORM);

interface FormProps { initial?: Partial<JobForm>; usedProjects: readonly string[]; onCreated: (job: JobView) => void; onClose: () => void; closeAsk: number }

function Form({ initial, usedProjects, onCreated, onClose, closeAsk }: FormProps) {
  const start = useMemo(() => ({ ...EMPTY_FORM, ...initial }), [initial]);
  const [f, setF] = useState<JobForm>(() => startForm(initial));
  const [touched, setTouched] = useState<ReadonlySet<FieldKey>>(new Set());
  const [submitted, setSubmitted] = useState(false);
  const [server, setServer] = useState<FieldErrors>({});
  const [failure, setFailure] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [limitsOpen, setLimitsOpen] = useState(false);
  const [asking, setAsking] = useState(false);
  const formRef = useRef<HTMLFormElement>(null);
  const now = useNow();
  const tz = useMemo(browserTimeZone, []);

  const agentsApi = useApi<AgentsResponse>("/api/agents");
  const divisions = useApi<DivisionsResponse>("/api/divisions").data?.items ?? [];
  const projectsApi = useApi<ClaudeProject[]>("/api/claude/projects");
  const agents = useMemo(() => agentOptions((agentsApi.data?.items ?? []).filter((a) => a.status === "enabled"),
    (n) => divisions.filter((d) => !d.implicit && d.roster.includes(n)).map((d) => d.name), agentsApi.data?.tiers), [agentsApi.data, divisions]);
  const projects = useMemo(() => projectOptions(projectsApi.data ?? [], usedProjects), [projectsApi.data, usedProjects]);

  const all = validateForm(f);
  const errors: FieldErrors = { ...Object.fromEntries(Object.entries(all).filter(([k]) => submitted || touched.has(k as FieldKey))), ...server };
  const dirty = isDirty(f, start);
  useEffect(() => { if (dirty) saveDraft(f); }, [f, dirty]);
  // The sheet's X, Esc and backdrop bump `closeAsk`: close at once when clean, else confirm.
  useEffect(() => { if (closeAsk) (dirty ? setAsking(true) : onClose()); }, [closeAsk]);

  const set = <K extends keyof JobForm>(k: K, v: JobForm[K]) => {
    setF((x) => ({ ...x, [k]: v }));
    const t = touchedKey(k);
    setTouched((s) => new Set(s).add(t));
    setServer(({ [t]: _gone, ...rest }) => rest);
  };
  const showFirst = (e: FieldErrors) => {
    const k = Object.keys(e)[0] as FieldKey | undefined;
    if (!k) return;
    if (LIMIT_KEYS.has(k)) setLimitsOpen(true);
    requestAnimationFrame(() => document.getElementById(focusId(k, f))?.focus());
  };

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setSubmitted(true);
    if (Object.keys(all).length) return showFirst(all);
    setBusy(true);
    setFailure(null);
    try {
      const { job } = await writeJob("POST", JOBS_PATH, jobBody(f, tz));
      clearDraft();
      onCreated(job);
    } catch (err) {
      const msg = err instanceof ApiWriteError ? err.serverMessage : err instanceof Error ? err.message : String(err);
      const field = err instanceof ApiWriteError && err.status === 400 ? serverField(msg) : null;
      if (field) { setServer({ [field]: msg.replace(/^./, (c) => c.toUpperCase()) }); showFirst({ [field]: msg }); }
      else setFailure(couldnt("create the job", msg));
    } finally {
      setBusy(false);
    }
  };
  const onKey = (e: KeyboardEvent) => { if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) { e.preventDefault(); formRef.current?.requestSubmit(); } };
  const reason = blockedReason(all);

  return (
    <>
      <form ref={formRef} noValidate onSubmit={(e) => void submit(e)} onKeyDown={onKey} className="flex min-h-0 flex-1 flex-col">
        <div className="min-h-0 flex-1 divide-y overflow-y-auto overscroll-contain">
          <WhatSection f={f} set={set} errors={errors} agents={agents} projects={projects} loading={agentsApi.loading || projectsApi.loading} />
          <WhenSection f={f} set={set} errors={errors} tz={tz} now={now} />
          <LimitsSection f={f} set={set} errors={errors} open={limitsOpen} onToggle={setLimitsOpen} />
        </div>
        <footer className="flex shrink-0 flex-col gap-2 border-t bg-background px-4 py-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] sm:px-6">
          {failure && <p role="alert" className="flex items-start gap-1.5 text-sm text-tone-danger-fg"><CircleAlert aria-hidden className="mt-0.5 size-4 shrink-0" />{failure}</p>}
          <div className="flex items-center gap-2">
            <p id="job-blocked" aria-live="polite" className="min-w-0 flex-1 truncate text-xs text-muted-foreground">{reason ?? (dirty ? "Draft kept for this tab." : "")}</p>
            <Button type="button" variant="outline" className="max-sm:min-h-11" disabled={busy} onClick={() => (dirty ? setAsking(true) : onClose())}>Cancel</Button>
            <Button type="submit" className="max-sm:min-h-11" disabled={busy || reason !== null} aria-describedby={reason ? "job-blocked" : undefined} title={reason ?? undefined}>
              {busy ? "Creating…" : "Create job"}
            </Button>
          </div>
        </footer>
      </form>
      <ConfirmDialog open={asking} title="Discard this job?" destructive confirmLabel="Discard" cancelLabel="Keep editing"
        body="Your changes to this job will be lost." onCancel={() => setAsking(false)} onConfirm={() => { clearDraft(); setAsking(false); onClose(); }} />
    </>
  );
}

interface Props { open: boolean; initial?: Partial<JobForm>; usedProjects: readonly string[]; onCreated: (job: JobView) => void; onClose: () => void }

/** The New job sheet: What, When and Limits, with a draft kept for the tab and a confirm before a changed form is dropped. */
export function JobSheet({ open, initial, usedProjects, onCreated, onClose }: Props) {
  const [closeAsk, setCloseAsk] = useState(0);
  return (
    <Sheet open={open} title="New job" description="An agent that runs on its own, on a schedule or in a loop, within limits you set." onClose={() => setCloseAsk((n) => n + 1)}>
      <Form initial={initial} usedProjects={usedProjects} onCreated={onCreated} onClose={onClose} closeAsk={closeAsk} />
    </Sheet>
  );
}
