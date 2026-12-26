import { useEffect, useState } from "react";
import { ConfirmDialog } from "@/components/confirm.dialog.tsx";
import { Input } from "@/components/ui/input.tsx";
import { readRecentUrls, rememberStart } from "@/lib/browser.recent.ts";
import { GOOGLE_HOME, startPageOf } from "@/lib/browser.address.ts";
import { openRequest, type OpenRequest } from "@/lib/browser.view.ts";
import { words } from "../../lang/lang.ts";

const SAY = words(
  {
    opensHere: (profile: string) => `The page opens here. Log in, then press Done. Agents reuse the login of profile ${profile}.`,
    startPage: "Start page (optional)", address: "Search Google or type an address", recent: "Recent start pages",
    loginTitle: (profile: string) => `Log in to ${profile}`, open: "Open",
  },
  {
    opensHere: (profile) => `Halaman terbuka di sini. Login, lalu tekan Selesai. Agent memakai ulang login profil ${profile}.`,
    startPage: "Halaman awal (opsional)", address: "Cari di Google atau ketik alamat", recent: "Halaman awal terakhir",
    loginTitle: (profile) => `Login ke ${profile}`, open: "Buka",
  },
);

export interface LoginDialogProps {
  /** The profile to log in to; null keeps the dialog closed. */
  profile: string | null;
  busy: boolean;
  /** Why the last start was refused. */
  error: string | null;
  onStart: (req: OpenRequest) => void;
  onCancel: () => void;
}

/** "Log in to <profile>": an optional start page, then a login browser that is closed with Done. */
export function LoginDialog({ profile, busy, error, onStart, onCancel }: LoginDialogProps) {
  const [url, setUrl] = useState(GOOGLE_HOME);
  const [recent, setRecent] = useState<string[]>([]);
  useEffect(() => {
    if (profile === null) return;
    setUrl(GOOGLE_HOME);
    setRecent(readRecentUrls());
  }, [profile]);
  const start = () => {
    if (!profile) return;
    const page = startPageOf(url);
    rememberStart(profile, page);
    onStart(openRequest(profile, page, true));
  };
  const t = SAY();
  const body = (
    <form className="flex flex-col gap-3 text-foreground" onSubmit={(e) => { e.preventDefault(); start(); }}>
      <p>{t.opensHere(profile ?? "")}</p>
      <div className="flex flex-col gap-1">
        <label className="flex flex-col gap-1">
          <span>{t.startPage}</span>
          <Input value={url} onChange={(e) => setUrl(e.target.value)} placeholder={t.address} inputMode="url" autoComplete="off" spellCheck={false} />
        </label>
        {recent.length > 0 && (
          <ul aria-label={t.recent} className="flex flex-wrap gap-1.5 pt-0.5">
            {recent.map((r) => (
              <li key={r} className="max-w-full"><button type="button" onClick={() => setUrl(r)} title={r} className="focus-ring block max-w-full truncate rounded-md border px-2 py-0.5 text-xs text-muted-foreground hover:bg-accent hover:text-accent-foreground max-sm:min-h-11">{r.replace(/^https?:\/\//, "")}</button></li>
            ))}
          </ul>
        )}
      </div>
      {error && <p role="alert" className="text-tone-danger-fg">{error}</p>}
      <button type="submit" hidden />
    </form>
  );
  return <ConfirmDialog open={profile !== null} title={t.loginTitle(profile ?? "")} body={body} confirmLabel={t.open} busy={busy} onConfirm={start} onCancel={onCancel} />;
}
