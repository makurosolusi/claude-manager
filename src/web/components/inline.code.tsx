import { Fragment } from "react";

/** Plain text where `backticked` parts become <code>: no raw backticks on screen. An unmatched backtick stays as typed. */
export function InlineCode({ text }: { text: string }) {
  const parts = text.split(/`([^`]+)`/);
  return <>{parts.map((p, i) => (i % 2 === 1 ? <code key={i} className="rounded-sm bg-muted px-1 py-0.5 font-mono text-[0.92em] text-foreground">{p}</code> : <Fragment key={i}>{p}</Fragment>))}</>;
}
