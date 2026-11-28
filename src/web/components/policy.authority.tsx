import { useState } from "react";
import { ConfirmDialog } from "@/components/confirm.dialog.tsx";
import { Panel } from "@/components/panel.tsx";
import { GrantsTable } from "@/components/policy.authority.grants.tsx";
import { ScopeEditor } from "@/components/policy.authority.scope.tsx";
import { useApi } from "@/lib/api.client.ts";
import { AUTHORITY_PATH, type AuthorityResponse, type DelegationPatch, managerNames, revokeAllGrants, revokeGrant, saveDelegation, todayLine } from "@/lib/authority.client.ts";

export const AUTHORITY_HEADER = "Managers decide their workers' permissions within this scope.";
export const BYPASS_NOTE = "When you run with bypass permissions, managers also decide owner-only actions (push, publish, deploy). Secrets and host control always stay protected.";
export const POLICY_OFF_NOTE = "Turn the policy on for this to apply";

interface Props { readOnly: boolean; tick: number; onDone: (text: string) => void; onFailure: (e: unknown) => void }

/** The data-free body of the card, so tests can render it. */
export function AuthorityBody({ data, readOnly, busy, onSave, onRevoke, onRevokeAll }: {
  data: AuthorityResponse; readOnly: boolean; busy: boolean; onSave: (p: DelegationPatch) => void;
  onRevoke: Parameters<typeof GrantsTable>[0]["onRevoke"]; onRevokeAll: () => void;
}) {
  const names = managerNames(data);
  return (
    <>
      <p className="text-sm">{AUTHORITY_HEADER}</p>
      {!data.policyEnabled && <p className="text-xs text-muted-foreground">{POLICY_OFF_NOTE}</p>}
      <ScopeEditor delegation={data.delegation} readOnly={readOnly} busy={busy} names={names} onSave={onSave} />
      <p className="text-xs text-muted-foreground">{BYPASS_NOTE}</p>
      {data.hostDown && <p className="text-xs text-muted-foreground">The host is not running, so active grants can't be listed.</p>}
      <GrantsTable grants={data.grants} readOnly={readOnly} busy={busy} onRevoke={onRevoke} onRevokeAll={onRevokeAll} />
      <p className="text-xs text-muted-foreground">{todayLine(data.today)}</p>
    </>
  );
}

/** Policy page card: the scope managers may grant within, the grants they made and today's use. Shown even when the policy is off. */
export function PolicyAuthority({ readOnly, tick, onDone, onFailure }: Props) {
  const [reload, setReload] = useState(0);
  const [busy, setBusy] = useState(false);
  const [confirmAll, setConfirmAll] = useState(false);
  const { data } = useApi<AuthorityResponse>(AUTHORITY_PATH, {}, tick + reload);
  if (!data) return null;
  const run = async (work: () => Promise<unknown>, done: string) => {
    setBusy(true);
    try {
      await work();
      setConfirmAll(false);
      onDone(done);
      setReload((n) => n + 1);
    } catch (e) {
      onFailure(e);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Panel title="Authority">
      <AuthorityBody data={data} readOnly={readOnly} busy={busy}
        onSave={(p) => run(() => saveDelegation(p, data.etag), "Authority scope saved.")}
        onRevoke={(g) => run(() => revokeGrant(g), `Revoked the grant for ${g.agentType}.`)} onRevokeAll={() => setConfirmAll(true)} />
      <ConfirmDialog open={confirmAll} busy={busy} destructive title="Revoke all grants?" confirmLabel="Revoke all"
        body="Every worker grant from every manager ends now." onConfirm={() => run(revokeAllGrants, "Revoked all grants.")} onCancel={() => setConfirmAll(false)} />
    </Panel>
  );
}
