import { useState, type ReactNode } from "react";
import { Archive, Copy, Maximize2, MessageSquareShare } from "lucide-react";
import type { SessionListRow } from "../../server/dashboard.types.ts";
import { NoticeBar } from "@/components/notice.bar.tsx";
import { workspaceHref } from "@/components/workspace.rail.tsx";
import { cn } from "@/lib/cn.ts";
import { runContinue } from "@/lib/continue.session.ts";
import { SESSIONS_PATH } from "@/lib/sessions.query.ts";

const ICON_BTN = "inline-flex size-7 items-center justify-center rounded-md text-muted-foreground outline-hidden hover:bg-accent hover:text-foreground focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring disabled:opacity-50 max-sm:size-11";

/** Full-page detail of a session. */
export const detailHref = (id: string) => `#${SESSIONS_PATH}/${encodeURIComponent(id)}`;

/** The session as a Workspace chat (resumed, or forked when it cannot be): opens it there; a failure becomes a notice. Copy id reports here too. */
export function useSessionActions() {
  const [busy, setBusy] = useState<string | null>(null);
  const [say, setSay] = useState<{ tone: "success" | "danger"; text: string } | null>(null);
  const resume = async (r: Pick<SessionListRow, "id" | "project_cwd" | "main_agent">) => {
    setBusy(r.id);
    setSay(null);
    // A session with no recorded agent was a plain Claude chat (the transcript records every `--agent`): it resumes as one, as the Workspace's
    // own history does, instead of the host's default manager.
    const res = await runContinue({ sessionId: r.id, cwd: r.project_cwd, continueOptions: ["resume", "fork"], agent: r.main_agent ?? "claude", workspace: true });
    setBusy(null);
    if (res.ok) location.hash = workspaceHref(r.project_cwd ?? undefined, res.id);
    else setSay({ tone: "danger", text: `Couldn't continue session ${r.id.slice(0, 8)} in Workspace: ${res.fail.text}` });
  };
  const copy = async (id: string) => {
    try {
      await navigator.clipboard.writeText(id);
      setSay({ tone: "success", text: "Session id copied." });
    } catch (err) {
      setSay({ tone: "danger", text: `Couldn't copy session id ${id.slice(0, 8)}: ${err instanceof Error ? err.message : String(err)}` });
    }
  };
  const notice: ReactNode = say && <NoticeBar tone={say.tone} onClose={() => setSay(null)}>{say.text}</NoticeBar>;
  return { busy, resume, copy, notice };
}

export type SessionActions = ReturnType<typeof useSessionActions>;

interface Props { r: SessionListRow; actions: SessionActions; canWrite: boolean; onArchive: (id: string) => void }

/** Row actions shown on hover or focus (always below sm): continue in Workspace, open the full page, archive, copy id. */
export function RowActions({ r, actions, canWrite, onArchive }: Props) {
  const label = r.title ?? r.id;
  const btn = (icon: ReactNode, name: string, onClick: () => void, disabled = false) => (
    <button type="button" title={name} aria-label={`${name}: ${label}`} disabled={disabled} onClick={(e) => { e.stopPropagation(); onClick(); }} className={ICON_BTN}>{icon}</button>
  );
  return (
    <span className={cn("flex items-center justify-end gap-0.5 sm:opacity-0 sm:group-hover/row:opacity-100 sm:group-focus-within/row:opacity-100")}>
      {canWrite && btn(<MessageSquareShare aria-hidden className="size-3.5" />, "Continue in Workspace", () => void actions.resume(r), actions.busy !== null)}
      <a href={detailHref(r.id)} title="Open full page" aria-label={`Open full page: ${label}`} onClick={(e) => e.stopPropagation()} className={ICON_BTN}><Maximize2 aria-hidden className="size-3.5" /></a>
      {canWrite && !r.archived && btn(<Archive aria-hidden className="size-3.5" />, "Archive", () => onArchive(r.id))}
      {btn(<Copy aria-hidden className="size-3.5" />, "Copy id", () => void actions.copy(r.id))}
    </span>
  );
}
