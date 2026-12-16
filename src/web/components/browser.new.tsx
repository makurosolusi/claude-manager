import { useEffect, useState } from "react";
import type { ProfileInfo } from "../../browser/browser.profiles.ts";
import { ConfirmDialog } from "@/components/confirm.dialog.tsx";
import { Input } from "@/components/ui/input.tsx";
import { Select } from "@/components/ui/select.tsx";
import { openRequest, type OpenRequest } from "@/lib/browser.view.ts";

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
  const [url, setUrl] = useState("");
  useEffect(() => {
    if (!open) return;
    setPicked(profiles[0]?.name ?? NEW_PROFILE);
    setName("");
    setUrl("");
  }, [open]);
  const profile = loginTo ?? (picked === NEW_PROFILE ? name.trim() : picked);
  const start = () => { if (profile) onStart(openRequest(profile, url, loginTo !== null)); };
  const body = (
    <form className="flex flex-col gap-3 text-foreground" onSubmit={(e) => { e.preventDefault(); start(); }}>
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
      <label className="flex flex-col gap-1">
        <span>Start page (optional)</span>
        <Input value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://example.com/login" inputMode="url" autoComplete="off" spellCheck={false} />
      </label>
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
