// A plain click on a task link anywhere in the Workspace opens the task here, over the page, instead of going to the Tasks page.
import { useEffect, useRef, useState } from "react";
import { ArrowLeft, CircleCheck, CircleDashed, Eye, OctagonAlert, TriangleAlert, type LucideIcon } from "lucide-react";
import { AskButton, CardActions, TAP } from "@/components/card.actions.tsx";
import { DetailWindow } from "@/components/detail.window.tsx";
import { once } from "@/components/requests.actions.tsx";
import { TaskBody, useTaskDetail, type TaskController, type TaskDraft } from "@/components/task.body.tsx";
import { TaskChips } from "@/components/tasks.board.tsx";
import { TASKS_REGION_ID } from "@/components/tasks.panel.tsx";
import { Button, buttonVariants } from "@/components/ui/button.tsx";
import type { VerdictLevel } from "@/components/verdict.line.tsx";
import { COMPOSER_ID, focusComposer } from "@/components/workspace.composer.tsx";
import { workspaceHref } from "@/components/workspace.rail.tsx";
import { cn } from "@/lib/cn.ts";
import { TONE_CLASSES, type ToneKey } from "@/lib/color.tokens.ts";
import { pickTask } from "@/lib/companion.focus.ts";
import { TASK_ACT_ICON } from "@/lib/icon.map.ts";
import { useNow } from "@/lib/now.ts";
import { usePrivacy } from "@/lib/privacy.ts";
import { askedText, fullDate, REQUEST_WORDS, resultText } from "@/lib/requests.words.ts";
import { taskOfLink, walkOf } from "@/lib/task.open.ts";
import { cardTitle } from "@/lib/tasks.docs.ts";
import { useTasksLink } from "@/lib/tasks.link.ts";
import { TASK_WORDS } from "@/lib/tasks.smart.words.ts";
import { ownerName, type VerdictButton } from "@/lib/tasks.verdict.ts";
import { words } from "../../lang/lang.ts";
import type { ManagerRow } from "../../server/managers.types.ts";
import { taskRef, type Task } from "../../tasks/tasks.types.ts";

const SAY = words(
  {
    loading: "Loading the task", failed: (why: string) => `Could not read the task: ${why}`, retry: "Try again", gone: "This task no longer exists.",
    page: "Open in Tasks", back: (name: string) => `Back to ${name}`, nothing: "Nothing you need to do.",
  },
  {
    loading: "Memuat tugas", failed: (why) => `Tugas tidak bisa dibaca: ${why}`, retry: "Coba lagi", gone: "Tugas ini sudah tidak ada.",
    page: "Buka di Tasks", back: (name) => `Kembali ke ${name}`, nothing: "Anda tidak perlu melakukan apa-apa.",
  },
);

const LOOK: Record<VerdictLevel, { tone: ToneKey; Icon: LucideIcon }> = {
  good: { tone: "success", Icon: CircleCheck }, info: { tone: "info", Icon: Eye }, warn: { tone: "warning", Icon: TriangleAlert },
  bad: { tone: "danger", Icon: OctagonAlert }, unknown: { tone: "neutral", Icon: CircleDashed },
};

interface ActionsProps { c: TaskController; chat: string | null; readOnly: boolean; name: string; onAsk?: () => void }

/** The request window's line of actions. While nothing is asked of him, the decisions wait under "⋯". */
function WindowActions({ c, chat, readOnly, name, onAsk }: ActionsProps) {
  const t = REQUEST_WORDS();
  // Open chat and Start a manager only go somewhere else; the rest write, so a read-only dashboard has none of them.
  const buttons = (c.verdict?.buttons ?? []).filter((b) => (b.act === "chat" ? chat : !readOnly));
  const hrefOf = (b: VerdictButton) => (b.act === "chat" ? chat! : b.act === "start" ? workspaceHref(c.d!.task.cwd) : undefined);
  const quiet = !!c.verdict?.quiet;
  const main = quiet ? [] : buttons.map((b, i) => {
    const variant = i === 0 ? "outline" : "ghost";
    const link = hrefOf(b);
    const Icon = TASK_ACT_ICON[b.act];
    return link
      ? <a key={b.act} href={link} className={cn(buttonVariants({ size: "xs", variant }), TAP)}>{b.label}</a>
      : <Button key={b.act} type="button" size="xs" variant={variant} className={cn("shrink-0", TAP)} aria-label={t.actOn(b.label, name)} disabled={c.busy} onClick={(e) => once(e, () => c.press(b))}>{Icon && <Icon aria-hidden />}{b.label}</Button>;
  });
  return (
    <CardActions
      main={main.length > 0 ? main : undefined}
      ask={onAsk && <AskButton label={t.askAbout(name)} title={t.ask} onClick={onAsk} />}
      more={quiet ? buttons.map((b) => ({ label: b.label, name: t.actOn(b.label, name), disabled: c.busy, onClick: () => c.press(b) })) : []}
      moreLabel={t.moreFor(name)}
    />
  );
}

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
  // The titles read in this window, so a way back and a parent are named.
  const titles = useRef(new Map<number, string>()).current;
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
  if (t) titles.set(t.id, cardTitle(t));
  const backName = back == null ? undefined : titles.get(back) ?? taskRef(back);
  // The sentence's look is the one the task's row has: blue while somebody is on it.
  const look = t && verdict ? LOOK[t.status === "review" || (t.status === "in_progress" && verdict.level === "good") ? "info" : verdict.level] : null;

  return (
    <DetailWindow
      open={view !== null}
      onClose={close}
      opener={returnTo}
      guard={c.text.trim() !== "" || !!c.back?.trim()}
      title={t ? cardTitle(t) : ref}
      state={(
        <div className="flex min-w-0 flex-col gap-0.5 text-xs">
          {verdict && look && (
            <span className={cn("flex min-w-0 items-start gap-1", look.tone === "neutral" ? "text-muted-foreground" : TONE_CLASSES[look.tone].text)}>
              <look.Icon aria-hidden className="mt-0.5 size-3 shrink-0" />
              <span className="min-w-0 break-words">{verdict.title}</span>
            </span>
          )}
          {verdict?.quiet && <span className="text-muted-foreground">{say.nothing}</span>}
          <span className="flex flex-wrap items-center gap-x-2 gap-y-1 text-muted-foreground">
            {t && (
              <>
                <span title={fullDate(t.createdAt)}>{[ref, ownerName(t.assigneeName ?? t.assigneeRole), askedText(t.createdAt, now, TASK_WORDS().made)].filter(Boolean).join(" · ")}</span>
                {/* Only the warnings: who is in the line, the priority under "Details". */}
                <TaskChips t={{ ...t, assigneeName: null, priority: 2 }} now={now} noMerge />
              </>
            )}
            {taskId != null && <a href={href(taskId)} data-task-page className="ml-auto rounded-sm underline-offset-2 hover:underline focus-ring max-sm:inline-flex max-sm:min-h-11 max-sm:items-center">{say.page}</a>}
          </span>
        </div>
      )}
      footer={t && c.back === null && (verdict?.buttons.length || canAsk) ? (
        <div data-task-window>
          <WindowActions c={c} chat={chat} readOnly={readOnly} name={ref} onAsk={canAsk ? () => ask(t) : undefined} />
        </div>
      ) : undefined}
      walk={view && view.trail.length === 0 ? { at: view.at, of: view.walk.length, onStep: (by) => setView({ ...view, at: view.at + by }) } : undefined}
    >
      <div ref={content} data-task-window className="flex min-h-72 flex-col gap-5 px-4 pt-4 text-sm">
        {c.toasts}
        {back != null && (
          <Button type="button" size="sm" variant="ghost" className="-my-2 -ml-2.5 max-w-full self-start max-sm:min-h-11" aria-label={say.back(backName!)} title={backName} onClick={() => setView({ ...view!, trail: view!.trail.slice(0, -1) })}>
            <ArrowLeft aria-hidden /><span className="min-w-0 truncate">{backName}</span>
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
            {result && <p className="break-words">{result}</p>}
            <TaskBody c={c} chat={chat} readOnly={readOnly} taskHref={href} now={now} folded backTo={back} parentName={d.task.parentId == null ? undefined : titles.get(d.task.parentId)} />
          </>
        )}
      </div>
    </DetailWindow>
  );
}
