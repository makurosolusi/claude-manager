import { History } from "lucide-react";
import type { ManagerRow } from "../../server/managers.types.ts";
import { ProjectName } from "@/components/name.mark.tsx";
import { ROW } from "@/components/workspace.recents.tsx";
import { RowMeta } from "@/components/workspace.projects.mark.tsx";
import { isCentralRow } from "@/lib/central.ts";
import { cn } from "@/lib/cn.ts";
import type { WorkspaceRoot } from "@/lib/workspace.client.ts";
import { callNameOf } from "@/lib/manager.callname.ts";
import { whoOf } from "@/lib/workspace.sidebar.managers.ts";
import { ownerOf, stateOfRow } from "@/lib/workspace.sidebar.model.ts";
import { chatWords, markOf } from "@/lib/workspace.sidebar.words.ts";
import { words } from "../../lang/lang.ts";

const SAY = words({ latest: "Latest chats" }, { latest: "Chat terbaru" });

/** Chats on top of the phone's drawer. */
export const LATEST_MAX = 5;
const lastAt = (m: ManagerRow): string => m.lastEventAt ?? m.createdAt;

export interface LatestChat { m: ManagerRow; root: WorkspaceRoot }

/** His latest open chats of every listed project, newest first; without the one he is in and Central, which has its own menu entry. */
export const latestChats = (managers: readonly ManagerRow[], roots: readonly WorkspaceRoot[], current: string | undefined): LatestChat[] =>
  managers.filter((m) => m.id !== current && !isCentralRow(m))
    .flatMap((m) => { const root = ownerOf(m.cwd, roots); return root ? [{ m, root }] : []; })
    .sort((a, b) => lastAt(b.m).localeCompare(lastAt(a.m)))
    .slice(0, LATEST_MAX);

/** "Latest chats": title, what it does now, its project and how long ago; one tap opens it. */
export function LatestChats({ chats, titleOf, hrefOf, onNavigate }: { chats: readonly LatestChat[]; titleOf: (m: ManagerRow) => string; hrefOf: (root: string, chat: string) => string; onNavigate: () => void }) {
  if (!chats.length) return null;
  return (
    <section aria-label={SAY().latest} className="flex-none border-b px-1.5 pb-2">
      <h2 className="flex h-14 items-center gap-1.5 px-2 text-sm font-semibold"><History aria-hidden className="size-4 shrink-0 text-muted-foreground" />{SAY().latest}</h2>
      <ul className="flex flex-col">
        {chats.map(({ m, root }) => {
          const state = stateOfRow(m);
          return (
            <li key={m.id}>
              <a href={hrefOf(root.id, m.id)} onClick={onNavigate} className={cn(ROW, "h-auto min-h-12 py-1.5 max-sm:h-auto")}>
                <span className="flex min-w-0 flex-1 flex-col gap-0.5 leading-tight">
                  <span className="line-clamp-2 [overflow-wrap:anywhere]">{titleOf(m)}</span>
                  <RowMeta who={whoOf({ agent: m.agent, ...(m.callName && m.animal ? { call: callNameOf(m), animal: m.animal } : {}) })} state={state} mark={markOf(state)} words={chatWords(state)} tail={<ProjectName name={root.name} className="max-w-full" />} at={lastAt(m)} />
                </span>
              </a>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
