import type { Intake } from "../lib/types.ts";

/** A banner while intake is paused or stopped (nothing when open or not loaded yet). The message is React text. */
export function IntakeBanner({ intake, onOpen }: { intake: Intake | null; onOpen: () => void }) {
  if (!intake || intake.state === "open") return null;
  const where = intake.projects.length ? ` for ${intake.projects.join(", ")}` : "";
  return (
    <div role="alert" className="flex flex-wrap items-center gap-2 border-b border-tone-warning-border bg-tone-warning-bg px-4 py-2 text-sm text-tone-warning-fg">
      <strong>Intake is {intake.state}{where}.</strong>
      {intake.message && <span>{intake.message}</span>}
      <button type="button" className="underline" onClick={onOpen}>Change</button>
    </div>
  );
}
