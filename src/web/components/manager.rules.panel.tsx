import type { LucideIcon } from "lucide-react";
import { Check, Hand, Info, X } from "lucide-react";
import type { ManagerRecord } from "../../host/host.types.ts";
import { OWNER_ONLY } from "../../policy/policy.owner.ts";
import type { PolicyResponse } from "../../server/policy.types.ts";
import { AgentAvatar } from "@/components/agent.avatar.tsx";
import { SelfWorkMeter } from "@/components/selfwork.meter.tsx";
import { useApi } from "@/lib/api.client.ts";
import { AUTHORITY_PATH, byLabel, timeLeft, type AuthorityResponse } from "@/lib/authority.client.ts";
import { hashHref } from "@/lib/hash.route.ts";
import { grantScope, overlaysOf, VERDICT_LABEL, workerRules, type Verdict } from "@/lib/manager.rules.ts";
import { CAP_PLAIN } from "@/lib/policy.matrix.ts";
import { useSelfWork, type SelfWork } from "@/lib/selfwork.ts";

const VERDICT_ICON: Record<Verdict, LucideIcon> = { allowed: Check, ask: Hand, blocked: X, default: Info };
const LINK = "text-sm underline underline-offset-4 outline-hidden focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring max-sm:flex max-sm:min-h-11 max-sm:items-center";
const Section = ({ title, children }: { title: string; children: React.ReactNode }) => (
  <section className="flex flex-col gap-1.5"><h3 className="text-xs font-semibold text-muted-foreground">{title}</h3>{children}</section>
);
const noWork = (w: SelfWork | undefined) => !w || w.edit + w.shell + w.read + w.dispatch === 0;

interface Props { manager: Pick<ManagerRecord, "id" | "agent">; policy?: PolicyResponse; authority?: AuthorityResponse; work?: SelfWork }

/** The rules a manager works under, in plain words: its role, what its workers may do, what it may grant, the permissions it gave, and what only you can do. */
export function RulesView({ manager: m, policy, authority, work }: Props) {
  const caps = authority ? grantScope(authority.delegation, m.id) : [];
  const given = authority ? overlaysOf(authority.overlays, m.id) : [];
  return (
    <div className="flex flex-col gap-4 p-4">
      <Section title="Its role"><p className="flex items-center gap-2 text-sm"><AgentAvatar role={m.agent} size={20} decorative />{m.agent}{m.agent === "manager" ? " (preset)" : ""}</p></Section>
      <Section title="What its workers may do">
        {!policy ? <p className="text-sm text-muted-foreground">Loading policy…</p> : (
          <ul className="flex flex-col gap-1.5">
            {workerRules(policy.rows).map((r) => (
              <li key={r.role} className="flex flex-col gap-0.5 text-sm">
                <span className="flex items-center gap-1.5 font-medium"><AgentAvatar role={r.role} size={20} decorative />{r.role}</span>
                {r.groups.map((g) => {
                  const Icon = VERDICT_ICON[g.verdict];
                  return <span key={g.verdict} className="flex items-start gap-1.5 text-xs text-muted-foreground"><Icon aria-hidden className="mt-0.5 size-3.5 shrink-0" /><span><b className="font-medium text-foreground">{VERDICT_LABEL[g.verdict]}:</b> {g.caps.map((c) => CAP_PLAIN[c]).join(", ")}</span></span>;
                })}
              </li>
            ))}
          </ul>
        )}
      </Section>
      <Section title="What it may grant">
        {!authority ? <p className="text-sm text-muted-foreground">Loading…</p> : (
          <p className="text-sm">{caps.length ? caps.map((c) => CAP_PLAIN[c]).join(", ") : "Nothing"}{caps.length > 0 && ` · up to ${authority.delegation.maxTtlMin} min per grant`}</p>
        )}
      </Section>
      <Section title="Temporary permissions it gave">
        {given.length === 0 ? <p className="text-sm text-muted-foreground">None right now.</p> : (
          <ul className="flex flex-col gap-1 text-sm">
            {given.map((o) => <li key={o.id}>{o.row}: {CAP_PLAIN[o.cap]} · {timeLeft(o.until)} left · {byLabel(o.by)}{o.reason ? ` · ${o.reason}` : ""}</li>)}
          </ul>
        )}
      </Section>
      <p className="text-sm">Reports to you. Only you can: {OWNER_ONLY}.</p>
      <div className="flex flex-col">
        <a className={LINK} href={hashHref("/policy")}>Change on the Policy page</a>
        <a className={LINK} href={hashHref("/policy")}>Change what managers may grant</a>
      </div>
      {!noWork(work) && <SelfWorkMeter work={work} />}
    </div>
  );
}

/** Rules tab: fetches the policy and authority, and this manager's own-work counts. */
export function RulesPanel({ manager }: { manager: Props["manager"] }) {
  const policy = useApi<PolicyResponse>("/api/policy").data;
  const authority = useApi<AuthorityResponse>(AUTHORITY_PATH).data;
  const work = useSelfWork([manager.id])[manager.id];
  return <RulesView manager={manager} policy={policy} authority={authority} work={work} />;
}
