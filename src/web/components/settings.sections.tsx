import { useState, type ReactNode } from "react";
import { EyeOff, Info, Languages, Palette, Send, TriangleAlert } from "lucide-react";
import type { MarketsResponse } from "../../server/market.types.ts";
import { AgentNotice } from "@/components/agent.notice.tsx";
import { DevicesBody } from "@/components/devices.dialog.tsx";
import { InstallSetting } from "@/components/install.setting.tsx";
import { AutopilotSetting } from "@/components/managers.autopilot.tsx";
import { Err } from "@/components/market.browse.tsx";
import { MarketsTab } from "@/components/market.markets.tab.tsx";
import { PageHeader } from "@/components/page.header.tsx";
import { PrivacySwitch } from "@/components/privacy.control.tsx";
import { ServiceCard } from "@/components/service.card.tsx";
import { AboutBlock } from "@/components/settings.about.tsx";
import { FeedbackSettings } from "@/components/settings.feedback.tsx";
import { FeedbackServer } from "@/components/settings.feedback.server.tsx";
import { AdvancedFold, GenericSettingRow, ON_COMPUTER, OnComputerNote, readOnlyNote, SettingBlock, SettingGroup } from "@/components/settings.generic.tsx";
import { CopyOnSelectSetting } from "@/components/settings.copy.select.tsx";
import { ManagerDriveSetting } from "@/components/settings.manager.drive.tsx";
import { MessagesSettings } from "@/components/settings.messages.tsx";
import { ModelsSection } from "@/components/settings.models.tsx";
import { MessageNotifySettings } from "@/components/settings.notify.messages.tsx";
import { ShortcutsSettings } from "@/components/shortcuts.settings.tsx";
import { SoundsSettings } from "@/components/settings.sounds.tsx";
import { TelegramWizard } from "@/components/telegram.wizard.tsx";
import { VoicePage } from "@/components/voice.page.tsx";
import { ThemeToggle } from "@/components/theme.toggle.tsx";
import { Button } from "@/components/ui/button.tsx";
import type { Notice } from "@/lib/agent.write.ts";
import { useApi } from "@/lib/api.client.ts";
import { MARKET_API } from "@/lib/market.view.ts";
import type { PageProps } from "@/lib/page.props.ts";
import { usePrivacy } from "@/lib/privacy.ts";
import type { ConfigView } from "@/lib/settings.client.ts";
import { useNavPresenceValue } from "@/lib/use.nav.presence.ts";
import { ENTRIES, entryShown, sectionOf, type SectionId, type SettingEntry } from "@/lib/settings.registry.ts";
import { BudgetPage } from "@/pages/budget.page.tsx";
import { StatusLineCard } from "@/components/claude.statusline.tsx";
import { parseProject } from "@/lib/claude.params.ts";
import { ClaudePage } from "@/pages/claude.page.tsx";
import { PolicyPage } from "@/pages/policy.page.tsx";
import { words } from "../../lang/lang.ts";

const SAY = words(
  { failed: "Couldn't load settings. ", retry: "Retry", loading: "Loading…", appearance: "Appearance", language: "Language", privacy: "Privacy & data", about: "About" },
  { failed: "Pengaturan gagal dimuat. ", retry: "Coba lagi", loading: "Memuat…", appearance: "Tampilan", language: "Bahasa", privacy: "Privasi & data", about: "Tentang" },
);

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
      ? <p role="alert" className="flex flex-wrap items-center gap-2 px-4 py-3 text-sm text-tone-danger-fg"><TriangleAlert aria-hidden className="size-3.5 shrink-0" />{SAY().failed}{error.message}<Button size="xs" variant="outline" onClick={reload}>{SAY().retry}</Button></p>
      : <p role="status" className="px-4 py-3 text-sm text-muted-foreground">{SAY().loading}</p>;
  }
  const rows = shown.flatMap((e) => { const row = view.settings.find((r) => r.key === e.configKey); return row ? [{ e, row }] : []; });
  const locked = rows.filter(({ row }) => row.lock === ON_COMPUTER);
  const lockNoted = locked.length > 1;
  return (
    <>
      {lockNoted && <OnComputerNote labels={locked.map(({ e }) => e.label)} all={locked.length === rows.length} />}
      {rows.map(({ e, row }) => <GenericSettingRow key={`${row.key}:${JSON.stringify(row.value)}`} entry={e} row={row} etag={view.etag} write={write} onSaved={reload} lockNoted={lockNoted} />)}
    </>
  );
}

/** The entries that apply right now: node escalation needs a remote, Terminal input needs phone pairing. */
function useShown(entries: SettingEntry[], view: ConfigView | undefined): SettingEntry[] {
  const { remotes } = useNavPresenceValue();
  return entries.filter((e) => entryShown(e, remotes, view?.settings.find((r) => r.key === e.configKey)?.value));
}

/** A section's collapsed Advanced fold: its rare config rows; nothing when none apply. */
function ConfigFold({ section, config, write }: { section: SectionId } & Pick<SectionProps, "config" | "write">) {
  const entries = entriesOf(section, undefined, true);
  const shown = useShown(entries, config.view);
  if (!config.view || !shown.length) return null;
  return <AdvancedFold><ConfigRows entries={entries} config={config} write={write} /></AdvancedFold>;
}

function General({ config, write }: SectionProps) {
  const privacy = usePrivacy();
  return (
    <>
      <Header id="general" />
      <InstallSetting />
      <SettingGroup title={SAY().appearance} icon={Palette}>
        <SettingBlock entry={entry("theme")}><ThemeToggle /></SettingBlock>
        <CopyOnSelectSetting />
        <ManagerDriveSetting />
      </SettingGroup>
      <SettingGroup title={SAY().language} icon={Languages}>
        <ConfigRows entries={entriesOf("general", "Language")} config={config} write={write} />
      </SettingGroup>
      <SettingGroup title={SAY().privacy} icon={EyeOff}>
        <SettingBlock entry={entry("privacy")} note={!write && <span className="text-xs text-fg-subtle">{readOnlyNote()}</span>}>
          <PrivacySwitch on={privacy} />
        </SettingBlock>
        <ConfigRows entries={entriesOf("general")} config={config} write={write} />
      </SettingGroup>
      <ConfigFold section="general" config={config} write={write} />
      <SettingGroup title={SAY().about} icon={Info}>
        <AboutBlock entry={entry("about")} />
      </SettingGroup>
    </>
  );
}

function Notifications({ config, write }: SectionProps) {
  return (
    <>
      <Header id="notifications" />
      <SettingGroup title="Telegram" icon={Send}>
        <SettingBlock entry={entry("telegram")} stack><TelegramWizard write={write} /></SettingBlock>
      </SettingGroup>
      <Whole id="sounds"><SoundsSettings write={write} /></Whole>
      <MessageNotifySettings />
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
            : markets.error ? <Err what="markets" error={markets.error} /> : <p role="status" className="text-sm text-muted-foreground">{SAY().loading}</p>}
        </SettingBlock>
        <ConfigRows entries={entriesOf("market")} config={config} write={write} />
      </SettingGroup>
    </>
  );
}

function System({ config, write }: SectionProps) {
  return (
    <>
      <Header id="system" />
      <SettingGroup><ConfigRows entries={entriesOf("system")} config={config} write={write} /></SettingGroup>
      <Whole id="service"><ServiceCard readOnly={!write} /></Whole>
      <SettingGroup><SettingBlock entry={entry("devices")} stack><div className="flex flex-col gap-3"><DevicesBody canWrite={write} /></div></SettingBlock></SettingGroup>
      <ConfigFold section="system" config={config} write={write} />
    </>
  );
}

/** The body of one Settings section. Existing pages and components are mounted unchanged. */
export function SettingsSection({ id, ...p }: SectionProps & { id: SectionId }) {
  switch (id) {
    case "general": return <General {...p} />;
    case "claude-code": return <Whole id="claude"><ClaudePage params={p.ctx.params} statusLine={<Whole id="statusline"><StatusLineCard project={parseProject(p.ctx.params.get("project"))} readOnly={!p.write} /></Whole>} /></Whole>;
    case "protection": return <><Whole id="protection"><PolicyPage {...p.ctx} advancedExtra={<div className="flex flex-col gap-1 overflow-hidden rounded-lg bg-foreground/[0.04]"><ConfigRows entries={entriesOf("protection", undefined, true)} config={p.config} write={p.write} /></div>} /></Whole><SettingGroup><ConfigRows entries={entriesOf("protection")} config={p.config} write={p.write} /></SettingGroup></>;
    case "budget": return <Whole id="budget"><BudgetPage /></Whole>;
    case "models": return <ModelsSection write={p.write} />;
    case "managers": return <Managers {...p} />;
    case "messages": return <MessagesSettings write={p.write} dataVersion={p.ctx.dataVersion} />;
    case "notifications": return <Notifications {...p} />;
    case "voice": return <><Header id="voice" /><VoicePage write={p.write} config={p.config} Anchor={Whole} /></>;
    case "shortcuts": return <Whole id="shortcuts"><ShortcutsSettings write={p.write} config={p.config} /></Whole>;
    case "feedback": return <><Header id="feedback" /><FeedbackSettings write={p.write} urlRow={<FeedbackServer config={p.config} write={p.write} />} /></>;
    case "market": return <Market {...p} />;
    case "system": return <System {...p} />;
  }
}
