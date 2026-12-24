import { REQUESTS_NAME, REQUESTS_REGION_ID } from "@/components/requests.toggle.tsx";
import { Button } from "@/components/ui/button.tsx";
import { FOCUS } from "@/components/workspace.header.tsx";
import { REQUESTS_POLL_MS, RequestsView } from "@/components/workspace.dock.requests.tsx";
import { cn } from "@/lib/cn.ts";
import { pickTask } from "@/lib/companion.focus.ts";
import { usePrivacy } from "@/lib/privacy.ts";
import { readPageOne, useRequestsState } from "@/lib/requests.store.ts";
import { REQUEST_WORDS } from "@/lib/requests.words.ts";
import { useDockRead } from "@/lib/workspace.dock.read.ts";
import { words } from "../../lang/lang.ts";
import type { RequestRow } from "../../tasks/requests.types.ts";

const SAY = words({ back: "Back to chat" }, { back: "Kembali ke chat" });

interface Props {
  /** A project folder, or `ALL_PROJECTS`; undefined while it is not known yet. */
  project: string | undefined;
  readOnly: boolean;
  /** The chat Ask leads to for a row; undefined: that row has no Ask. */
  askHref: (row: RequestRow) => string | undefined;
  /** Shown as "Back to chat". */
  backHref?: string;
}

/** "My requests" on a full page: the heading, a failed read with Retry, and the list. */
export function RequestsScreen({ project, readOnly, askHref, backHref }: Props) {
  const key = project ?? "";
  const s = useRequestsState(key);
  const read = useDockRead(() => readPageOne(key), { on: !!project, ms: REQUESTS_POLL_MS, key });
  const hidePaths = usePrivacy();
  const t = REQUEST_WORDS();
  const askFor = (row: RequestRow) => {
    const href = askHref(row);
    // Pointed at after the move, so the message carries the page it is written on.
    return href === undefined ? undefined : () => { location.hash = href; pickTask(row.id!, row.title); };
  };
  return (
    <section id={REQUESTS_REGION_ID} aria-label={REQUESTS_NAME().requests} className="flex min-h-0 min-w-0 flex-1 flex-col gap-3 overflow-y-auto p-3">
      <div className="mx-auto flex w-full max-w-5xl min-w-0 flex-wrap items-center justify-between gap-2">
        <h2 className="text-lg font-medium">{REQUESTS_NAME().requests}</h2>
        {backHref && <a href={backHref} onClick={(e) => { e.preventDefault(); location.replace(backHref); }} className={cn("inline-flex min-h-9 items-center rounded-md px-2 text-sm text-muted-foreground hover:text-foreground max-sm:min-h-11", FOCUS)}>{SAY().back}</a>}
      </div>
      {s.failed && (
        <div role="alert" className="mx-auto flex w-full max-w-5xl min-w-0 flex-wrap items-center gap-2 text-xs text-tone-danger-fg">
          <span className="min-w-0 break-words">{t.failed} {read.fail?.message}</span>
          <Button type="button" size="xs" variant="outline" className="max-sm:h-11" onClick={() => void read.reload()}>{t.retry}</Button>
        </div>
      )}
      {(s.days.length > 0 || !s.failed) && <RequestsView project={key} hidePaths={hidePaths} readOnly={readOnly} askFor={askFor} />}
    </section>
  );
}
