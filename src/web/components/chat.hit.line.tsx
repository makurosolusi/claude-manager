import type { ReactNode } from "react";

/** The line of a search result, the matching words marked. Plain text: nothing in it is ever read as markup. */
export function HitLine({ line, marks }: { line: string; marks: readonly [number, number][] }) {
  const parts: ReactNode[] = [];
  let at = 0;
  for (const [from, to] of marks) {
    parts.push(line.slice(at, from), <mark key={from} className="rounded-xs bg-tone-warning-bg font-medium text-foreground">{line.slice(from, to)}</mark>);
    at = to;
  }
  return <>{parts}{line.slice(at)}</>;
}
