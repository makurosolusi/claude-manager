// A plain click on a task link anywhere in the Workspace opens the task here, over the page, instead of going to the Tasks page.
import { useEffect, useRef, useState } from "react";
import { ArrowLeft } from "lucide-react";
import { DetailWindow } from "@/components/detail.window.tsx";
import { TaskBody, TaskButtons, useTaskDetail, type TaskDraft } from "@/components/task.body.tsx";
import { TaskChips } from "@/components/tasks.board.tsx";
import { TASKS_REGION_ID } from "@/components/tasks.panel.tsx";
import { ToneBadge } from "@/components/tone.badge.tsx";
import { Button } from "@/components/ui/button.tsx";
import { VerdictLine } from "@/components/verdict.line.tsx";
import { COMPOSER_ID, focusComposer } from "@/components/workspace.composer.tsx";
import { workspaceHref } from "@/components/workspace.rail.tsx";
import { pickTask } from "@/lib/companion.focus.ts";
import { useNow } from "@/lib/now.ts";
import { usePrivacy } from "@/lib/privacy.ts";
import { resultText } from "@/lib/requests.words.ts";
import { taskOfLink, walkOf } from "@/lib/task.open.ts";
import { cardTitle } from "@/lib/tasks.docs.ts";
import { useTasksLink } from "@/lib/tasks.link.ts";
import { STATUS_LABEL, STATUS_TONE } from "@/lib/tasks.view.ts";
import { words } from "../../lang/lang.ts";
import type { ManagerRow } from "../../server/managers.types.ts";
import { taskRef, type Task } from "../../tasks/tasks.types.ts";

const SAY = words(
  {
    loading: "Loading the task", failed: (why: string) => `Could not read the task: ${why}`, retry: "Try again", gone: "This task no longer exists.",
    page: "Open in Tasks", back: (ref: string) => `Back to ${ref}`, ask: "Ask", askAbout: (ref: string) => `Ask about ${ref}`,
  },
  {
    loading: "Memuat tugas", failed: (why) => `Tugas tidak bisa dibaca: ${why}`, retry: "Coba lagi", gone: "Tugas ini sudah tidak ada.",
    page: "Buka di Tasks", back: (ref) => `Kembali ke ${ref}`, ask: "Tanya", askAbout: (ref) => `Tanya tentang ${ref}`,
  },
);

/** The tasks Previous and Next walk, where in them, and the subtasks or parents opened on top. */
interface View { walk: number[]; at: number; trail: number[] }

interface Props {
  /** Every chat of every project; absent while not read. */
  managers?: readonly ManagerRow[];
  readOnly: boolean;
}

/** Mounted once by the Workspace; without it task links behave as anywhere else. */
export function TaskOpen({ managers, readOnly }: Props) {
  const [view, setView] = useState<View | null>(null);
  const shown = useRef(view);
  shown.current = view;
  const opener = useRef<{ el: HTMLElement; href: string } | null>(null);
  const toComposer = useRef(false);
  const drafts = useRef(new Map<number, TaskDraft>()).current;
  const content = useRef<HTMLDivElement>(null);
  const tasksLink = useTasksLink();
  const hidePaths = usePrivacy();
  const now = useNow();
  const taskId = view ? view.trail.at(-1) ?? view.walk[view.at]! : null;
  const c = useTaskDetail(taskId, { onChanged: () => {}, now, managers, hidePaths, drafts, live: true });
  const { d, error, gone, verdict } = c;

  useEffect(() => {
    // On `document`, so a row's own handler (closing a menu or a drawer) has run first.
    const onClick = (e: MouseEvent) => {
      if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
      const a = (e.target as Element | null)?.closest?.<HTMLAnchorElement>("a[href]");
      if (!a || a.getAttribute("target") || a.hasAttribute("download")) return;
      const href = a.getAttribute("href")!;
      const inside = !!a.closest("[data-task-window]");
      const id = a.hasAttribute("data-task-page") || a.closest(`#${TASKS_REGION_ID}`) ? null : taskOfLink(href);
      if (id == null) {
        // A link that leads away (the chat, the Tasks page) takes the window with it.
        if (inside && href.startsWith("#/")) { toComposer.current = true; setView(null); }
        return;
      }
      e.preventDefault();
      if (inside && shown.current) {
        setView({ ...shown.current, trail: [...shown.current.trail, id] });
        return;
      }
      const walk = walkOf(a.closest("[data-task-walk]")?.getAttribute("data-task-walk"), id);
      opener.current = { el: a, href };
      toComposer.current = false;
      setView({ walk, at: walk.indexOf(id), trail: [] });
    };
    const onHash = () => setView(null);
    document.addEventListener("click", onClick);
    window.addEventListener("hashchange", onHash);
    return () => { document.removeEventListener("click", onClick); window.removeEventListener("hashchange", onHash); };
  }, []);

  // A subtask starts at its top; the walk's steps the window resets itself.
  useEffect(() => { const body = content.current?.parentElement; if (body) body.scrollTop = 0; }, [taskId]);

  const say = SAY();
  const t = d?.task;
  const chat = t?.managerId && t.why !== "manager removed" ? workspaceHref(t.cwd, t.managerId) : null;
  const ref = taskId == null ? "" : taskRef(taskId);
  const href = (id: number) => tasksLink({ task: taskRef(id) });
  const close = () => setView(null);
  // The list may have drawn the row anew, or the menu the link stood in may be gone: the same link elsewhere takes the focus.
  const returnTo = () => {
    if (toComposer.current) return document.getElementById(COMPOSER_ID);
    const from = opener.current;
    if (!from) return null;
    return from.el.isConnected ? from.el : document.querySelector<HTMLElement>(`a[href="${CSS.escape(from.href)}"]`);
  };
  const ask = (task: Task) => {
    pickTask(task.id, cardTitle(task));
    toComposer.current = true;
    close();
    focusComposer();
  };
  const canAsk = !!t && !readOnly && !!document.getElementById(COMPOSER_ID);
  const result = t?.result && (t.status === "done" || t.status === "cancelled") ? resultText({ state: t.status, unverified: t.unverified, checked: false }, t.result) : null;
  const back = view && view.trail.length > 0 ? view.trail.at(-2) ?? view.walk[view.at]! : null;

  return (
    <DetailWindow
      open={view !== null}
      onClose={close}
      opener={returnTo}
      guard={c.text.trim() !== "" || !!c.back?.trim()}
      title={t ? <><span className="mr-1.5 font-mono text-xs font-normal text-muted-foreground">{ref}</span>{cardTitle(t)}</> : ref}
      state={
        <span className="flex flex-wrap items-center gap-1">
          {t && <><ToneBadge tone={STATUS_TONE[t.status]}>{STATUS_LABEL()[t.status]}</ToneBadge><TaskChips t={t} now={now} /></>}
          {taskId != null && <a href={href(taskId)} data-task-page className="ml-auto rounded-sm text-xs text-muted-foreground underline-offset-2 hover:underline focus-ring max-sm:inline-flex max-sm:min-h-11 max-sm:items-center">{say.page}</a>}
        </span>
      }
      footer={t && c.back === null && (verdict?.buttons.length || canAsk) ? (
        <div data-task-window className="flex flex-wrap items-center gap-2">
          <TaskButtons c={c} chat={chat} readOnly={readOnly} />
          {canAsk && <Button type="button" size="sm" variant="ghost" aria-label={say.askAbout(ref)} onClick={() => ask(t)}>{say.ask}</Button>}
        </div>
      ) : undefined}
      walk={view && view.trail.length === 0 ? { at: view.at, of: view.walk.length, onStep: (by) => setView({ ...view, at: view.at + by }) } : undefined}
    >
      <div ref={content} data-task-window className="flex min-h-72 flex-col gap-5 px-4 pt-4 text-sm">
        {c.toasts}
        {back != null && (
          <Button type="button" size="sm" variant="ghost" className="-my-2 self-start px-1 max-sm:min-h-11" onClick={() => setView({ ...view!, trail: view!.trail.slice(0, -1) })}>
            <ArrowLeft aria-hidden />{say.back(taskRef(back))}
          </Button>
        )}
        {gone ? <p role="alert" className="text-muted-foreground">{say.gone}</p> : error && (
          <p role="alert" className="text-tone-danger-fg">{say.failed(error)} <button type="button" onClick={c.load} className="underline focus-ring">{say.retry}</button></p>
        )}
        {!d && !error && !gone && (
          <div role="status" aria-label={say.loading} className="flex flex-col gap-3">
            {["w-2/3", "w-full", "w-5/6", "w-1/2"].map((w) => <span key={w} className={`h-4 animate-pulse rounded bg-muted motion-reduce:animate-none ${w}`} />)}
          </div>
        )}
        {d && verdict && !gone && (
          <>
            <div className="flex flex-col gap-1">
              <VerdictLine level={verdict.level} title={verdict.title} line="" />
              {result && <p className="break-words">{result}</p>}
            </div>
            <TaskBody c={c} chat={chat} readOnly={readOnly} taskHref={href} now={now} folded />
          </>
        )}
      </div>
    </DetailWindow>
  );
}
