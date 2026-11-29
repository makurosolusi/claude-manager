import { Lock } from "lucide-react";
import { Panel } from "@/components/panel.tsx";
import { ownerAskRules, SECRET_DENY_RULES } from "../../policy/policy.presets.ts";

const Rules = ({ title, rules }: { title: string; rules: readonly string[] }) => (
  <div className="flex min-w-0 flex-col gap-1.5">
    <h3 className="text-xs font-medium text-foreground">{title}</h3>
    <ul className="flex flex-wrap gap-1">
      {rules.map((r) => <li key={r} className="rounded-sm border bg-muted/40 px-1.5 py-0.5 font-mono text-[11px] break-all">{r}</li>)}
    </ul>
  </div>
);

/** Said while some row allows push: the settings file then carries only the `rm -r` ask rules. */
export const pushOffNote = (roles: readonly string[]): string =>
  `Push-family settings rules are off because ${roles.join(", ")} may push on their own; the policy hook still asks for the other agents.`;

type OrderView = { session: string; actions: readonly string[]; until: string };

/** One line per active owner order: "Owner orders: push, release until 14:32 (session 1a2b3c4d)". */
export const orderLine = (o: OrderView): string =>
  `Owner orders: ${o.actions.join(", ")} until ${new Date(o.until).toTimeString().slice(0, 5)} (session ${o.session.slice(0, 8)})`;

/** Read-only list of the rules the policy writes: owner-only asks (as written now, see `pushRoles`) and secret denies. */
export function PolicyFloors({ escalate = false, pushRoles = [], orders = [] }: { escalate?: boolean; pushRoles?: readonly string[]; orders?: readonly OrderView[] }) {
  return (
    <Panel title="Owner floors" action={<Lock aria-hidden className="size-3.5 text-muted-foreground" />}>
      <p className="text-sm text-muted-foreground">
        Nobody can switch these off from the UI. {escalate
          ? "Push, publish, deploy and recursive delete always need you: workers hand them to the manager, and only the manager's session asks you. Secrets are never read."
          : "Workers always ask you first for push, publish, deploy and recursive delete, and never read secrets."}
        <code className="mx-1 font-mono text-xs">.env.example</code>is covered too: read it yourself or through the owner.
      </p>
      {pushRoles.length > 0 && <p className="text-sm text-tone-warning-fg">{pushOffNote(pushRoles)}</p>}
      {orders.map((o) => <p key={o.session} className="text-sm text-tone-warning-fg">{orderLine(o)}. Revoke: claude-manager orders clear</p>)}
      <div className="grid gap-4 lg:grid-cols-2">
        <Rules title="Always ask the owner" rules={ownerAskRules(pushRoles.length > 0)} />
        <Rules title="Always denied (secrets)" rules={SECRET_DENY_RULES} />
      </div>
    </Panel>
  );
}
