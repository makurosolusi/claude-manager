// Calls to /api/ideas and the one list per project that every message box of that project shows.
import { useEffect, useSyncExternalStore } from "react";
import { IDEAS_API, type Idea, type IdeaAnswer, type IdeaCreate, type IdeaList, type IdeaPatch, type IdeaTake } from "../../ideas/ideas.types.ts";
import { sendJson } from "./api.write.ts";
import { apiJson } from "./workspace.files.ts";

const lists = new Map<string, IdeaList>();
const watchers = new Set<() => void>();
/** The newest read asked per project: an older answer arriving late is dropped. */
const asked = new Map<string, number>();

/** Reads the list again. A failed read keeps what is shown; the next focus, open or write reads again. */
export async function refreshIdeas(root: string): Promise<void> {
  const n = (asked.get(root) ?? 0) + 1;
  asked.set(root, n);
  try {
    const list = await apiJson<IdeaList>("GET", `${IDEAS_API}?root=${encodeURIComponent(root)}`);
    if (asked.get(root) !== n) return;
    lists.set(root, list);
    for (const w of watchers) w();
  } catch (e) {
    console.warn(`ideas: list not read: ${(e as Error).message}`);
  }
}

/** Reads again every list this page has asked for: a write can touch two projects (move). */
const refreshAll = () => Promise.all([...asked.keys()].map(refreshIdeas));

async function write<T>(method: "POST" | "PATCH" | "DELETE", path: string, body?: unknown, rev?: number): Promise<T> {
  const answer = await sendJson<T>(method, path, body, rev === undefined ? "" : String(rev));
  void refreshAll();
  return answer;
}

const item = (id: string) => `${IDEAS_API}/${encodeURIComponent(id)}`;

export const createIdea = async (body: IdeaCreate): Promise<Idea> => (await write<IdeaAnswer>("POST", IDEAS_API, body)).idea;
export const patchIdea = async (id: string, patch: IdeaPatch, rev?: number): Promise<Idea> => (await write<IdeaAnswer>("PATCH", item(id), patch, rev)).idea;
export const deleteIdea = async (id: string): Promise<Idea> => (await write<IdeaAnswer>("DELETE", item(id))).idea;
export const takeIdea = (id: string): Promise<IdeaTake> => write<IdeaTake>("POST", `${item(id)}/take`, {});

const subscribe = (w: () => void) => { watchers.add(w); return () => void watchers.delete(w); };

/** The ideas of `root` (undefined until read): read when a box opens and when the window gets the focus. */
export function useIdeaList(root: string): IdeaList | undefined {
  const read = () => lists.get(root);
  const list = useSyncExternalStore(subscribe, read, read);
  useEffect(() => {
    const again = () => void refreshIdeas(root);
    again();
    addEventListener("focus", again);
    return () => removeEventListener("focus", again);
  }, [root]);
  return list;
}
