import { useId, useState } from "react";
import { Image, Inbox } from "lucide-react";
import { LineMark } from "@/components/settings.mark.tsx";
import { SCREENSHOT_MODES, type ScreenshotMode, type TelegramSettings } from "../../telegram/telegram.types.ts";
import { SELECT } from "@/components/budget.panel.tsx";
import { NoticeBar } from "@/components/notice.bar.tsx";
import { Button } from "@/components/ui/button.tsx";
import { putTelegramSetting, recoveryText } from "@/lib/telegram.client.ts";
import { words } from "../../lang/lang.ts";

// Settings › Telegram › Screenshots: whether a manager may send the owner a screenshot (send at once, the default; ask first; off) and the only
// folders one may come from. The server checks every folder (it must exist, and not be / or home or the app's own folder).

export const MODE_LABELS = words<Record<ScreenshotMode, { label: string; help: string }>>(
  {
    off: { label: "Off", help: "Managers cannot send screenshots." },
    ask: { label: "Ask me first", help: "You get the file name with Send and Discard buttons; nothing is sent until you tap Send." },
    send: { label: "Send", help: "Screenshots arrive as the picture itself, no button to tap. Limits: the folders below, no secret files, 30 an hour, 10 MB (larger goes as a file)." },
  },
  {
    off: { label: "Mati", help: "Manager tidak bisa mengirim screenshot." },
    ask: { label: "Tanya saya dulu", help: "Anda menerima nama file dengan tombol Kirim dan Buang; tidak ada yang dikirim sampai Anda mengetuk Kirim." },
    send: { label: "Kirim", help: "Screenshot datang langsung sebagai gambar, tanpa tombol. Batasnya: folder di bawah, tanpa file rahasia, 30 per jam, 10 MB (yang lebih besar dikirim sebagai file)." },
  },
);

const SAY = words(
  {
    title: "Screenshots", when: "When a manager wants to send you a screenshot",
    defaults: "Allow the usual folders: ~/.claude-manager/screenshots, the browser's shots and your project folders",
    extra: "Extra folders a screenshot may come from", none: "None needed: screenshots work without any extra folder.", list: "Screenshot folders",
    removeOf: (dir: string) => `Remove ${dir}`, remove: "Remove", path: "Absolute folder path", add: "Add folder",
  },
  {
    title: "Screenshots", when: "Saat manager mau kirim screenshot ke Anda",
    defaults: "Izinkan folder yang biasa: ~/.claude-manager/screenshots, hasil foto browser, dan folder proyek Anda",
    extra: "Folder tambahan asal screenshot", none: "Tidak perlu: screenshot berjalan tanpa folder tambahan.", list: "Folder screenshot",
    removeOf: (dir: string) => `Hapus ${dir}`, remove: "Hapus", path: "Path lengkap folder", add: "Tambah folder",
  },
);

interface Props { settings: TelegramSettings; disabled: boolean; onChange: () => void }

/** The screenshot mode and folder list; each change is saved at once. */
export function TelegramScreenshots({ settings, disabled, onChange }: Props) {
  const [error, setError] = useState<string | null>(null);
  const [dir, setDir] = useState("");
  const ids = { mode: useId(), dir: useId() };
  const save = (fn: () => Promise<unknown>) => fn().then(onChange, (err: unknown) => setError(recoveryText(err)));
  const dirs = settings.screenshotDirs;
  const add = () => {
    const d = dir.trim();
    if (!d || dirs.includes(d)) return;
    void save(async () => { await putTelegramSetting("screenshotDirs", [...dirs, d]); setDir(""); });
  };
  const t = SAY();
  const modes = MODE_LABELS();
  return (
    <section aria-label={t.title} className="flex flex-col gap-3 border-t pt-4">
      <h3 className="flex items-center gap-1.5 text-sm font-medium text-foreground"><Image aria-hidden className="size-4 shrink-0 text-muted-foreground" />{t.title}</h3>
      {error && <NoticeBar tone="danger" onClose={() => setError(null)}>{error}</NoticeBar>}
      <fieldset className="flex flex-col gap-1.5" aria-describedby={`${ids.mode}-help`}>
        <legend className="pb-1 text-sm text-foreground">{t.when}</legend>
        {SCREENSHOT_MODES.map((m) => (
          <label key={m} className="flex min-h-11 items-center gap-2 text-sm sm:min-h-0">
            <input type="radio" name={ids.mode} value={m} className="size-4 accent-primary" disabled={disabled} checked={settings.screenshots === m}
              onChange={() => save(() => putTelegramSetting("screenshots", m))} />
            {modes[m].label}
          </label>
        ))}
      </fieldset>
      <p id={`${ids.mode}-help`} className="text-xs text-muted-foreground">{modes[settings.screenshots].help}</p>
      <div className="flex flex-col gap-2">
        <label className="flex min-h-11 items-center gap-2 text-sm sm:min-h-0">
          <input type="checkbox" className="size-4 accent-primary" disabled={disabled} checked={settings.screenshotDefaults}
            onChange={(e) => save(() => putTelegramSetting("screenshotDefaults", e.target.checked))} />
          {t.defaults}
        </label>
        <label htmlFor={ids.dir} className="text-sm text-foreground">{t.extra}</label>
        {dirs.length === 0
          ? <p className="text-xs text-muted-foreground"><LineMark icon={Inbox} small />{t.none}</p>
          : (
            <ul aria-label={t.list} className="flex flex-col gap-1">
              {dirs.map((d) => (
                <li key={d} className="flex min-w-0 items-center justify-between gap-2 text-sm">
                  <code className="min-w-0 truncate text-xs" title={d}>{d}</code>
                  <Button type="button" size="sm" variant="ghost" disabled={disabled} aria-label={t.removeOf(d)}
                    onClick={() => save(() => putTelegramSetting("screenshotDirs", dirs.filter((x) => x !== d)))}>{t.remove}</Button>
                </li>
              ))}
            </ul>
          )}
        <div className="flex flex-wrap items-center gap-2">
          <input id={ids.dir} type="text" className={`${SELECT} min-w-0 flex-1`} placeholder={t.path} disabled={disabled} value={dir}
            onChange={(e) => setDir(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter") add(); }} />
          <Button type="button" size="sm" variant="outline" disabled={disabled || !dir.trim()} onClick={add}>{t.add}</Button>
        </div>
      </div>
    </section>
  );
}
