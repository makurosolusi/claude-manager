import { useCallback, useEffect, useState } from "react";
import { ShieldCheck } from "lucide-react";
import { askText, nounsOf, siteOf, whoseText, type PermissionAnswer, type PermissionSetting, type SitePermission } from "../../browser/browser.permissions.text.ts";
import type { BrowserAsk } from "../../browser/browser.types.ts";
import { Button } from "@/components/ui/button.tsx";
import { Popover } from "@/components/ui/popover.tsx";
import { call, whyOf } from "@/lib/managers.client.ts";
import type { BrowserSession } from "@/lib/browser.view.ts";

// What a site may use: the question over the live view (a headless browser has no prompt of its own), the note when the
// computer itself refuses, and the remembered answers of a profile.

const enc = encodeURIComponent;
const answerPath = (id: string) => `/api/browser/sessions/${enc(id)}/permission`;
const sitesPath = (profile: string) => `/api/browser/profiles/${enc(profile)}/permissions`;

/** "meet.example.com wants to use the camera", whose camera it is, and the three answers. */
export function PermissionPromptView({ ask, busy, error, onAnswer }: { ask: BrowserAsk; busy: boolean; error: string | null; onAnswer: (a: PermissionAnswer) => void }) {
  return (
    <div role="alertdialog" aria-label={askText(ask.origin, ask.wants)} className="absolute inset-x-0 top-2 z-20 mx-auto flex w-fit max-w-[min(28rem,94%)] flex-col gap-2 rounded-md border bg-background p-3 text-sm text-foreground shadow-lg">
      <p className="font-medium break-words">{askText(ask.origin, ask.wants)}</p>
      <p className="text-xs text-muted-foreground">{whoseText(ask.wants, ask.computer)}</p>
      {error && <p role="alert" className="text-xs text-tone-danger-fg">{error}</p>}
      <div className="flex flex-wrap gap-2">
        <Button size="sm" className="max-sm:min-h-11" disabled={busy} title="Remembered for this site and profile" onClick={() => onAnswer("allow")}>Allow</Button>
        <Button size="sm" className="max-sm:min-h-11" variant="outline" disabled={busy} title="Until the page is left or reloaded" onClick={() => onAnswer("once")}>Allow once</Button>
        <Button size="sm" className="max-sm:min-h-11" variant="outline" disabled={busy} title="Remembered for this site and profile" onClick={() => onAnswer("block")}>Block</Button>
      </div>
    </div>
  );
}

/** The question of this session's page, if any; the answer goes to the owner-only route and the next push closes it. */
export function PermissionPrompt({ session }: { session: Pick<BrowserSession, "id" | "ask"> }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const ask = session.ask;
  useEffect(() => { setBusy(false); setError(null); }, [ask?.id]);
  if (!ask) return null;
  const answer = (a: PermissionAnswer) => {
    setBusy(true);
    setError(null);
    call("POST", answerPath(session.id), { ask: ask.id, answer: a }).catch((e: unknown) => setError(whyOf(e))).finally(() => setBusy(false));
  };
  return <PermissionPromptView ask={ask} busy={busy} error={error} onAnswer={answer} />;
}

/** Why an allowed site still has no camera, microphone or location. */
export function DeviceNote({ note }: { note: string | null | undefined }) {
  return note ? <p role="status" className="text-xs font-medium text-tone-warning-fg">{note}</p> : null;
}

/** The remembered answers of a profile, one line each, with Allow or Block and Forget. */
export function SitePermissionsView({ profile, items, error, busy, onChange }: { profile: string; items: readonly SitePermission[] | null; error: string | null; busy: boolean; onChange: (p: SitePermission, setting: PermissionSetting | null) => void }) {
  return (
    <div className="flex w-80 max-w-full flex-col gap-1 px-3 py-2 text-sm">
      <p className="text-xs font-medium text-muted-foreground">What sites may use in profile {profile}</p>
      {error && <p role="alert" className="text-xs text-tone-danger-fg">{error}</p>}
      {!items && !error && <p role="status" className="text-xs text-muted-foreground">Loading…</p>}
      {items?.length === 0 && <p className="text-xs text-muted-foreground">Nothing remembered yet. A site that wants the camera, the microphone or the location asks you first.</p>}
      <ul aria-label="Site permissions" className="flex max-h-72 flex-col divide-y overflow-auto">
        {items?.map((p) => (
          <li key={`${p.origin} ${p.name}`} className="flex flex-wrap items-center gap-2 py-1.5">
            <div className="min-w-0 flex-1 basis-32">
              <p className="truncate" title={p.origin}>{siteOf(p.origin)}</p>
              <p className="text-xs text-muted-foreground">{nounsOf([p.name])}: {p.setting === "allow" ? "allowed" : "blocked"}</p>
            </div>
            <Button size="xs" variant="outline" disabled={busy} aria-label={`${p.setting === "allow" ? "Block" : "Allow"} ${nounsOf([p.name])} for ${siteOf(p.origin)}`} onClick={() => onChange(p, p.setting === "allow" ? "block" : "allow")}>{p.setting === "allow" ? "Block" : "Allow"}</Button>
            <Button size="xs" variant="outline" disabled={busy} aria-label={`Forget ${nounsOf([p.name])} for ${siteOf(p.origin)}`} title="The site asks again" onClick={() => onChange(p, null)}>Forget</Button>
          </li>
        ))}
      </ul>
    </div>
  );
}

/** The list for one profile, read when it is shown. */
export function SitePermissions({ profile }: { profile: string }) {
  const [items, setItems] = useState<SitePermission[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const run = useCallback((req: Promise<{ permissions: SitePermission[] }>) => {
    setBusy(true);
    req.then((r) => (setItems(r.permissions), setError(null)), (e: unknown) => setError(whyOf(e))).finally(() => setBusy(false));
  }, []);
  useEffect(() => run(call("GET", sitesPath(profile))), [profile, run]);
  return <SitePermissionsView profile={profile} items={items} error={error} busy={busy} onChange={(p, setting) => run(call("POST", sitesPath(profile), { origin: p.origin, name: p.name, setting }))} />;
}

/** The big view's button that opens the list; `ask` in the key reads it again after each answer. */
export function SitePermissionsButton({ session }: { session: Pick<BrowserSession, "profile" | "ask"> }) {
  return (
    <Popover label="Site permissions" align="end" trigger={(p) => <Button size="sm" variant="outline" className="max-sm:min-h-11" title="What sites may use: camera, microphone, location" {...p}><ShieldCheck aria-hidden /><span className="max-sm:sr-only">Site permissions</span></Button>}>
      <SitePermissions key={session.ask?.id ?? "none"} profile={session.profile} />
    </Popover>
  );
}
