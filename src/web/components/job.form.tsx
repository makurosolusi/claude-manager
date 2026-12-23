import { useEffect, useMemo, useRef, useState, type FormEvent, type KeyboardEvent } from "react";
import { CircleAlert } from "lucide-react";
import { ConfirmDialog } from "@/components/confirm.dialog.tsx";
import { AdvancedSection, wayOf } from "@/components/job.form.advanced.tsx";
import { agentOptions, needsWho, projectOptions, WhatSection, WhoSection } from "@/components/job.form.what.tsx";
import { WhenSection } from "@/components/job.form.when.tsx";
import { Sheet } from "@/components/job.sheet.tsx";
import { Button } from "@/components/ui/button.tsx";
import { useApi } from "@/lib/api.client.ts";
import { ApiWriteError } from "@/lib/api.write.ts";
import { couldnt } from "@/lib/error.copy.ts";
import { touchScreen } from "@/lib/first.field.ts";
import { blockedReason, clearDraft, closeRelay, editBody, EMPTY_FORM, formOf, isDirty, jobBody, LIMITS, loadDraft, saveDraft, serverField, validateForm, type CloseRelay, type FieldErrors, type FieldKey, type JobForm } from "@/lib/job.form.model.ts";
import { browserTimeZone } from "@/lib/job.schedule.ts";
import { jobAction, JOBS_PATH, runNowDone, writeJob, type JobView } from "@/lib/jobs.client.ts";
import type { JobWriteResponse } from "../../server/jobs.types.ts";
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
/** Fields inside the Advanced fold: it opens for a problem in one of them. */
export const inAdvanced = (k: FieldKey, f: JobForm): boolean =>
  LIMITS.some((l) => l.key === k) || k === "checkCmd" || k === "gap" || (k === "when" && f.preset === "custom");

/** The form start: `initial` (from an agent page or an example) over the defaults, else this tab's draft. */
export const startForm = (initial?: Partial<JobForm>): JobForm => (initial ? { ...EMPTY_FORM, ...initial } : loadDraft() ?? EMPTY_FORM);

/** How a sheet ended: the job, what happened, and a warning when "run now" did not take after the create. */
/** `ran`: Run now ran the job at once; `started`: it is due and the host's tick runs it. */
/** The toast of a Run now: ran at once, or due for the next tick; a failed send or start keeps the reason as a warning. */
export function doneOfRun(res: JobWriteResponse): JobDone {
  const failed = res.ran && (res.job.lastRun?.status === "failed" || res.job.lastRun?.status === "timeout");
  return { job: res.job, how: res.ran ? "ran" : "started", ...(failed ? { warning: runNowDone(res) } : {}) };
}
export interface JobDone { job: JobView; how: "created" | "started" | "ran" | "edited"; warning?: string }
interface FormProps { initial?: Partial<JobForm>; editing?: JobView; usedProjects: readonly string[]; onDone: (d: JobDone) => void; onClose: () => void; relay: CloseRelay }

function Form({ initial, editing, usedProjects, onDone, onClose, relay }: FormProps) {
  // Fixed for this opening: a refetched job (the detail page polls) must not move the baseline under the owner's edits.
  const [start] = useState(() => (editing ? formOf(editing) : { ...EMPTY_FORM, ...initial }));
  const [f, setF] = useState<JobForm>(() => (editing ? start : startForm(initial)));
  const [touched, setTouched] = useState<ReadonlySet<FieldKey>>(new Set());
  const [submitted, setSubmitted] = useState(false);
  const [server, setServer] = useState<FieldErrors>({});
  const [failure, setFailure] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [advanced, setAdvanced] = useState(() => wayOf(f) !== "times"); // a cron line or a loop is there: shown, not hidden
  const [asking, setAsking] = useState(false);
  const formRef = useRef<HTMLFormElement>(null);
  const now = useNow();
  const tz = useMemo(browserTimeZone, []);

  const agentsApi = useApi<AgentsResponse>("/api/agents");
  const divisions = useApi<DivisionsResponse>("/api/divisions").data?.items ?? [];
  const projectsApi = useApi<ClaudeProject[]>("/api/claude/projects");
  const agents = useMemo(() => agentOptions((agentsApi.data?.items ?? []).filter((a) => a.status === "enabled"),
    (n) => divisions.filter((d) => !d.implicit && d.roster.includes(n)).map((d) => d.name), agentsApi.data?.tiers), [agentsApi.data, divisions]);
  const projects = useMemo(() => {
    const list = projectOptions(projectsApi.data ?? [], usedProjects);
    // An edited job's folder may have left the recent list: keep it choosable.
    return editing && !list.some((o) => o.value === editing.project)
      ? [{ value: editing.project, label: editing.project.split("/").filter(Boolean).at(-1) ?? editing.project, hint: editing.project, search: editing.project, group: "Recent" }, ...list] : list;
  }, [projectsApi.data, usedProjects, editing]);

  // A Telegram message needs a project only to be filed under: take the one your jobs use most recently, else the newest folder.
  const fallbackProject = projects[0]?.value;
  useEffect(() => { if (f.type === "telegram" && !f.project && fallbackProject) setF((x) => ({ ...x, project: fallbackProject })); }, [f.type, f.project, fallbackProject]);

  const all = validateForm(f);
  const errors: FieldErrors = { ...Object.fromEntries(Object.entries(all).filter(([k]) => submitted || touched.has(k as FieldKey))), ...server };
  const dirty = isDirty(f, start);
  useEffect(() => { if (dirty && !editing) saveDraft(f); }, [f, dirty, editing]);
  // The sheet's X, Esc and backdrop come here while this form is open: close at once when clean, else confirm.
  const dirtyRef = useRef(dirty);
  dirtyRef.current = dirty;
  useEffect(() => relay.attach(() => (dirtyRef.current ? setAsking(true) : onClose())), [relay, onClose]);

  const set = <K extends keyof JobForm>(k: K, v: JobForm[K]) => {
    setF((x) => ({ ...x, [k]: v }));
    const t = touchedKey(k);
    setTouched((s) => new Set(s).add(t));
    setServer(({ [t]: _gone, ...rest }) => rest);
  };
  const showFirst = (e: FieldErrors) => {
    const k = Object.keys(e)[0] as FieldKey | undefined;
    if (!k) return;
    if (inAdvanced(k, f)) setAdvanced(true);
    requestAnimationFrame(() => document.getElementById(focusId(k, f))?.focus());
  };

  const save = async (): Promise<JobDone> => {
    if (editing) return { job: (await writeJob("PATCH", `${JOBS_PATH}/${editing.id}`, editBody(f, start, editing, tz))).job, how: "edited" };
    const { job } = await writeJob("POST", JOBS_PATH, jobBody(f, tz));
    clearDraft();
    if (!runNow.current) return { job, how: "created" };
    try {
      return doneOfRun(await jobAction("run", job.id));
    } catch (err) {
      return { job, how: "created", warning: couldnt(`start job ${job.id} now`, err instanceof ApiWriteError ? err.serverMessage : String(err)) };
    }
  };
  const runNow = useRef(false);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const submitter = (e.nativeEvent as SubmitEvent).submitter;
    runNow.current = submitter?.dataset.run === "now";
    setSubmitted(true);
    if (Object.keys(all).length) return showFirst(all);
    setBusy(true);
    setFailure(null);
    try {
      onDone(await save());
    } catch (err) {
      const msg = err instanceof ApiWriteError ? err.serverMessage : err instanceof Error ? err.message : String(err);
      const field = err instanceof ApiWriteError && err.status === 400 ? serverField(msg) : null;
      if (field) { setServer({ [field]: msg.replace(/^./, (c) => c.toUpperCase()) }); showFirst({ [field]: msg }); }
      else setFailure(couldnt(editing ? `save job ${editing.id}` : "create the job", msg));
    } finally {
      setBusy(false);
    }
  };
  // The cursor starts in the text of the job, so typing goes there; not on a touch screen. A frame later: the sheet, opening, focuses its first button.
  useEffect(() => {
    if (editing || touchScreen()) return;
    const f = requestAnimationFrame(() => document.getElementById("job-brief")?.focus());
    return () => cancelAnimationFrame(f);
  }, []); // eslint-disable-line react-hooks/exhaustive-deps -- once, when it opens
  const onKey = (e: KeyboardEvent) => { if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) { e.preventDefault(); formRef.current?.requestSubmit(); } };
  const reason = blockedReason(all);

  return (
    <>
      <form ref={formRef} noValidate onSubmit={(e) => void submit(e)} onKeyDown={onKey} className="flex min-h-0 flex-1 flex-col">
        <div className="min-h-0 flex-1 divide-y overflow-y-auto overscroll-contain">
          <WhatSection f={f} set={set} errors={errors} submitHint={editing ? "saves your changes" : "creates the job"} editing={!!editing} />
          {needsWho(f) && <WhoSection f={f} set={set} errors={errors} agents={agents} projects={projects} loading={agentsApi.loading || projectsApi.loading} />}
          <WhenSection n={needsWho(f) ? 3 : 2} f={f} set={set} errors={errors} tz={tz} now={now} />
          <AdvancedSection f={f} set={set} errors={errors} open={advanced} onToggle={setAdvanced} editing={!!editing} />
        </div>
        <footer className="flex shrink-0 flex-col gap-2 border-t bg-background px-4 py-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] sm:px-6">
          {failure && <p role="alert" className="flex items-start gap-1.5 text-sm text-tone-danger-fg"><CircleAlert aria-hidden className="mt-0.5 size-4 shrink-0" />{failure}</p>}
          <div className="flex items-center gap-2">
            <p id="job-blocked" aria-live="polite" className="min-w-0 flex-1 truncate text-xs text-muted-foreground">{reason ?? (dirty && !editing ? "Draft kept for this tab." : "")}</p>
            <Button type="button" variant="outline" className="max-sm:min-h-11" disabled={busy} onClick={() => (dirty ? setAsking(true) : onClose())}>Cancel</Button>
            {!editing && <Button type="submit" variant="outline" data-run="now" className="max-sm:hidden" disabled={busy || reason !== null} title={reason ?? "Create it, then start the first run on the host's next tick"}>Create and run now</Button>}
            <Button type="submit" className="max-sm:min-h-11" disabled={busy || reason !== null || (editing && !dirty)} aria-describedby={reason ? "job-blocked" : undefined} title={reason ?? undefined}>
              {busy ? (editing ? "Saving…" : "Creating…") : editing ? "Save changes" : "Create job"}
            </Button>
          </div>
        </footer>
      </form>
      <ConfirmDialog open={asking} title={editing ? "Discard your changes?" : "Discard this job?"} destructive confirmLabel="Discard" cancelLabel="Keep editing"
        body={editing ? `Job ${editing.id} stays as it was.` : "Your changes to this job will be lost."} onCancel={() => setAsking(false)} onConfirm={() => { clearDraft(); setAsking(false); onClose(); }} />
    </>
  );
}

interface Props { open: boolean; initial?: Partial<JobForm>; editing?: JobView; usedProjects: readonly string[]; onDone: (d: JobDone) => void; onClose: () => void }

/** The job sheet: New job (from scratch, an example or an agent), or Edit job with `editing`. A new job's draft is kept for the tab; a changed form asks before it is dropped. */
export function JobSheet({ open, initial, editing, usedProjects, onDone, onClose }: Props) {
  const relay = useMemo(closeRelay, []);
  return (
    <Sheet open={open} title={editing ? `Edit job ${editing.id}` : "New job"} onClose={() => relay.request(onClose)}
      description={editing ? "Changes apply from the next run; a new schedule moves the next run." : "An agent that runs on its own, on a schedule or in a loop, within limits you set; or a Telegram message sent on a schedule."}>
      <Form initial={initial} editing={editing} usedProjects={usedProjects} onDone={onDone} onClose={onClose} relay={relay} />
    </Sheet>
  );
}
