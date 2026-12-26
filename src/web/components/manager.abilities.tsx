import type { ReactNode } from "react";
import type { ManagerRecord } from "../../host/host.types.ts";
import type { PolicyResponse } from "../../server/policy.types.ts";
import { useManagerLabel } from "@/components/notes.author.tsx";
import { SelfWorkMeter } from "@/components/selfwork.meter.tsx";
import { abilities, type AbilitySource } from "@/lib/abilities.text.ts";
import { useApi } from "@/lib/api.client.ts";
import { AUTHORITY_PATH, byLabel, timeLeft, type AuthorityResponse } from "@/lib/authority.client.ts";
import { overlaysOf } from "@/lib/manager.rules.ts";
import { settingsHref } from "@/lib/settings.routes.ts";
import { CAP_PLAIN } from "@/lib/protection.text.ts";
import { useSelfWork, type SelfWork } from "@/lib/selfwork.ts";
import { useBudget } from "@/lib/smart.client.ts";
import { words } from "../../lang/lang.ts";

const SAY = words(
  {
    temporary: "Temporary permissions it gave", left: (time: string) => `${time} left`, change: "Change in Protection settings",
    protection: "protection", mayGrant: "what it may grant", budget: "budget",
    failed: (what: string, why: string) => `Couldn't load the ${what}. ${why} Reload the page to try again.`,
  },
  {
    temporary: "Izin sementara yang ia berikan", left: (time) => `sisa ${time}`, change: "Ubah di Settings › Protection",
    protection: "perlindungan", mayGrant: "yang boleh ia izinkan", budget: "anggaran",
    failed: (what, why) => `Gagal memuat ${what}. ${why} Muat ulang halaman untuk mencoba lagi.`,
  },
);

const LINK = "inline-flex min-h-11 items-center text-sm underline underline-offset-4 outline-hidden focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring lg:min-h-0";
const Section = ({ title, children }: { title: string; children: ReactNode }) => (
  <section className="flex flex-col gap-1.5"><h3 className="text-xs font-semibold text-muted-foreground">{title}</h3>{children}</section>
);
const noWork = (w: SelfWork | undefined) => !w || w.edit + w.shell + w.read + w.dispatch === 0;

interface Props extends Omit<AbilitySource, "authority"> { authority?: AuthorityResponse; work?: SelfWork; errors?: readonly string[] }

/** What this manager runs on and may do, in plain sentences, plus the temporary permissions it gave. */
export function AbilitiesView({ work, errors = [], ...s }: Props) {
  const given = s.authority ? overlaysOf(s.authority.overlays, s.manager.id) : [];
  const t = SAY();
  const manager = useManagerLabel();
  return (
    <div className="flex max-w-prose flex-col gap-4 p-4">
      {errors.map((e) => <p key={e} role="alert" className="text-sm break-words text-tone-danger-fg">{e}</p>)}
      {abilities(s).map((a) => (
        <Section key={a.title} title={a.title}>{a.lines.map((l) => <p key={l} className="text-sm break-words">{l}</p>)}</Section>
      ))}
      {given.length > 0 && (
        <Section title={t.temporary}>
          <ul className="flex flex-col gap-1 text-sm">
            {given.map((o) => <li key={o.id} className="break-words">{o.row}: {CAP_PLAIN[o.cap]} · {t.left(timeLeft(o.until))} · {byLabel(o.by, manager)}{o.reason ? ` · ${o.reason}` : ""}</li>)}
          </ul>
        </Section>
      )}
      <a className={LINK} href={settingsHref("protection")}>{t.change}</a>
      {!noWork(work) && <SelfWorkMeter work={work} />}
    </div>
  );
}

/** Abilities tab: fetches the protection, what managers may grant, the budget and this manager's own-work counts. */
export function AbilitiesPanel({ manager, workers }: { manager: Pick<ManagerRecord, "id" | "model">; workers: AbilitySource["workers"] }) {
  const policy = useApi<PolicyResponse>("/api/policy");
  const authority = useApi<AuthorityResponse>(AUTHORITY_PATH);
  const budget = useBudget();
  const work = useSelfWork([manager.id])[manager.id];
  const t = SAY();
  const failed = ([[t.protection, policy.error], [t.mayGrant, authority.error], [t.budget, budget.error]] as const).filter(([, e]) => e);
  return (
    <AbilitiesView
      manager={manager} workers={workers} policy={policy.data} authority={authority.data} budget={budget.view} work={work}
      errors={failed.map(([what, e]) => t.failed(what, e!.message))}
    />
  );
}
