import { useState } from "react";
import { NoticeBar } from "@/components/notice.bar.tsx";
import { useApi } from "@/lib/api.client.ts";
import { claudeHref } from "@/lib/claude.params.ts";
import { plural } from "@/lib/format.ts";
import type { PolicyConflict } from "../../server/policy.types.ts";

const CELL = { allow: "Allow", ask: "Ask", deny: "Block", default: "Default" } as const;

/** Notice above the matrix when the owner's CLAUDE.md files disagree with it; each line opens the Claude page's CLAUDE.md tab. */
export function PolicyConflicts({ tick }: { tick: number }) {
  const [hidden, setHidden] = useState(false);
  const { data } = useApi<PolicyConflict[]>("/api/policy/conflicts", {}, tick);
  const items = data?.filter((c) => !c.info) ?? [];
  if (hidden || !items.length) return null;
  return (
    <NoticeBar tone="warning" onClose={() => setHidden(true)}>
      <details>
        <summary className="cursor-pointer">
          Your CLAUDE.md disagrees with the matrix in {plural(items.length, "place")}. Managers follow the matrix.
        </summary>
        <ul className="mt-2 flex flex-col gap-1">
          {items.map((c) => (
            <li key={`${c.file}:${c.line}:${c.cap}`}>
              <a className="underline underline-offset-2" href={claudeHref("memory")}>{c.file}:{c.line}</a>{" "}
              says “{c.quote}”, but {c.cap} is {CELL[c.cell]}. Edit the line or change the cell.
            </li>
          ))}
        </ul>
      </details>
    </NoticeBar>
  );
}
