import { useState, type ReactNode } from "react";
import type { AgentsResponse } from "../../server/agents.types.ts";
import type { MarketsResponse } from "../../server/market.types.ts";
import type { TiersResponse } from "../../server/tiers.types.ts";
import { AgentNotice } from "@/components/agent.notice.tsx";
import { DevicesBody } from "@/components/devices.dialog.tsx";
import { isLoopbackHost } from "@/components/devices.pair.tsx";
import { AutopilotSetting } from "@/components/managers.autopilot.tsx";
import { Err } from "@/components/market.browse.tsx";
import { MarketsTab } from "@/components/market.markets.tab.tsx";
import { NoticeBar } from "@/components/notice.bar.tsx";
import { PageHeader } from "@/components/page.header.tsx";
import { PrivacyToggle } from "@/components/privacy.control.tsx";
import { ServiceCard } from "@/components/service.card.tsx";
import { AboutBlock } from "@/components/settings.about.tsx";
import { FeedbackSettings } from "@/components/settings.feedback.tsx";
import { FeedbackServer } from "@/components/settings.feedback.server.tsx";
import { AdvancedFold, GenericSettingRow, READ_ONLY_NOTE, SettingBlock, SettingGroup } from "@/components/settings.generic.tsx";
import { CopyOnSelectSetting } from "@/components/settings.copy.select.tsx";
import { SoundsSettings } from "@/components/settings.sounds.tsx";
import { TelegramWizard } from "@/components/telegram.wizard.tsx";
import { SpeechProviders } from "@/components/speech.providers.tsx";
import { VoiceSettings } from "@/components/voice.settings.tsx";
import { ThemeToggle } from "@/components/theme.toggle.tsx";
import { TierEditorHost } from "@/components/tier.editor.host.tsx";
import { Button } from "@/components/ui/button.tsx";
import type { Notice } from "@/lib/agent.write.ts";
import { useApi } from "@/lib/api.client.ts";
import { MARKET_API } from "@/lib/market.view.ts";
import type { Tier } from "@/lib/model.tier.ts";
import type { PageProps } from "@/lib/page.props.ts";
import { usePrivacy } from "@/lib/privacy.ts";
import type { ConfigView } from "@/lib/settings.client.ts";
import { useNavPresenceValue } from "@/lib/use.nav.presence.ts";
import { ENTRIES, entryShown, PHONE_UI_ENABLED, sectionOf, type SectionId, type SettingEntry } from "@/lib/settings.registry.ts";
import { TIER_LIVE_NOTE, tierSavedText } from "@/lib/tier.write.ts";
import { BudgetPage } from "@/pages/budget.page.tsx";
import { StatusLineCard } from "@/components/claude.statusline.tsx";
import { parseProject } from "@/lib/claude.params.ts";
import { ClaudePage } from "@/pages/claude.page.tsx";
import { PolicyPage } from "@/pages/policy.page.tsx";

/** What every section gets from the page: the shell's props, the loaded config and who may change it. */
export interface SectionProps {
  ctx: PageProps;
  config: { view: ConfigView | undefined; error: Error | undefined; reload: () => void };
  /** A writable dashboard (not started with --read-only). */
  write: boolean;
}

const entry = (id: string): SettingEntry => ENTRIES.find((e) => e.id === id)!;
/** Plain config rows of a section's group (none = ungrouped); `advanced` picks the ones for the collapsed fold. */
const entriesOf = (section: SectionId, group?: string, advanced = false) =>
  ENTRIES.filter((e) => e.section === section && e.configKey && e.group === group && !!e.advanced === advanced);

function Header({ id }: { id: SectionId }) {
  const s = sectionOf(id);
  return <PageHeader title={s.label} description={s.description} />;
}

/** A whole existing page as one entry: the anchor `?focus=` scrolls to. */
const Whole = ({ id, children }: { id: string; children: ReactNode }) => (
  <div id={`setting-${id}`} className="scroll-mt-20 rounded-lg transition-colors duration-700 data-[flash]:bg-tone-info-bg">{children}</div>
);

/** Generic rows for plain config.json keys; disabled with a note on a read-only or remote dashboard. */
function ConfigRows({ entries, config, write }: { entries: SettingEntry[] } & Pick<SectionProps, "config" | "write">) {
  const { view, error, reload } = config;
  const shown = useShown(entries, view);
  if (!view) {
    return error
      ? <p role="alert" className="flex flex-wrap items-center gap-2 px-4 py-3 text-sm text-tone-danger-fg">Couldn't load settings. {error.message}<Button size="xs" variant="outline" onClick={reload}>Retry</Button></p>
      : <p role="status" className="px-4 py-3 text-sm text-muted-foreground">Loading…</p>;
  }
  return shown.map((e) => {
    const row = view.settings.find((r) => r.key === e.configKey);
    return row && <GenericSettingRow key={`${row.key}:${JSON.stringify(row.value)}`} entry={e} row={row} etag={view.etag} write={write} onSaved={reload} />;
  });
}

/** The entries that apply right now: node escalation needs a remote, Terminal input needs phone pairing. */
function useShown(entries: SettingEntry[], view: ConfigView | undefined): SettingEntry[] {
  const { remotes } = useNavPresenceValue();
  return entries.filter((e) => entryShown(e, remotes, view?.settings.find((r) => r.key === e.configKey)?.value));
}

/** A section's collapsed Advanced fold: its rare config rows, plus `extra` rows; nothing when none apply. */
function ConfigFold({ section, config, write, extra }: { section: SectionId; extra?: ReactNode } & Pick<SectionProps, "config" | "write">) {
  const entries = entriesOf(section, undefined, true);
  const shown = useShown(entries, config.view);
  if (!config.view || (!shown.length && !extra)) return null;
  return <AdvancedFold><ConfigRows entries={entries} config={config} write={write} />{extra}</AdvancedFold>;
}

function General({ config, write }: SectionProps) {
  const privacy = usePrivacy();
  return (
    <>
      <Header id="general" />
      <SettingGroup title="Appearance">
        <SettingBlock entry={entry("theme")}><ThemeToggle /></SettingBlock>
        <CopyOnSelectSetting />
      </SettingGroup>
      <SettingGroup title="Language">
        <ConfigRows entries={entriesOf("general", "Language")} config={config} write={write} />
      </SettingGroup>
      <SettingGroup title="Privacy & data">
        <SettingBlock entry={entry("privacy")} note={!write && <span className="text-xs text-fg-subtle">{READ_ONLY_NOTE}</span>}>
          <span className="flex items-center gap-2 text-sm text-muted-foreground">{privacy ? "On" : "Off"}<PrivacyToggle on={privacy === true} /></span>
        </SettingBlock>
        <ConfigRows entries={entriesOf("general")} config={config} write={write} />
      </SettingGroup>
      <ConfigFold section="general" config={config} write={write} />
      <SettingGroup title="About">
        <AboutBlock entry={entry("about")} />
      </SettingGroup>
    </>
  );
}

/** Settings › Budget › Models: the model behind each tier; Edit opens the tier editor. */
function ModelsPanel({ write }: { write: boolean }) {
  const [tick, setTick] = useState(0);
  const [editing, setEditing] = useState<Tier | null>(null);
  const [saved, setSaved] = useState<string | null>(null);
  const tiers = useApi<TiersResponse>("/api/tiers", {}, tick);
  const agents = useApi<AgentsResponse>(editing ? "/api/agents" : null, {}, tick);
  const reload = () => setTick((t) => t + 1);
  return (
    <AdvancedFold>
      <div id="setting-models" className="flex scroll-mt-20 flex-col divide-y transition-colors duration-700 data-[flash]:bg-tone-info-bg">
        {saved && <div className="p-3"><NoticeBar tone="success" onClose={() => setSaved(null)}>{saved}<span className="mt-0.5 block text-xs opacity-80">{TIER_LIVE_NOTE}</span></NoticeBar></div>}
        {tiers.error && !tiers.data && <p role="alert" className="px-4 py-3 text-sm text-tone-danger-fg">Couldn't load the models. {tiers.error.message}</p>}
        {!tiers.data && !tiers.error && <p role="status" className="px-4 py-3 text-sm text-muted-foreground">Loading…</p>}
        {tiers.data?.tiers.map((t) => (
          <div key={t.tier} className="flex min-h-11 items-center justify-between gap-3 px-4 py-2">
            <span className="flex min-w-0 flex-col">
              <span className="text-sm font-medium capitalize">{t.tier}</span>
              <span className="truncate font-mono text-xs text-muted-foreground">{t.model}</span>
            </span>
            {write && <Button type="button" size="sm" variant="outline" onClick={() => setEditing(t.tier)} aria-label={`Edit the ${t.tier} model`}>Edit</Button>}
          </div>
        ))}
      </div>
      {editing && tiers.data && agents.data && (
        <TierEditorHost tier={editing} data={tiers.data} items={agents.data.items} onClose={() => setEditing(null)} onReload={reload}
          onSaved={(r) => { setEditing(null); setSaved(tierSavedText(r)); reload(); }} />
      )}
    </AdvancedFold>
  );
}

function Notifications({ config, write }: SectionProps) {
  return (
    <>
      <Header id="notifications" />
      <SettingGroup title="Telegram">
        <SettingBlock entry={entry("telegram")} stack><TelegramWizard write={write} /></SettingBlock>
      </SettingGroup>
      <Whole id="sounds"><SoundsSettings write={write} /></Whole>
      <ConfigFold section="notifications" config={config} write={write} />
    </>
  );
}

function Managers({ config, write }: SectionProps) {
  const [autopilot, setAutopilot] = useState<boolean>();
  return (
    <>
      <Header id="managers" />
      <SettingGroup>
        <SettingBlock entry={entry("autopilot")}><AutopilotSetting readOnly={!write} onChange={setAutopilot} /></SettingBlock>
        {autopilot !== false && <ConfigRows entries={entriesOf("managers")} config={config} write={write} />}
      </SettingGroup>
      <ConfigFold section="managers" config={config} write={write} />
    </>
  );
}

function Market({ config, write }: SectionProps) {
  const [tick, setTick] = useState(0);
  const [notice, setNotice] = useState<Notice | null>(null);
  const markets = useApi<MarketsResponse>(`${MARKET_API}/markets`, {}, tick);
  const reload = () => setTick((t) => t + 1);
  return (
    <>
      <Header id="market" />
      <AgentNotice notice={notice} onClose={() => setNotice(null)} />
      <SettingGroup>
        <SettingBlock entry={entry("markets")} stack>
          {markets.data
            ? <MarketsTab markets={markets.data.markets} etag={markets.data.etag} write={write} onNotice={setNotice} onReload={reload} />
            : markets.error ? <Err what="markets" error={markets.error} /> : <p role="status" className="text-sm text-muted-foreground">Loading…</p>}
        </SettingBlock>
        <ConfigRows entries={entriesOf("market")} config={config} write={write} />
      </SettingGroup>
    </>
  );
}

function System({ config, write }: SectionProps) {
  const loopback = typeof location !== "undefined" && isLoopbackHost(location.hostname);
  const devices = PHONE_UI_ENABLED && <SettingBlock entry={entry("devices")} stack><div className="flex flex-col gap-3"><DevicesBody canWrite={write} loopback={loopback} /></div></SettingBlock>;
  return (
    <>
      <Header id="system" />
      <SettingGroup><ConfigRows entries={entriesOf("system")} config={config} write={write} /></SettingGroup>
      <Whole id="service"><ServiceCard readOnly={!write} /></Whole>
      <ConfigFold section="system" config={config} write={write} extra={devices || undefined} />
    </>
  );
}

/** The body of one Settings section. Existing pages and components are mounted unchanged. */
export function SettingsSection({ id, ...p }: SectionProps & { id: SectionId }) {
  switch (id) {
    case "general": return <General {...p} />;
    case "claude-code": return <Whole id="claude"><ClaudePage params={p.ctx.params} statusLine={<Whole id="statusline"><StatusLineCard project={parseProject(p.ctx.params.get("project"))} readOnly={!p.write} /></Whole>} /></Whole>;
    case "protection": return <><Whole id="protection"><PolicyPage {...p.ctx} advancedExtra={<div className="flex flex-col divide-y overflow-hidden rounded-lg border"><ConfigRows entries={entriesOf("protection", undefined, true)} config={p.config} write={p.write} /></div>} /></Whole><SettingGroup><ConfigRows entries={entriesOf("protection")} config={p.config} write={p.write} /></SettingGroup></>;
    case "budget": return <><Whole id="budget"><BudgetPage /></Whole><ModelsPanel write={p.write} /></>;
    case "managers": return <Managers {...p} />;
    case "notifications": return <Notifications {...p} />;
    case "voice": return <><Header id="voice" /><Whole id="speech-providers"><SpeechProviders write={p.write} /></Whole><Whole id="voice"><VoiceSettings write={p.write} /></Whole></>;
    case "feedback": return <><Header id="feedback" /><FeedbackSettings write={p.write} urlRow={<FeedbackServer config={p.config} write={p.write} />} /></>;
    case "market": return <Market {...p} />;
    case "system": return <System {...p} />;
  }
}
