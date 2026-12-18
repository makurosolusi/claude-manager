import { useEffect, useState } from "react";
import type { ProfileInfo } from "../../browser/browser.profiles.ts";
import { ConfirmDialog } from "@/components/confirm.dialog.tsx";
import { Input } from "@/components/ui/input.tsx";
import { Select } from "@/components/ui/select.tsx";
import { defaultProfile, readLastProfile, readRecentUrls, rememberStart } from "@/lib/browser.recent.ts";
import { addressOf, GOOGLE_HOME } from "@/lib/browser.address.ts";
import { openRequest, type OpenRequest } from "@/lib/browser.view.ts";

/** What starting does, in one line. */
export const NEW_BROWSER_HINT = "Opens a browser on this machine that you drive from this page. The profile keeps its logins, and an agent can attach to it.";

/** The select value for "type a new profile name". */
export const NEW_PROFILE = "";

/** Why Start is off: no profile is picked and the new profile's name is empty. */
export const startBlock = (picked: string, name: string): string =>
  picked === NEW_PROFILE && name.trim() === "" ? "Type a name for the new profile to start." : "Pick a profile to start.";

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
    const a = addressOf(url);
    const page = "url" in a ? a.url : url; // a refused address goes as typed; the server says why
    rememberStart(profile, page);
    onStart(openRequest(profile, page, loginTo !== null));
  };
  const body = (
    <form className="flex flex-col gap-3 text-foreground" onSubmit={(e) => { e.preventDefault(); start(); }}>
      {loginTo === null && <p className="text-xs text-muted-foreground">{NEW_BROWSER_HINT}</p>}
      {loginTo === null
        ? (
          <label className="flex flex-col gap-1">
            <span>Profile</span>
            <Select label="Profile" value={picked} onChange={(e) => setPicked(e.target.value)} className="w-full">
              {profiles.map((p) => <option key={p.name} value={p.name}>{p.name}</option>)}
              <option value={NEW_PROFILE}>New profile…</option>
            </Select>
          </label>
        )
        : <p>The page opens here. Log in, then press Done. Agents reuse the login of profile {loginTo}.</p>}
      {loginTo === null && picked === NEW_PROFILE && (
        <label className="flex flex-col gap-1">
          <span>New profile name</span>
          <Input value={name} onChange={(e) => setName(e.target.value.toLowerCase())} placeholder="shop-admin" autoComplete="off" spellCheck={false} />
          <span className="text-xs text-muted-foreground">Lowercase letters, digits, - and _.</span>
        </label>
      )}
      <div className="flex flex-col gap-1">
        <label className="flex flex-col gap-1">
          <span>Start page (optional)</span>
          <Input value={url} onChange={(e) => setUrl(e.target.value)} placeholder="Search Google or type an address" inputMode="url" autoComplete="off" spellCheck={false} />
        </label>
        {recent.length > 0 && (
          <ul aria-label="Recent start pages" className="flex flex-wrap gap-1.5 pt-0.5">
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
      title={loginTo === null ? "New browser" : `Log in to ${loginTo}`}
      body={body}
      confirmLabel={loginTo === null ? "Start" : "Open"}
      busy={busy}
      confirmDisabled={!profile}
      onConfirm={start}
      onCancel={onCancel}
    />
  );
}
