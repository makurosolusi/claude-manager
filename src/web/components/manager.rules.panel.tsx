import type { ManagerRecord } from "../../host/host.types.ts";
import type { PolicyResponse } from "../../server/policy.types.ts";
import { AgentAvatar } from "@/components/agent.avatar.tsx";
import { SelfWorkMeter } from "@/components/selfwork.meter.tsx";
import { useApi } from "@/lib/api.client.ts";
import { AUTHORITY_PATH, byLabel, timeLeft, type AuthorityResponse } from "@/lib/authority.client.ts";
import { hashHref } from "@/lib/hash.route.ts";
import { overlaysOf } from "@/lib/manager.rules.ts";
import { agentLabel, CAP_PLAIN, DECISION_LABEL, handSet, PROTECT_TEXT } from "@/lib/protection.text.ts";
import { useSelfWork, type SelfWork } from "@/lib/selfwork.ts";

const LINK = "text-sm underline underline-offset-4 outline-hidden focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring max-sm:flex max-sm:min-h-11 max-sm:items-center";
const Section = ({ title, children }: { title: string; children: React.ReactNode }) => (
  <section className="flex flex-col gap-1.5"><h3 className="text-xs font-semibold text-muted-foreground">{title}</h3>{children}</section>
);
const noWork = (w: SelfWork | undefined) => !w || w.edit + w.shell + w.read + w.dispatch === 0;

interface Props { manager: Pick<ManagerRecord, "id" | "agent">; policy?: PolicyResponse; authority?: AuthorityResponse; work?: SelfWork }

/** The rules a manager works under, in plain words: its role, the protection, what you set by hand, and the permissions it gave. */
export function RulesView({ manager: m, policy, authority, work }: Props) {
  const given = authority ? overlaysOf(authority.overlays, m.id) : [];
  const cells = policy ? handSet(policy.rows) : [];
  const grants = policy?.protect === "manager" ? authority?.delegation : undefined;
  return (
    <div className="flex flex-col gap-4 p-4">
      <Section title="Its role"><p className="flex items-center gap-2 text-sm"><AgentAvatar role={m.agent} size={20} decorative />{m.agent}{m.agent === "manager" ? " (preset)" : ""}</p></Section>
      <Section title="Protection">
        <p className="text-sm">{policy ? `${PROTECT_TEXT[policy.protect][0]}. ${PROTECT_TEXT[policy.protect][1]}` : "Loading…"}</p>
        {cells.map((c) => <p key={`${c.row}.${c.cap}`} className="text-sm">{agentLabel(c.row)} · {CAP_PLAIN[c.cap]}: {DECISION_LABEL[c.decision]}</p>)}
      </Section>
      {grants && (
        <Section title="What it may grant">
          <p className="text-sm">{grants.caps.length ? `${grants.caps.map((c) => CAP_PLAIN[c]).join(", ")} · up to ${grants.maxTtlMin} min per grant` : "Nothing"}</p>
        </Section>
      )}
      {given.length > 0 && (
        <Section title="Temporary permissions it gave">
          <ul className="flex flex-col gap-1 text-sm">
            {given.map((o) => <li key={o.id}>{o.row}: {CAP_PLAIN[o.cap]} · {timeLeft(o.until)} left · {byLabel(o.by)}{o.reason ? ` · ${o.reason}` : ""}</li>)}
          </ul>
        </Section>
      )}
      <p className="text-sm">Reports to you.</p>
      <a className={LINK} href={hashHref("/policy")}>Change on the Protection page</a>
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
