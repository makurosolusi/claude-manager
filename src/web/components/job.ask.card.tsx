import { useState, type ReactNode } from "react";
import { Check, ChevronDown, CircleAlert, CircleCheck, FolderGit2, MonitorSmartphone, Pencil, Send, type LucideIcon } from "lucide-react";
import { INPUT } from "@/components/job.field.tsx";
import { CHIP, OPTION, WhenChip } from "@/components/job.ask.when.tsx";
import { Picker, type PickerOption } from "@/components/job.picker.tsx";
import { SignInSheet } from "@/components/workspace.signin.tsx";
import { Button } from "@/components/ui/button.tsx";
import { Popover } from "@/components/ui/popover.tsx";
import { useAuth } from "@/lib/claude.auth.ts";
import { isMissing, scheduleFrom, shownChecks, withProject, type AskCard } from "@/lib/job.ask.ts";
import { NAV_ICON } from "@/lib/icon.map.ts";
import { settingsHref } from "@/lib/settings.routes.ts";
import { words } from "../../lang/lang.ts";
import type { AskDeliver }from "../../jobs/job.types.ts";
import { TITLE_MAX, TITLE_MIN } from "../../jobs/job.limits.ts";

const SAY = words(
  {
    rename: "Rename", title: "Title", where: "Where it runs", project: "Project", pick: "Choose a project", noProject: "No project found.", central: "Central",
    to: "Where the result goes", telegram: "to your Telegram", app: "in this app",
    web: "Can search the internet", telegramOk: "Telegram linked", projectOk: (name: string) => `Project ${name} is there`,
    telegramNo: "Telegram is not linked yet", link: "Link", claudeNo: "Claude is not signed in", signIn: "Sign in",
    projectNo: (name: string) => (name ? `Project ${name} was not found` : "The project was not found"),
    forever: "Runs until you stop it.", once: "Runs once, then it is done.", draft: "Kept as a draft, and turns itself on once everything is ready.",
    save: "Save", saving: "Saving…",
  },
  {
    rename: "Ganti judul", title: "Judul", where: "Tempat berjalan", project: "Proyek", pick: "Pilih proyek", noProject: "Belum ada proyek.", central: "Central",
    to: "Tujuan hasil", telegram: "ke Telegram Anda", app: "di aplikasi ini",
    web: "Bisa mencari di internet", telegramOk: "Telegram terhubung", projectOk: (name) => `Proyek ${name} ada`,
    telegramNo: "Telegram belum terhubung", link: "Hubungkan", claudeNo: "Claude belum masuk", signIn: "Masuk",
    projectNo: (name) => (name ? `Proyek ${name} tidak ditemukan` : "Proyek tidak ditemukan"),
    forever: "Berjalan sampai Anda menghentikannya.", once: "Berjalan sekali, lalu selesai.", draft: "Disimpan sebagai draf, lalu menyala sendiri begitu semuanya siap.",
    save: "Simpan", saving: "Menyimpan…",
  },
);

const closeMenu = (el: Element) => (el.closest("[popover]") as HTMLElement | null)?.hidePopover?.();
const lastPart = (path: string) => path.split(/[\\/]/).filter(Boolean).at(-1) ?? path;

function Title({ title, onChange }: { title: string; onChange: (t: string) => void }) {
  const [typed, setTyped] = useState<string | null>(null);
  const t = SAY();
  const keep = () => {
    if (typed !== null && typed.trim().length >= TITLE_MIN) onChange(typed.trim());
    setTyped(null);
  };
  if (typed === null) {
    return (
      <h3 className="min-w-0">
        <button type="button" title={t.rename} className="focus-ring flex max-w-full items-center gap-2 rounded-sm text-left text-base font-semibold max-sm:min-h-11" onClick={() => setTyped(title)}>
          <span className="min-w-0 break-words">{title}</span><Pencil aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
        </button>
      </h3>
    );
  }
  return (
    <input autoFocus aria-label={t.title} value={typed} maxLength={TITLE_MAX} className={INPUT} onChange={(e) => setTyped(e.target.value)} onBlur={keep}
      // Escape leaves the title as it was and must not close the sheet.
      onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); keep(); } else if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); setTyped(null); } }} />
  );
}

function ProjectMenu({ label, trigger, value, projects, onChange }: { label: string; trigger: (p: { popoverTarget: string; "aria-expanded": boolean }) => ReactNode; value: string; projects: PickerOption[]; onChange: (v: string) => void }) {
  const t = SAY();
  const Central = NAV_ICON.central;
  const options: PickerOption[] = [{ value: "", label: t.central, search: t.central, icon: <Central aria-hidden className="size-4 shrink-0" /> }, ...projects];
  return (
    <Popover label={label} trigger={trigger}>
      <div className="w-72 max-w-full p-2">
        <Picker id="job-ask-project" label={t.project} placeholder={t.pick} options={options} value={value} onChange={onChange} empty={t.noProject} />
      </div>
    </Popover>
  );
}

/** Mounted only while Claude is signed out: the app's own sign-in window. */
function SignIn({ onDone }: { onDone: () => void }) {
  const auth = useAuth();
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button type="button" size="sm" variant="outline" onClick={() => setOpen(true)}>{SAY().signIn}</Button>
      <SignInSheet open={open} auth={auth} onClose={() => setOpen(false)} onDone={onDone} />
    </>
  );
}

const Line = ({ icon: Icon, ok, children, action }: { icon: LucideIcon; ok: boolean; children: ReactNode; action?: ReactNode }) => (
  <li className={`flex flex-wrap items-center gap-x-2 gap-y-1 text-sm ${ok ? "text-muted-foreground" : "text-tone-warning-fg"}`}>
    <Icon aria-hidden className="size-4 shrink-0" /><span className="min-w-0 break-words">{children}</span>{action}
  </li>
);

interface Props {
  card: AskCard; projects: PickerOption[]; stale: boolean; saving: boolean;
  onChange: (c: AskCard) => void; onSignedIn: () => void; onSave: () => void;
}

/** What was understood and whether it can be done. A stale card is pale and can't be saved. */
export function AskCardView({ card, projects, stale, saving, onChange, onSignedIn, onSave }: Props) {
  const t = SAY();
  const out = scheduleFrom(card.when, card.tz);
  const Central = NAV_ICON.central;
  const name = card.project ? projects.find((p) => p.value === card.project)?.label ?? lastPart(card.project) : t.central;
  const deliver: { value: AskDeliver; label: string; icon: LucideIcon }[] = [{ value: "telegram", label: t.telegram, icon: Send }, { value: "app", label: t.app, icon: MonitorSmartphone }];
  const to = deliver.find((d) => d.value === card.deliver)!;
  const pickProject = (v: string) => onChange(withProject(card, v));

  return (
    <section aria-label={card.title} className={`flex flex-col gap-3 rounded-lg border bg-card p-4 ${stale ? "opacity-50" : ""}`}>
      <Title title={card.title} onChange={(title) => onChange({ ...card, title })} />
      <div className="flex flex-wrap gap-2">
        <WhenChip when={card.when} tz={card.tz} onChange={(when) => onChange({ ...card, when })} />
        <ProjectMenu label={t.where} value={card.project} projects={projects} onChange={pickProject} trigger={(p) => (
          <Button type="button" variant="outline" size="sm" className={CHIP} title={card.project || undefined} {...p}>
            {card.project ? <FolderGit2 aria-hidden /> : <Central aria-hidden />}<span className="truncate">{name}</span><ChevronDown aria-hidden />
          </Button>
        )} />
        <Popover label={t.to} trigger={(p) => (
          <Button type="button" variant="outline" size="sm" className={CHIP} {...p}><to.icon aria-hidden /><span className="truncate">{to.label}</span><ChevronDown aria-hidden /></Button>
        )}>
          <div role="radiogroup" aria-label={t.to} className="flex flex-col p-1">
            {deliver.map((d) => (
              <Button key={d.value} type="button" variant="ghost" size="sm" role="radio" aria-checked={d.value === card.deliver} className={OPTION}
                onClick={(e) => { closeMenu(e.currentTarget); if (d.value !== card.deliver) onChange({ ...card, deliver: d.value }); }}>
                <d.icon aria-hidden />{d.label}<Check aria-hidden className={d.value === card.deliver ? "ml-auto" : "invisible ml-auto"} />
              </Button>
            ))}
          </div>
        </Popover>
      </div>
      <ul className="flex flex-col gap-1.5">
        {shownChecks(card.checks).map((c) => {
          const projectName = c.name ?? card.unknown ?? "";
          if (c.ok) return <Line key={c.need} icon={CircleCheck} ok>{c.need === "web" ? t.web : c.need === "telegram" ? t.telegramOk : t.projectOk(projectName)}</Line>;
          if (c.need === "telegram") {
            // A new tab, so the card he is looking at is not lost.
            return <Line key={c.need} icon={CircleAlert} ok={false} action={<a href={settingsHref("notifications", { focus: "telegram" })} target="_blank" rel="noreferrer" className="inline-flex items-center underline underline-offset-4 max-sm:min-h-11">{t.link}</a>}>{t.telegramNo}</Line>;
          }
          if (c.need === "claude") return <Line key={c.need} icon={CircleAlert} ok={false} action={<SignIn onDone={onSignedIn} />}>{t.claudeNo}</Line>;
          return (
            <Line key={c.need} icon={CircleAlert} ok={false} action={<ProjectMenu label={t.pick} value={card.project} projects={projects} onChange={pickProject}
              trigger={(p) => <Button type="button" size="sm" variant="outline" {...p}>{t.pick}</Button>} />}>{t.projectNo(projectName)}</Line>
          );
        })}
      </ul>
      <p className="text-sm text-muted-foreground">{isMissing(card.checks) ? t.draft : card.when.kind === "once" ? t.once : t.forever}</p>
      {card.note && <p className="text-sm break-words text-muted-foreground">{card.note}</p>}
      <div className="flex flex-wrap items-center justify-end gap-2">
        <Button type="button" busy={saving && "write"} disabled={saving || stale || "error" in out} onClick={onSave}>{saving ? t.saving : t.save}</Button>
      </div>
    </section>
  );
}
