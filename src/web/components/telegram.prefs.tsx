import { useId, useState, type ReactNode } from "react";
import { TG_KINDS, type TelegramSettings, type TgKind } from "../../telegram/telegram.types.ts";
import type { TelegramStatus } from "../../telegram/telegram.verbs.types.ts";
import { SELECT } from "@/components/budget.panel.tsx";
import { ConfirmDialog } from "@/components/confirm.dialog.tsx";
import { NoticeBar } from "@/components/notice.bar.tsx";
import { Button } from "@/components/ui/button.tsx";
import { useApi } from "@/lib/api.client.ts";
import { managerLabel } from "@/lib/needs.group.ts";
import { useDashboardPlace } from "@/lib/remote.only.ts";
import { managerChoices, putTelegramSetting, recoveryText, setAfk, TELEGRAM_HOST_DOWN_TEXT, unpair, who, type ManagersReply } from "@/lib/telegram.client.ts";

// The Telegram channel once it is set up: who gets the owner's messages, which kinds go out, quiet hours, AFK, Unpair and Replace token.

export const KIND_LABELS: Record<TgKind, string> = {
  approvals: "Approvals waiting for you", questions: "Questions from a manager", done: "Work done", failed: "Work failed or stuck",
  connection: "Connection problems", summary: "Progress summaries", other: "Everything else",
};
const DEFAULT_QUIET = ["22:00", "07:00"] as const;

const Row = ({ label, id, children }: { label: string; id?: string; children: ReactNode }) => (
  <div className="flex flex-col gap-2 py-2 sm:flex-row sm:items-center sm:justify-between sm:gap-6">
    {id ? <label htmlFor={id} className="text-sm font-medium text-foreground">{label}</label> : <span className="text-sm font-medium text-foreground">{label}</span>}
    <div className="flex flex-wrap items-center gap-2">{children}</div>
  </div>
);

interface Props { status: TelegramStatus; settings: TelegramSettings; disabled: boolean; onChange: () => void; onReplaceToken: () => void }

/** The everyday settings below the wizard; every change goes to the server at once and the page reloads its state. */
export function TelegramPrefs({ status, settings, disabled, onChange, onReplaceToken }: Props) {
  const [error, setError] = useState<string | null>(null);
  const [confirmUnpair, setConfirmUnpair] = useState(false);
  const [quiet, setQuiet] = useState<readonly string[]>(settings.quietHours?.split("-") ?? DEFAULT_QUIET);
  const ids = { target: useId(), from: useId(), to: useId(), afk: useId(), apps: useId() };
  const { local } = useDashboardPlace();
  const choices = managerChoices(useApi<ManagersReply>("/api/managers").data);
  const managers = choices === "host-down" ? [] : choices;
  const save = (fn: () => Promise<unknown>) => fn().then(onChange, (err: unknown) => setError(recoveryText(err)));
  const toggleKind = (k: TgKind, on: boolean) => save(() => putTelegramSetting("kinds", on ? [...settings.kinds, k] : settings.kinds.filter((x) => x !== k)));
  return (
    <div className="flex flex-col divide-y">
      {error && <div className="pb-2"><NoticeBar tone="danger" onClose={() => setError(null)}>{error}</NoticeBar></div>}
      <Row label="Messages go to" id={ids.target}>
        <select id={ids.target} className={SELECT} disabled={disabled} value={settings.managerId ?? ""}
          onChange={(e) => save(() => putTelegramSetting("managerId", e.target.value || null))}>
          <option value="">The most recently active manager{status.target.resolved && !settings.managerId ? ` (now ${managerLabel(status.target.resolved)})` : ""}</option>
          {managers.map((m) => <option key={m.id} value={m.id}>{m.name ?? managerLabel(m.id, m.cwd)}</option>)}
        </select>
      </Row>
      {choices === "host-down" && <p role="status" className="pb-2 text-xs text-muted-foreground">{TELEGRAM_HOST_DOWN_TEXT}</p>}
      <fieldset className="flex flex-col gap-1.5 py-2">
        <legend className="pb-1 text-sm font-medium text-foreground">What to send</legend>
        {TG_KINDS.map((k) => (
          <label key={k} className="flex min-h-11 items-center gap-2 text-sm sm:min-h-0">
            <input type="checkbox" className="size-4 accent-primary" disabled={disabled} checked={settings.kinds.includes(k)} onChange={(e) => toggleKind(k, e.target.checked)} />
            {KIND_LABELS[k]}
          </label>
        ))}
        <label className="flex min-h-11 items-center gap-2 text-sm sm:min-h-0">
          <input type="checkbox" className="size-4 accent-primary" disabled={disabled} checked={settings.reminders} onChange={(e) => save(() => putTelegramSetting("reminders", e.target.checked))} />
          Reminders when they come due
        </label>
        <label className="flex min-h-11 items-center gap-2 text-sm sm:min-h-0">
          <input type="checkbox" className="size-4 accent-primary" disabled={disabled} checked={settings.morning} onChange={(e) => save(() => putTelegramSetting("morning", e.target.checked))} />
          Morning summary, on days with something to say
        </label>
      </fieldset>
      <Row label="Quiet hours">
        <label htmlFor={ids.from} className="sr-only">Quiet from</label>
        <input id={ids.from} type="time" className={SELECT} disabled={disabled} value={quiet[0]} onChange={(e) => setQuiet([e.target.value, quiet[1]!])} />
        <span aria-hidden className="text-sm text-muted-foreground">to</span>
        <label htmlFor={ids.to} className="sr-only">Quiet until</label>
        <input id={ids.to} type="time" className={SELECT} disabled={disabled} value={quiet[1]} onChange={(e) => setQuiet([quiet[0]!, e.target.value])} />
        <Button type="button" size="sm" variant="outline" disabled={disabled || !quiet[0] || !quiet[1]} onClick={() => save(() => putTelegramSetting("quietHours", `${quiet[0]}-${quiet[1]}`))}>Save</Button>
        {settings.quietHours && <Button type="button" size="sm" variant="ghost" disabled={disabled} onClick={() => save(() => putTelegramSetting("quietHours", null))}>Turn off</Button>}
      </Row>
      <p className="pb-2 text-xs text-muted-foreground">{settings.quietHours ? `Quiet ${settings.quietHours}: only urgent messages, without a sound.` : "No quiet hours: messages arrive any time."}</p>
      <Row label="I'm away (AFK)" id={ids.afk}>
        <input id={ids.afk} type="checkbox" role="switch" className="size-5 accent-primary" disabled={disabled} checked={status.afk}
          aria-describedby={`${ids.afk}-help`} onChange={(e) => save(() => setAfk(e.target.checked))} />
      </Row>
      <p id={`${ids.afk}-help`} className="pb-2 text-xs text-muted-foreground">While away, every kind you picked goes to Telegram even with the dashboard open.</p>
      <Row label="Close idle apps from Telegram" id={ids.apps}>
        <input id={ids.apps} type="checkbox" role="switch" className="size-5 accent-primary" disabled={disabled || local !== true} checked={settings.closeApps}
          aria-describedby={`${ids.apps}-help`} onChange={(e) => save(() => putTelegramSetting("closeApps", e.target.checked))} />
      </Row>
      <p id={`${ids.apps}-help`} className="pb-2 text-xs text-muted-foreground">
        Two taps in your private chat close an idle app on this computer; never forced, unsaved work may be lost.
        {local === false && " You can change this only on the computer that runs claude-manager."}
      </p>
      <div className="flex flex-wrap gap-2 pt-3">
        <Button type="button" variant="outline" disabled={disabled} onClick={onReplaceToken}>Replace token</Button>
        {status.owner && <Button type="button" variant="outline" disabled={disabled} onClick={() => setConfirmUnpair(true)}>Unpair</Button>}
      </div>
      <ConfirmDialog open={confirmUnpair} destructive title="Disconnect your Telegram account?" confirmLabel="Unpair"
        body={`${status.owner ? who(status.owner) : "The account"} stops getting notifications and can no longer reach your manager. You can connect again later.${status.remoteLinks.length ? ` The linked remotes (${status.remoteLinks.map((l) => l.node).join(", ")}) are unlinked too.` : ""}`}
        onCancel={() => setConfirmUnpair(false)} onConfirm={() => { setConfirmUnpair(false); void save(unpair); }} />
    </div>
  );
}
