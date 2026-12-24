// Engine "A": the one memory search (memory.search.ts), asked with the question and its wordings. Documents and tasks are found
// only as far as memory.db of the data dir holds them.

import { projectRootOf } from "../host/pins.ts";
import { memorySearch, type Hit } from "../memory/memory.search.ts";
import type { EngineOptions } from "./memory.eval.today.ts";
import type { Engine, EvalHit } from "./memory.eval.types.ts";

/** The set names an item by where it lives: the owner's words and decisions are notes or chat messages there. */
function toEvalHit({ source, ref }: Hit): EvalHit {
  if (source === "task" || source === "document") return { source, ref };
  return { source: ref.includes("/") ? "chat" : "note", ref };
}

export function memoryEngine(o: EngineOptions): Engine {
  const projects = [o.chatFolder ?? projectRootOf(o.cwd)];
  return { name: "A", search: async ({ q, wordings }) => memorySearch({ query: q, wordings, projects }).hits.map(toEvalHit) };
}
