import { useId, useState, type ReactNode } from "react";
import { WifiOff } from "lucide-react";
import { LineMark } from "@/components/settings.mark.tsx";
import { TG_KINDS, type TelegramSettings, type TgKind } from "../../telegram/telegram.types.ts";
import type { TelegramStatus } from "../../telegram/telegram.verbs.types.ts";
import { SELECT } from "@/components/budget.panel.tsx";
import { ConfirmDialog } from "@/components/confirm.dialog.tsx";
import { NoticeBar } from "@/components/notice.bar.tsx";
import { Button } from "@/components/ui/button.tsx";
import { Select } from "@/components/ui/select.tsx";
import { Switch } from "@/components/ui/switch.tsx";
import { useApi } from "@/lib/api.client.ts";
import { originOf } from "@/lib/need.origin.ts";
import { useDashboardPlace } from "@/lib/remote.only.ts";
import { managerChoices, putTelegramSetting, recoveryText, setAfk, setCloseApps, targetName, telegramHostDownText, unpair, who, type ManagersReply } from "@/lib/telegram.client.ts";
import { words } from "../../lang/lang.ts";

// The Telegram channel once it is set up: who gets the owner's messages, which kinds go out, quiet hours, AFK, Unpair and Replace token.

export const KIND_LABELS = words<Record<TgKind, string>>(
  {
    approvals: "Approvals waiting for you", questions: "Questions from a manager", done: "Work done", failed: "Work failed or stuck",
    connection: "Connection problems", summary: "Progress summaries", other: "Everything else",
  },
  {
    approvals: "Persetujuan yang menunggu Anda", questions: "Pertanyaan dari manager", done: "Pekerjaan selesai", failed: "Pekerjaan gagal atau macet",
    connection: "Masalah koneksi", summary: "Ringkasan kemajuan", other: "Lainnya",
  },
);

const SAY = words(
  {
    target: "Messages go to", recent: "The most recently active manager", now: (who: string) => ` (now ${who})`, what: "What to send",
    reminders: "Reminders when they come due", morning: "Morning summary, on days with something to say", quiet: "Quiet hours", from: "Quiet from", to: "to", until: "Quiet until",
    save: "Save", off: "Turn off", quietOn: (hours: string) => `Quiet ${hours}: only urgent messages, without a sound.`, quietOff: "No quiet hours: messages arrive any time.",
    afk: "I'm away (AFK)", afkHelp: "While away, every kind you picked goes to Telegram even with the dashboard open.", apps: "Close idle apps from Telegram",
    appsHelp: "Two taps in your private chat close an idle app on this computer; never forced, unsaved work may be lost.",
    appsLocal: " You can change this only on the computer that runs claude-manager.", replace: "Replace token", unpair: "Unpair",
    disconnect: "Disconnect your Telegram account?", account: "The account",
    stops: (who: string) => `${who} stops getting notifications and can no longer reach your manager. You can connect again later.`,
    unlinked: (nodes: string) => ` The linked remotes (${nodes}) are unlinked too.`,
  },
  {
    target: "Pesan dikirim ke", recent: "Manager yang paling baru aktif", now: (who: string) => ` (sekarang ${who})`, what: "Yang dikirim",
    reminders: "Pengingat saat jatuh tempo", morning: "Ringkasan pagi, di hari yang ada kabarnya", quiet: "Jam tenang", from: "Tenang dari", to: "sampai", until: "Tenang sampai",
    save: "Simpan", off: "Matikan", quietOn: (hours: string) => `Tenang ${hours}: hanya pesan mendesak, tanpa suara.`, quietOff: "Tanpa jam tenang: pesan datang kapan saja.",
    afk: "Saya sedang pergi (AFK)", afkHelp: "Saat Anda pergi, semua jenis yang Anda pilih dikirim ke Telegram walaupun dashboard terbuka.", apps: "Tutup app yang menganggur dari Telegram",
    appsHelp: "Dua ketukan di chat pribadi Anda menutup app yang menganggur di komputer ini; tidak pernah dipaksa, pekerjaan yang belum disimpan bisa hilang.",
    appsLocal: " Ini hanya bisa diubah di komputer yang menjalankan claude-manager.", replace: "Ganti token", unpair: "Lepas pasangan",
    disconnect: "Putuskan akun Telegram Anda?", account: "Akun ini",
    stops: (who: string) => `${who} berhenti menerima notifikasi dan tidak bisa lagi menghubungi manager Anda. Anda bisa menghubungkan lagi nanti.`,
    unlinked: (nodes: string) => ` Remote yang tertaut (${nodes}) juga dilepas.`,
  },
);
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
  const reply = useApi<ManagersReply>("/api/managers").data;
  const choices = managerChoices(reply);
  const current = status.target.resolved && !settings.managerId ? targetName(reply, status.target.resolved) : null;
  const managers = choices === "host-down" ? [] : choices;
  const save = (fn: () => Promise<unknown>) => fn().then(onChange, (err: unknown) => setError(recoveryText(err)));
  const toggleKind = (k: TgKind, on: boolean) => save(() => putTelegramSetting("kinds", on ? [...settings.kinds, k] : settings.kinds.filter((x) => x !== k)));
  const t = SAY();
  const kinds = KIND_LABELS();
  return (
    <div className="flex flex-col gap-1">
      {error && <div className="pb-2"><NoticeBar tone="danger" onClose={() => setError(null)}>{error}</NoticeBar></div>}
      <Row label={t.target} id={ids.target}>
        <Select id={ids.target} label={t.target} className="max-w-full" disabled={disabled} value={settings.managerId ?? ""}
          onChange={(e) => save(() => putTelegramSetting("managerId", e.target.value || null))}>
          <option value="">{t.recent}{current ? t.now(current) : ""}</option>
          {managers.map((m) => <option key={m.id} value={m.id}>{m.name ?? originOf(m)}</option>)}
        </Select>
      </Row>
      {choices === "host-down" && <p role="status" className="pb-2 text-xs text-muted-foreground"><LineMark icon={WifiOff} small />{telegramHostDownText()}</p>}
      <fieldset className="flex flex-col gap-1.5 py-2">
        <legend className="pb-1 text-sm font-medium text-foreground">{t.what}</legend>
        {TG_KINDS.map((k) => (
          <label key={k} className="flex min-h-11 items-center gap-2 text-sm sm:min-h-0">
            <input type="checkbox" className="size-4 accent-primary" disabled={disabled} checked={settings.kinds.includes(k)} onChange={(e) => toggleKind(k, e.target.checked)} />
            {kinds[k]}
          </label>
        ))}
        <label className="flex min-h-11 items-center gap-2 text-sm sm:min-h-0">
          <input type="checkbox" className="size-4 accent-primary" disabled={disabled} checked={settings.reminders} onChange={(e) => save(() => putTelegramSetting("reminders", e.target.checked))} />
          {t.reminders}
        </label>
        <label className="flex min-h-11 items-center gap-2 text-sm sm:min-h-0">
          <input type="checkbox" className="size-4 accent-primary" disabled={disabled} checked={settings.morning} onChange={(e) => save(() => putTelegramSetting("morning", e.target.checked))} />
          {t.morning}
        </label>
      </fieldset>
      <Row label={t.quiet}>
        <label htmlFor={ids.from} className="sr-only">{t.from}</label>
        <input id={ids.from} type="time" className={SELECT} disabled={disabled} value={quiet[0]} onChange={(e) => setQuiet([e.target.value, quiet[1]!])} />
        <span aria-hidden className="text-sm text-muted-foreground">{t.to}</span>
        <label htmlFor={ids.to} className="sr-only">{t.until}</label>
        <input id={ids.to} type="time" className={SELECT} disabled={disabled} value={quiet[1]} onChange={(e) => setQuiet([quiet[0]!, e.target.value])} />
        <Button type="button" size="sm" variant="outline" disabled={disabled || !quiet[0] || !quiet[1]} onClick={() => save(() => putTelegramSetting("quietHours", `${quiet[0]}-${quiet[1]}`))}>{t.save}</Button>
        {settings.quietHours && <Button type="button" size="sm" variant="ghost" disabled={disabled} onClick={() => save(() => putTelegramSetting("quietHours", null))}>{t.off}</Button>}
      </Row>
      <p className="pb-2 text-xs text-muted-foreground">{settings.quietHours ? t.quietOn(settings.quietHours) : t.quietOff}</p>
      <Row label={t.afk} id={ids.afk}>
        <Switch id={ids.afk} label={t.afk} checked={status.afk} disabled={disabled} onCheckedChange={(on) => void save(() => setAfk(on))} />
      </Row>
      <p className="pb-2 text-xs text-muted-foreground">{t.afkHelp}</p>
      <Row label={t.apps} id={ids.apps}>
        <Switch id={ids.apps} label={t.apps} checked={status.closeApps} disabled={disabled || local !== true} onCheckedChange={(on) => void save(() => setCloseApps(on))} />
      </Row>
      <p className="pb-2 text-xs text-muted-foreground">
        {t.appsHelp}
        {local === false && t.appsLocal}
      </p>
      <div className="flex flex-wrap gap-2 pt-3">
        <Button type="button" variant="outline" disabled={disabled} onClick={onReplaceToken}>{t.replace}</Button>
        {status.owner && <Button type="button" variant="outline" disabled={disabled} onClick={() => setConfirmUnpair(true)}>{t.unpair}</Button>}
      </div>
      <ConfirmDialog open={confirmUnpair} destructive title={t.disconnect} confirmLabel={t.unpair}
        body={`${t.stops(status.owner ? who(status.owner) : t.account)}${status.remoteLinks.length ? t.unlinked(status.remoteLinks.map((l) => l.node).join(", ")) : ""}`}
        onCancel={() => setConfirmUnpair(false)} onConfirm={() => { setConfirmUnpair(false); void save(unpair); }} />
    </div>
  );
}
