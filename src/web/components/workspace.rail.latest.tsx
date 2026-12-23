import type { ManagerRow } from "../../server/managers.types.ts";
import { ROW } from "@/components/workspace.recents.tsx";
import { RowMeta } from "@/components/workspace.projects.mark.tsx";
import { isCentralRow } from "@/lib/central.ts";
import { cn } from "@/lib/cn.ts";
import type { WorkspaceRoot } from "@/lib/workspace.client.ts";
import { ownerOf, stateOfRow } from "@/lib/workspace.sidebar.model.ts";
import { chatWords, markOf } from "@/lib/workspace.sidebar.words.ts";
import { words } from "../../lang/lang.ts";

const SAY = words({ latest: "Latest chats" }, { latest: "Chat terbaru" });

/** Chats on top of the phone's drawer. */
export const LATEST_MAX = 5;
const lastAt = (m: ManagerRow): string => m.lastEventAt ?? m.createdAt;

export interface LatestChat { m: ManagerRow; root: WorkspaceRoot }

/** His latest open chats of every listed project, newest first; without the one he is in and Central, which has its own row. */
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
      <h2 className="flex h-14 items-center px-2 text-sm font-semibold">{SAY().latest}</h2>
      <ul className="flex flex-col">
        {chats.map(({ m, root }) => {
          const state = stateOfRow(m);
          return (
            <li key={m.id}>
              <a href={hrefOf(root.id, m.id)} onClick={onNavigate} className={cn(ROW, "h-12 max-sm:h-12")}>
                <span className="flex min-w-0 flex-1 flex-col gap-0.5 leading-tight">
                  <span className="truncate">{titleOf(m)}</span>
                  <RowMeta mark={markOf(state)} words={chatWords(state)} facts={[root.name]} at={lastAt(m)} />
                </span>
              </a>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
