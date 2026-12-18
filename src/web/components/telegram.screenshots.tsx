import { useId, useState } from "react";
import { SCREENSHOT_MODES, type ScreenshotMode, type TelegramSettings } from "../../telegram/telegram.types.ts";
import { SELECT } from "@/components/budget.panel.tsx";
import { NoticeBar } from "@/components/notice.bar.tsx";
import { Button } from "@/components/ui/button.tsx";
import { putTelegramSetting, recoveryText } from "@/lib/telegram.client.ts";

// Settings › Telegram › Screenshots: whether a manager may send the owner a screenshot (send at once, the default; ask first; off) and the only
// folders one may come from. The server checks every folder (it must exist, and not be / or home or the app's own folder).

export const MODE_LABELS: Record<ScreenshotMode, { label: string; help: string }> = {
  off: { label: "Off", help: "Managers cannot send screenshots." },
  ask: { label: "Ask me first", help: "You get the file name with Send and Discard buttons; nothing is sent until you tap Send." },
  send: { label: "Send", help: "Screenshots arrive as the picture itself, no button to tap. Limits: the folders below, no secret files, 30 an hour, 10 MB (larger goes as a file)." },
};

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
  return (
    <section aria-label="Screenshots" className="flex flex-col gap-3 border-t pt-4">
      <h3 className="text-sm font-medium text-foreground">Screenshots</h3>
      {error && <NoticeBar tone="danger" onClose={() => setError(null)}>{error}</NoticeBar>}
      <fieldset className="flex flex-col gap-1.5" aria-describedby={`${ids.mode}-help`}>
        <legend className="pb-1 text-sm text-foreground">When a manager wants to send you a screenshot</legend>
        {SCREENSHOT_MODES.map((m) => (
          <label key={m} className="flex min-h-11 items-center gap-2 text-sm sm:min-h-0">
            <input type="radio" name={ids.mode} value={m} className="size-4 accent-primary" disabled={disabled} checked={settings.screenshots === m}
              onChange={() => save(() => putTelegramSetting("screenshots", m))} />
            {MODE_LABELS[m].label}
          </label>
        ))}
      </fieldset>
      <p id={`${ids.mode}-help`} className="text-xs text-muted-foreground">{MODE_LABELS[settings.screenshots].help}</p>
      <div className="flex flex-col gap-2">
        <label className="flex min-h-11 items-center gap-2 text-sm sm:min-h-0">
          <input type="checkbox" className="size-4 accent-primary" disabled={disabled} checked={settings.screenshotDefaults}
            onChange={(e) => save(() => putTelegramSetting("screenshotDefaults", e.target.checked))} />
          Allow the usual folders: ~/.claude-manager/screenshots, the browser's shots and your project folders
        </label>
        <label htmlFor={ids.dir} className="text-sm text-foreground">Extra folders a screenshot may come from</label>
        {dirs.length === 0
          ? <p className="text-xs text-muted-foreground">None needed: screenshots work without any extra folder.</p>
          : (
            <ul aria-label="Screenshot folders" className="flex flex-col gap-1">
              {dirs.map((d) => (
                <li key={d} className="flex min-w-0 items-center justify-between gap-2 text-sm">
                  <code className="min-w-0 truncate text-xs" title={d}>{d}</code>
                  <Button type="button" size="sm" variant="ghost" disabled={disabled} aria-label={`Remove ${d}`}
                    onClick={() => save(() => putTelegramSetting("screenshotDirs", dirs.filter((x) => x !== d)))}>Remove</Button>
                </li>
              ))}
            </ul>
          )}
        <div className="flex flex-wrap items-center gap-2">
          <input id={ids.dir} type="text" className={`${SELECT} min-w-0 flex-1`} placeholder="Absolute folder path" disabled={disabled} value={dir}
            onChange={(e) => setDir(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter") add(); }} />
          <Button type="button" size="sm" variant="outline" disabled={disabled || !dir.trim()} onClick={add}>Add folder</Button>
        </div>
      </div>
    </section>
  );
}
