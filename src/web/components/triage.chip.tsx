import type { ApprovalTriage } from "../../host/host.types.ts";

/** "Triage: looks safe" / "Triage: ask (reason)". Shadow-mode information only: it never answers, so it is text, never a button. */
export function TriageLine({ triage }: { triage: ApprovalTriage }) {
  return (
    <p data-triage={triage.verdict} className="text-xs break-words text-muted-foreground">
      {triage.verdict === "allow" ? "Triage: looks safe" : `Triage: ask (${triage.reason})`}
    </p>
  );
}
