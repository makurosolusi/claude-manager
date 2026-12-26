import { useState, type ReactNode } from "react";
import { NoticeBar } from "@/components/notice.bar.tsx";
import { runNeedAct } from "@/components/needs.act.tsx";
import { whyOf } from "@/lib/managers.client.ts";
import type { NeedAct } from "@/lib/overview.suggest.ts";
import { COULDNT } from "@/lib/workspace.dock.read.ts";
import { words } from "../../lang/lang.ts";
import type { NeedItem } from "../../needs/needs.types.ts";
import type { RequestView } from "../../server/policy.requests.api.ts";

const SAY = words(
  { notDeleted: "not deleted", answer: "answer the approval", resume: "resume the chat" },
  { notDeleted: "tidak dihapus", answer: "menjawab permintaan izin", resume: "melanjutkan chat" },
);

interface Note { id: number; text: string; failed?: boolean }
/** An approval he answered here: its keys, its chat and when. */
export interface Answered { keys: readonly string[]; chat: string; at: number }

let ids = 0;

/** "shop: not deleted" for a refused deletion, else the project and what the list says ("shop: allowed"). */
export const noteOf = (project: string, said: string, refusedDelete: boolean): string =>
  `${project}: ${refusedDelete ? SAY().notDeleted : said.charAt(0).toLowerCase() + said.slice(1)}`;

/** What the board's own buttons do, through the same route as the "Needs you" list; each note names its project. */
export function useBoardDecide(): { busy: ReadonlySet<string>; answered: readonly Answered[]; said: ReactNode[]; decide: (project: string, need: NeedItem, act: NeedAct, requests: readonly RequestView[], deletes?: boolean) => void } {
  const [busy, setBusy] = useState<ReadonlySet<string>>(new Set());
  const [answered, setAnswered] = useState<readonly Answered[]>([]);
  const [notes, setNotes] = useState<readonly Note[]>([]);
  const note = (text: string, failed?: boolean) => setNotes((s) => [...s, { id: ++ids, text, failed }]);
  const run = async (project: string, need: NeedItem, act: NeedAct, requests: readonly RequestView[], deletes: boolean) => {
    setBusy((b) => new Set([...b, ...need.keys]));
    const at = Date.now();
    try {
      const done = await runNeedAct(act, need, requests);
      note(noteOf(project, done.text, deletes && act.kind === "approve" && !act.allow));
      if (act.kind === "approve" && need.managerId) setAnswered((a) => [...a, { keys: need.keys, chat: need.managerId!, at }]);
    } catch (e) {
      note(`${project}: ${COULDNT()(act.kind === "resume" ? SAY().resume : SAY().answer, whyOf(e))}`, true);
    } finally {
      setBusy((b) => new Set([...b].filter((k) => !need.keys.includes(k))));
    }
  };
  return {
    busy, answered,
    decide: (project, need, act, requests, deletes = false) => void run(project, need, act, requests, deletes),
    said: notes.map((n) => (
      <NoticeBar key={n.id} tone={n.failed ? "danger" : "success"} onClose={() => setNotes((s) => s.filter((x) => x.id !== n.id))}>
        <span className="[overflow-wrap:anywhere]">{n.text}</span>
      </NoticeBar>
    )),
  };
}
