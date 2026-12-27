import { useCallback, useState } from "react";
import type { ProjectRow, ProjectsResponse } from "../../server/dashboard.types.ts";
import type { DivisionsResponse, DivisionView } from "../../server/divisions.types.ts";
import { Toast } from "@/components/toaster.tsx";
import { Button } from "@/components/ui/button.tsx";
import { RereadNote } from "@/components/reread.note.tsx";
import { rereading, useApi } from "@/lib/api.client.ts";
import { ApiWriteError } from "@/lib/api.write.ts";
import { andList, botName } from "@/lib/bot.persona.ts";
import { changeProjects, divisionFailure } from "@/lib/divisions.client.ts";
import { couldnt, COULDNT } from "@/lib/error.copy.ts";
import { fmtProject } from "@/lib/format.ts";
import { words } from "../../lang/lang.ts";

const DEFAULT_ID = "default";
/** Enough to hold the project worked in last: the list comes by cost, not by date. */
const RECENT = 100;
const TEAM_HREF = "#/divisions/default?tab=projects";

const SAY = words(
  {
    none: "No main agent. New chats start as plain Claude Code, which hands work to helpers by their description.",
    covered: (projects: string) => `New chats in ${projects} already start with a manager. Elsewhere they are plain Claude Code.`,
    start: (project: string, name: string) => `Start chats in ${project} as ${name}`, starting: "Saving…", choose: "Choose projects",
    started: (project: string, name: string) => `New chats in ${project} now start as ${name}.`, undo: "Undo",
    own: (project: string) => `${project} already has a starting agent you set yourself, so it was left as it is.`,
    read: (why: string) => couldnt("load your projects", why), change: (project: string, why: string) => couldnt(`change how chats start in ${project}`, why), retry: "Try again",
  },
  {
    none: "Tidak ada agent utama. Chat baru mulai sebagai Claude Code biasa, yang menyerahkan tugas ke helper menurut deskripsinya.",
    covered: (projects) => `Chat baru di ${projects} sudah mulai dengan manager. Di tempat lain Claude Code biasa.`,
    start: (project, name) => `Mulai chat di ${project} sebagai ${name}`, starting: "Menyimpan…", choose: "Pilih proyek",
    started: (project, name) => `Chat baru di ${project} sekarang mulai sebagai ${name}.`, undo: "Batalkan",
    own: (project) => `${project} sudah punya agent awal yang Anda atur sendiri, jadi dibiarkan.`,
    read: (why) => COULDNT("id")("memuat proyek Anda", why), change: (project, why) => COULDNT("id")(`mengubah awal chat di ${project}`, why), retry: "Coba lagi",
  },
);

/**
 * The project the button offers: the one worked in last, unless it (or a folder above it) already has a default division,
 * so that Undo only has to take away what the button added. `covered` names the folders that have one.
 */
export function pickStart(projects: readonly ProjectRow[], divisions: readonly Pick<DivisionView, "projects">[]): { target: ProjectRow | null; covered: string[] } {
  const set = divisions.flatMap((d) => d.projects);
  const last = projects.filter((p) => (p.kind === "project" || p.kind === "other") && p.last_ts).sort((a, b) => b.last_ts!.localeCompare(a.last_ts!))[0];
  const has = !!last && set.some((dir) => last.project === dir || last.project.startsWith(`${dir}/`));
  return { target: last && !has ? last : null, covered: set.map(fmtProject) };
}

/** The "no main agent" box: what happens today, and one button that starts chats in the last project as the manager, with Undo. */
export function MainAgentStart({ write }: { write: boolean }) {
  const [tick, setTick] = useState(0);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [done, setDone] = useState<{ project: ProjectRow; etag: string } | null>(null);
  const close = useCallback(() => setDone(null), []);
  const divisions = useApi<DivisionsResponse>("/api/divisions", {}, tick);
  const projects = useApi<ProjectsResponse>("/api/projects", { page: 1, pageSize: RECENT }, tick);
  const t = SAY();
  const name = botName("manager");
  const { target, covered } = pickStart(projects.data?.items ?? [], divisions.data?.items ?? []);
  const readError = divisions.error ?? projects.error;
  const etag = divisions.data && projects.data ? divisions.data.etag : null;

  const send = async (project: ProjectRow, change: { add: string } | { remove: string }, at: string) => {
    setBusy(true);
    setProblem(null);
    try {
      const next = await changeProjects(DEFAULT_ID, change, at);
      setDone("add" in change ? { project, etag: next.etag } : null);
    } catch (e) {
      const own = e instanceof ApiWriteError && e.status === 409;
      setProblem(own ? t.own(project.name) : t.change(project.name, divisionFailure(e).text));
    } finally {
      setBusy(false);
      setTick((n) => n + 1);
    }
  };

  return (
    <div className="flex max-w-xl flex-col items-start gap-2 rounded-lg bg-foreground/[0.04] px-3 py-2 text-sm text-muted-foreground">
      <p>{covered.length ? t.covered(andList(covered)) : t.none}</p>
      {write && (
        <div className="flex flex-wrap items-center gap-3">
          {target && etag !== null && (
            <Button type="button" size="sm" variant="outline" className="h-auto min-h-8 max-w-full whitespace-normal py-1 text-left max-sm:min-h-11" busy={busy && "run"} disabled={busy || rereading(divisions)} onClick={() => void send(target, { add: target.project }, etag)}>
              {busy ? t.starting : t.start(target.name, name)}
            </Button>
          )}
          <a href={TEAM_HREF} className="rounded-sm underline underline-offset-2 focus-ring max-sm:inline-flex max-sm:min-h-11 max-sm:items-center">{t.choose}</a>
          <RereadNote show={!!target && etag !== null && rereading(divisions)} />
        </div>
      )}
      {write && readError && (
        <p role="alert" className="flex flex-wrap items-center gap-2 text-tone-danger-fg">
          {t.read(readError.message)}
          <Button type="button" size="sm" variant="outline" className="max-sm:min-h-11" onClick={() => setTick((n) => n + 1)}>{t.retry}</Button>
        </p>
      )}
      {problem && <p role="alert" className="text-tone-danger-fg">{problem}</p>}
      {done && (
        <Toast tone="success" onClose={close} action={{ label: t.undo, onClick: () => void send(done.project, { remove: done.project.project }, done.etag) }}>
          {t.started(done.project.name, name)}
        </Toast>
      )}
    </div>
  );
}
