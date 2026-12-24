import { useEffect, useState } from "react";
import type { ProfileInfo } from "../../browser/browser.profiles.ts";
import { ConfirmDialog } from "@/components/confirm.dialog.tsx";
import { Input } from "@/components/ui/input.tsx";
import { Select } from "@/components/ui/select.tsx";
import { defaultProfile, readLastProfile, readRecentUrls, rememberStart } from "@/lib/browser.recent.ts";
import { GOOGLE_HOME, startPageOf } from "@/lib/browser.address.ts";
import { openRequest, type OpenRequest } from "@/lib/browser.view.ts";
import { words } from "../../lang/lang.ts";

const SAY = words(
  {
    hint: "Opens a browser on this machine that you drive from this page. The profile keeps its logins, and an agent can attach to it.",
    typeName: "Type a name for the new profile to start.", pick: "Pick a profile to start.",
    profile: "Profile", newProfile: "New profile…",
    opensHere: (profile: string) => `The page opens here. Log in, then press Done. Agents reuse the login of profile ${profile}.`,
    newName: "New profile name", nameExample: "shop-admin", nameRule: "Lowercase letters, digits, - and _.",
    startPage: "Start page (optional)", address: "Search Google or type an address", recent: "Recent start pages",
    title: "New browser", loginTitle: (profile: string) => `Log in to ${profile}`, start: "Start", open: "Open",
  },
  {
    hint: "Membuka browser di komputer ini yang Anda kendalikan dari halaman ini. Profil menyimpan loginnya, dan agent bisa memakainya.",
    typeName: "Ketik nama profil baru untuk memulai.", pick: "Pilih profil untuk memulai.",
    profile: "Profil", newProfile: "Profil baru…",
    opensHere: (profile) => `Halaman terbuka di sini. Login, lalu tekan Selesai. Agent memakai ulang login profil ${profile}.`,
    newName: "Nama profil baru", nameExample: "admin-toko", nameRule: "Huruf kecil, angka, - dan _.",
    startPage: "Halaman awal (opsional)", address: "Cari di Google atau ketik alamat", recent: "Halaman awal terakhir",
    title: "Browser baru", loginTitle: (profile) => `Login ke ${profile}`, start: "Mulai", open: "Buka",
  },
);

/** What starting does, in one line (English). */
export const NEW_BROWSER_HINT = SAY("en").hint;

/** The select value for "type a new profile name". */
export const NEW_PROFILE = "";

/** Why Start is off: no profile is picked and the new profile's name is empty. */
export const startBlock = (picked: string, name: string): string =>
  picked === NEW_PROFILE && name.trim() === "" ? SAY().typeName : SAY().pick;

export interface NewBrowserProps {
  open: boolean;
  profiles: readonly ProfileInfo[];
  /** Set for "Log in to a profile": that profile is fixed and the session is a login (closed with Done). */
  loginTo: string | null;
  busy: boolean;
  /** Why the last start was refused (cap full, profile busy, bad name). */
  error: string | null;
  onStart: (req: OpenRequest) => void;
  onCancel: () => void;
}

/** The New browser form: an existing profile or a new name, and an optional start page. Also the "Log in to a profile" form. */
export function NewBrowserDialog({ open, profiles, loginTo, busy, error, onStart, onCancel }: NewBrowserProps) {
  const [picked, setPicked] = useState(NEW_PROFILE);
  const [name, setName] = useState("");
  const [url, setUrl] = useState(GOOGLE_HOME);
  const [recent, setRecent] = useState<string[]>([]);
  useEffect(() => {
    if (!open) return;
    setPicked(defaultProfile(profiles.map((p) => p.name), readLastProfile()));
    setName("");
    setUrl(GOOGLE_HOME);
    setRecent(readRecentUrls());
  }, [open]);
  const profile = loginTo ?? (picked === NEW_PROFILE ? name.trim() : picked);
  const start = () => {
    if (!profile) return;
    const page = startPageOf(url);
    rememberStart(profile, page);
    onStart(openRequest(profile, page, loginTo !== null));
  };
  const t = SAY();
  const body = (
    <form className="flex flex-col gap-3 text-foreground" onSubmit={(e) => { e.preventDefault(); start(); }}>
      {loginTo === null && <p className="text-xs text-muted-foreground">{t.hint}</p>}
      {loginTo === null
        ? (
          <label className="flex flex-col gap-1">
            <span>{t.profile}</span>
            <Select label={t.profile}value={picked} onChange={(e) => setPicked(e.target.value)} className="w-full">
              {profiles.map((p) => <option key={p.name} value={p.name}>{p.name}</option>)}
              <option value={NEW_PROFILE}>{t.newProfile}</option>
            </Select>
          </label>
        )
        : <p>{t.opensHere(loginTo)}</p>}
      {loginTo === null && picked === NEW_PROFILE && (
        <label className="flex flex-col gap-1">
          <span>{t.newName}</span>
          <Input value={name} onChange={(e) => setName(e.target.value.toLowerCase())} placeholder={t.nameExample} autoComplete="off" spellCheck={false} />
          <span className="text-xs text-muted-foreground">{t.nameRule}</span>
        </label>
      )}
      <div className="flex flex-col gap-1">
        <label className="flex flex-col gap-1">
          <span>{t.startPage}</span>
          <Input value={url} onChange={(e) => setUrl(e.target.value)} placeholder={t.address}inputMode="url" autoComplete="off" spellCheck={false} />
        </label>
        {recent.length > 0 && (
          <ul aria-label={t.recent}className="flex flex-wrap gap-1.5 pt-0.5">
            {recent.map((r) => (
              <li key={r} className="max-w-full"><button type="button" onClick={() => setUrl(r)} title={r} className="focus-ring block max-w-full truncate rounded-md border px-2 py-0.5 text-xs text-muted-foreground hover:bg-accent hover:text-accent-foreground max-sm:min-h-11">{r.replace(/^https?:\/\//, "")}</button></li>
            ))}
          </ul>
        )}
      </div>
      {error && <p role="alert" className="text-tone-danger-fg">{error}</p>}
      {!profile && <p role="status" className="text-xs text-muted-foreground">{startBlock(picked, name)}</p>}
      <button type="submit" hidden />
    </form>
  );
  return (
    <ConfirmDialog
      open={open}
      title={loginTo === null ? t.title : t.loginTitle(loginTo)}
      body={body}
      confirmLabel={loginTo === null ? t.start : t.open}
      busy={busy}
      confirmDisabled={!profile}
      onConfirm={start}
      onCancel={onCancel}
    />
  );
}
