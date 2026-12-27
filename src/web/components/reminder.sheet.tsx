import { useState, type FormEvent, type KeyboardEvent, type ReactNode } from "react";
import { FolderGit2, Globe } from "lucide-react";
import { Field, INPUT } from "@/components/job.field.tsx";
import { projectOptions } from "@/components/job.form.what.tsx";
import { Picker } from "@/components/job.picker.tsx";
import { DueChip } from "@/components/reminder.chips.tsx";
import { ReminderModal } from "@/components/reminder.modal.tsx";
import { Button } from "@/components/ui/button.tsx";
import { Switch } from "@/components/ui/switch.tsx";
import { settingsHref } from "@/lib/settings.routes.ts";
import { useTelegram } from "@/lib/telegram.client.ts";
import { useApi } from "@/lib/api.client.ts";
import { cn } from "@/lib/cn.ts";
import { words } from "../../lang/lang.ts";
import { couldnt, COULDNT } from "@/lib/error.copy.ts";
import { draftBody, draftDue, draftErrors, draftOf, DUE_PRESETS, PICK, type ReminderDraft } from "@/lib/reminder.form.model.ts";
import { REMINDERS_PATH, writeReminder, type Reminder } from "@/lib/reminders.client.ts";
import { REMINDER_TEXT_MAX } from "../../reminders/reminder.types.ts";
import type { ClaudeProject } from "../../server/claude.types.ts";

const SAY = words(
  {
    addIt: "add the reminder", saveIt: (id: string) => `save reminder ${id}`, reminder: "Reminder", ask: "What should claude-manager remind you of?", when: "When", reminds: "Reminds", pick: "Pick…", where: "Where",
    everywhere: "Shows in every project and at every session start.", here: "Shows only in this project's sessions.", global: "Global", one: "A project", project: "Project", choose: "Choose a project", noProjects: "No projects yet. Open a folder in Workspace first.",
    telegram: "Send to Telegram when due", unlinked: "Telegram not linked. Once linked, this reminder is sent too.", link: "Link Telegram", cancel: "Cancel", saving: "Saving…", save: "Save", add: "Add reminder", edit: "Edit reminder", couldnt: (what: string, why: string) => couldnt(what, why),
  },
  {
    addIt: "menambah pengingat", saveIt: (id) => `menyimpan pengingat ${id}`, reminder: "Pengingat", ask: "claude-manager perlu mengingatkan Anda tentang apa?", when: "Kapan", reminds: "Mengingatkan", pick: "Pilih…", where: "Di mana",
    everywhere: "Tampil di semua proyek dan di setiap awal sesi.", here: "Hanya tampil di sesi proyek ini.", global: "Global", one: "Satu proyek", project: "Proyek", choose: "Pilih proyek", noProjects: "Belum ada proyek. Buka folder di Workspace dulu.",
    telegram: "Kirim ke Telegram saat jatuh tempo", unlinked: "Telegram belum terhubung. Setelah terhubung, pengingat ini ikut dikirim.", link: "Hubungkan Telegram", cancel: "Tidak jadi", saving: "Menyimpan…", save: "Simpan", add: "Tambah pengingat", edit: "Edit pengingat", couldnt: (what, why) => COULDNT("id")(what, why),
  },
);

const SEG ="inline-flex min-h-11 items-center justify-center gap-1.5 rounded-md border px-3 text-sm font-medium outline-hidden focus-visible:ring-[3px] focus-visible:ring-ring/50 sm:min-h-9 aria-checked:border-tone-info-border aria-checked:bg-tone-info-bg aria-checked:text-tone-info-fg hover:bg-surface-hover aria-checked:hover:bg-tone-info-bg";

/** Radio buttons as a segmented row; arrows move like a native radio group. */
function Choice({ label, value, options, onChange }: { label: string; value: string; options: { id: string; label: string; icon?: ReactNode }[]; onChange: (v: string) => void }) {
  const onKey = (e: KeyboardEvent, i: number) => {
    const d = e.key === "ArrowRight" || e.key === "ArrowDown" ? 1 : e.key === "ArrowLeft" || e.key === "ArrowUp" ? -1 : 0;
    if (!d) return;
    e.preventDefault();
    const next = options[(i + d + options.length) % options.length]!;
    onChange(next.id);
    (e.currentTarget.parentElement?.children[(i + d + options.length) % options.length] as HTMLElement | undefined)?.focus();
  };
  return (
    <div role="radiogroup" aria-label={label} className="flex flex-wrap gap-2">
      {options.map((o, i) => (
        <button key={o.id} type="button" role="radio" aria-checked={value === o.id} tabIndex={value === o.id ? 0 : -1} className={SEG} onClick={() => onChange(o.id)} onKeyDown={(e) => onKey(e, i)}>{o.icon}{o.label}</button>
      ))}
    </div>
  );
}

function Form({ editing, initial, onDone, onClose }: { editing?: Reminder; initial?: Partial<ReminderDraft>; onDone: (r: Reminder, how: "added" | "saved") => void; onClose: () => void }) {
  const [d, setD] = useState<ReminderDraft>(() => draftOf(editing, initial));
  const tg = useTelegram(0).data;
  const linked = !(tg?.status && !tg.status.owner);
  const [tried, setTried] = useState(false);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const projects = useApi<ClaudeProject[]>(d.global ? null : "/api/claude/projects");
  const set = <K extends keyof ReminderDraft>(k: K, v: ReminderDraft[K]) => setD((x) => ({ ...x, [k]: v }));
  const errors = tried ? draftErrors(d, new Date(), editing) : {};
  const due = draftDue(d);
  const options = projectOptions(projects.data ?? [], editing?.project ? [editing.project] : []);
  if (d.project && !options.some((o) => o.value === d.project)) options.unshift({ value: d.project, label: d.project.split("/").at(-1) ?? d.project, hint: d.project, search: d.project });

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setTried(true);
    if (Object.keys(draftErrors(d, new Date(), editing)).length) return;
    setBusy(true);
    setFailure(null);
    try {
      const res = editing ? await writeReminder("PATCH", `${REMINDERS_PATH}/${editing.id}`, draftBody(d, editing)) : await writeReminder("POST", REMINDERS_PATH, draftBody(d));
      onDone(res.reminder, editing ? "saved" : "added");
    } catch (err) {
      setFailure(SAY().couldnt(editing ? SAY().saveIt(editing.id) : SAY().addIt, err instanceof Error ? err.message : String(err)));
    } finally {
      setBusy(false);
    }
  };
  const len = d.text.trim().length;
  const t = SAY();

  return (
    <form onSubmit={(e) => void submit(e)} noValidate className="mt-4 flex flex-col gap-5">
      <Field id="rem-text" label={t.reminder}error={errors.text} aside={<span className={cn("text-xs tabular-nums", len > REMINDER_TEXT_MAX * 0.9 ? "text-tone-warning-fg" : "text-muted-foreground")}>{len} / {REMINDER_TEXT_MAX}</span>}>
        <textarea id="rem-text" value={d.text} onChange={(e) => set("text", e.target.value)} rows={3} autoFocus aria-invalid={!!errors.text || undefined} placeholder={t.ask} className={INPUT} />
      </Field>
      <Field id="rem-when" label={t.when} error={errors.when} hint={due ? <span className="inline-flex items-center gap-1.5">{t.reminds} <DueChip r={{ due, status: "open" }} now={Date.now()} /></span> : undefined}>
        <Choice label={t.when} value={d.when} onChange={(v) => set("when", v)} options={[...DUE_PRESETS.map((p) => ({ id: p.id, label: p.label })), { id: PICK, label: t.pick }]} />
        {d.when === PICK && <input id="rem-when" type="datetime-local" value={d.pick} onChange={(e) => set("pick", e.target.value)} aria-invalid={!!errors.when || undefined} className={INPUT} />}
      </Field>
      <Field id="rem-scope" label={t.where} error={errors.project} hint={d.global ? t.everywhere : t.here}>
        <Choice label={t.where} value={d.global ? "global" : "project"} onChange={(v) => set("global", v === "global")}
          options={[{ id: "global", label: t.global, icon: <Globe aria-hidden className="size-4" /> }, { id: "project", label: t.one, icon: <FolderGit2 aria-hidden className="size-4" /> }]} />
        {!d.global && <Picker id="rem-scope" label={t.project} placeholder={t.choose} options={options} value={d.project} onChange={(v) => set("project", v)} loading={projects.loading}
          invalid={!!errors.project} empty={t.noProjects} />}
      </Field>
      {!editing && (
        // Not linked: nothing can be sent now, so it shows off; the draft stays on, so it goes out once Telegram is linked.
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
          <Switch label={t.telegram} showLabel checked={linked && d.telegram} disabled={!linked} reason={t.unlinked} onCheckedChange={(v) => set("telegram", v)} />
          {!linked && <a href={settingsHref("notifications", { focus: "telegram" })} className="inline-flex items-center text-sm underline max-sm:min-h-touch">{t.link}</a>}
        </div>
      )}
      {failure && <p role="alert" className="text-sm text-tone-danger-fg">{failure}</p>}
      <div className="sticky bottom-0 -mx-4 flex justify-end gap-2 border-t bg-card px-4 pt-3 sm:-mx-5 sm:px-5">
        <Button type="button" variant="outline" className="max-sm:min-h-11 max-sm:flex-1" disabled={busy} onClick={onClose}>{t.cancel}</Button>
        <Button type="submit" className="max-sm:min-h-11 max-sm:flex-1" busy={busy && "write"} disabled={busy}>{busy ? t.saving : editing ? t.save : t.add}</Button>
      </div>
    </form>
  );
}

/** Add or edit one reminder: text, when (presets or a picked time) and where (Global or a project). Mounted only while open. */
export function ReminderSheet({ open, editing, initial, onDone, onClose }: { open: boolean; editing?: Reminder; initial?: Partial<ReminderDraft>; onDone: (r: Reminder, how: "added" | "saved") => void; onClose: () => void }) {
  return (
    <ReminderModal open={open} title={editing ? SAY().edit : SAY().add} onClose={onClose}>
      <Form editing={editing} initial={initial} onDone={onDone} onClose={onClose} />
    </ReminderModal>
  );
}
