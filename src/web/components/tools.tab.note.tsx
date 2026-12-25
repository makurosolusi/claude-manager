import type { ToolRow } from "../../tools/tools.types.ts";
import { useApi } from "@/lib/api.client.ts";
import { fmtInt } from "@/lib/format.ts";
import { words } from "../../lang/lang.ts";

/** Here and not in tools.view.ts, which would bring the page's words into the first load. */
export const TOOLS_PATH = "/tools";
export const TOOLS_API = "/api/tools";

// Its own two words, not the page's table: this sits in the section strip, which comes with the first load.
const SAY = words({ fresh: (n: number) => `${fmtInt(n)} new` }, { fresh: (n) => `${fmtInt(n)} baru` });

/** The quiet "2 new" beside the Tools tab. */
export function ToolsTabNote({ tick }: { tick: number }) {
  const { data } = useApi<ToolRow[]>(TOOLS_API, {}, tick);
  const n = Array.isArray(data) ? data.filter((r) => r.isNew).length : 0;
  return n ? <span className="text-xs font-normal text-muted-foreground">{SAY().fresh(n)}</span> : null;
}
