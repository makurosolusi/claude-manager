import { appendEvent, type EventKind } from "../events/events.log.ts";

type Log = (line: string) => void;
type Append = (kind: EventKind, project: string | null, detail: string) => Promise<unknown>;

const BUG_PREFIX = "bug: ";

/** Wraps a host log so each `bug: ...` line is also recorded as a global `bug` event the dashboard shows; other lines pass through. */
export function withBugEvents(log: Log, append: Append = appendEvent): Log {
  return (line) => {
    log(line);
    if (!line.startsWith(BUG_PREFIX)) return;
    append("bug", null, line.slice(BUG_PREFIX.length)).catch((err: unknown) => {
      log(`telegram: could not record a bug event: ${err instanceof Error ? err.message : String(err)}`);
    });
  };
}
