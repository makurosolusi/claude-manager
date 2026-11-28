import { Button } from "@/components/ui/button.tsx";
import { type AuthorityGrant, timeLeft } from "@/lib/authority.client.ts";

const BTN = "min-h-11 sm:min-h-0";

interface Props {
  grants: AuthorityGrant[];
  /** Hides the buttons (read-only dashboard). */
  readOnly: boolean;
  busy: boolean;
  now?: number;
  onRevoke: (g: AuthorityGrant) => void;
  onRevokeAll: () => void;
}

/** Active grants: manager project, worker type, caps, time left, reason, with Revoke per row and Revoke all unless read-only. */
export function GrantsTable({ grants, readOnly, busy, now, onRevoke, onRevokeAll }: Props) {
  if (!grants.length) return <p className="text-sm text-muted-foreground">No active grants.</p>;
  return (
    <div className="flex min-w-0 flex-col gap-2">
      <div className="overflow-x-auto">
        <table className="w-full text-left text-sm">
          <thead className="text-xs text-muted-foreground">
            <tr><th className="py-1 pr-3 font-medium">Manager</th><th className="pr-3 font-medium">Worker</th><th className="pr-3 font-medium">Caps</th><th className="pr-3 font-medium">Time left</th><th className="pr-3 font-medium">Reason</th>{!readOnly && <th />}</tr>
          </thead>
          <tbody className="divide-y">
            {grants.map((g) => (
              <tr key={`${g.managerId}/${g.id}`}>
                <td className="py-2 pr-3 font-mono">{g.project ?? g.managerId.slice(0, 8)}</td>
                <td className="pr-3 font-mono">{g.agentType}</td>
                <td className="pr-3 font-mono">{g.caps.join(", ")}</td>
                <td className="pr-3 tabular-nums">{timeLeft(g.until, now)}</td>
                <td className="max-w-64 pr-3 break-words">{g.reason}</td>
                {!readOnly && <td className="text-right"><Button size="sm" variant="outline" className={BTN} disabled={busy} onClick={() => onRevoke(g)}>Revoke</Button></td>}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {!readOnly && <div><Button size="sm" variant="outline" className={BTN} disabled={busy} onClick={onRevokeAll}>Revoke all</Button></div>}
    </div>
  );
}
