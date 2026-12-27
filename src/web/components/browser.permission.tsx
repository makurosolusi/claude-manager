import { useCallback, useEffect, useState } from "react";
import { ShieldCheck } from "lucide-react";
import { siteOf, type PermissionAnswer, type PermissionName, type PermissionSetting, type SitePermission } from "../../browser/browser.permissions.text.ts";
import { words } from "../../lang/lang.ts";
import type { BrowserAsk } from "../../browser/browser.types.ts";
import { Button } from "@/components/ui/button.tsx";
import { Popover } from "@/components/ui/popover.tsx";
import { refusalSay } from "@/lib/browser.hands.ts";
import { call } from "@/lib/managers.client.ts";
import type { BrowserSession } from "@/lib/browser.view.ts";

// What a site may use: the question over the live view (a headless browser has no prompt of its own), the note when the
// computer itself refuses, and the remembered answers of a profile.

// The English of these matches browser.permissions.text.ts, which the server also loads.
const SAY = words(
  {
    use: { camera: "use the camera", microphone: "use the microphone", geolocation: "know the location", notifications: "send notifications", "clipboard-read": "read the clipboard" },
    noun: { camera: "camera", microphone: "microphone", geolocation: "location", notifications: "notifications", "clipboard-read": "clipboard" },
    and: " and ", andUse: " and use ",
    wants: (site: string, uses: string) => `${site} wants to ${uses}`,
    silent: (computer: string) => `The browser runs on ${computer}, not on the device you are looking from. It has no window, so its notifications do not show on a screen.`,
    whose: (nouns: string, computer: string) => `This is the ${nouns} of ${computer}, the computer this browser runs on, not of the device you are looking from.`,
    remembered: "Remembered for this site and profile", untilLeft: "Until the page is left or reloaded",
    allow: "Allow", once: "Allow once", block: "Block", allowed: "allowed", blocked: "blocked", forget: "Forget", asksAgain: "The site asks again",
    change: (verb: string, nouns: string, site: string) => `${verb} ${nouns} for ${site}`,
    heading: (profile: string) => `What sites may use in profile ${profile}`, loading: "Loading…",
    empty: "Nothing remembered yet. A site that wants the camera or the microphone asks you first. In an agent's browser, location, notifications and reading the clipboard are refused by themselves.",
    sites: "Site permissions", button: "What sites may use: camera, microphone, location",
  },
  {
    use: { camera: "memakai kamera", microphone: "memakai mikrofon", geolocation: "mengetahui lokasi", notifications: "mengirim notifikasi", "clipboard-read": "membaca clipboard" },
    noun: { camera: "kamera", microphone: "mikrofon", geolocation: "lokasi", notifications: "notifikasi", "clipboard-read": "clipboard" },
    and: " dan ", andUse: " dan memakai ",
    wants: (site, uses) => `${site} ingin ${uses}`,
    silent: (computer) => `Browser ini berjalan di ${computer}, bukan di perangkat yang Anda pakai untuk melihat. Browser ini tanpa jendela, jadi notifikasinya tidak muncul di layar.`,
    whose: (nouns, computer) => `Ini ${nouns} milik ${computer}, komputer tempat browser ini berjalan, bukan milik perangkat yang Anda pakai untuk melihat.`,
    remembered: "Diingat untuk situs dan profil ini", untilLeft: "Sampai halaman ditinggalkan atau dimuat ulang",
    allow: "Izinkan", once: "Izinkan sekali", block: "Blokir", allowed: "diizinkan", blocked: "diblokir", forget: "Lupakan", asksAgain: "Situs akan bertanya lagi",
    change: (verb, nouns, site) => `${verb} ${nouns} untuk ${site}`,
    heading: (profile) => `Yang boleh dipakai situs di profil ${profile}`, loading: "Memuat…",
    empty: "Belum ada yang diingat. Situs yang ingin memakai kamera atau mikrofon akan bertanya dulu kepada Anda. Di browser agent, lokasi, notifikasi, dan membaca clipboard ditolak otomatis.",
    sites: "Izin situs", button: "Yang boleh dipakai situs: kamera, mikrofon, lokasi",
  },
);

const nounsSay = (names: readonly PermissionName[]): string => names.map((n) => SAY().noun[n]).join(SAY().and);

/** "meet.example.com wants to use the camera and the microphone", in the owner's language. */
export function askSay(origin: string, wants: readonly PermissionName[]): string {
  const t = SAY();
  return t.wants(siteOf(origin), wants.map((w) => t.use[w]).join(t.and).replace(t.andUse, t.and));
}

/** Whose camera (microphone, …) it is, in the owner's language. */
const whoseSay = (wants: readonly PermissionName[], computer: string): string =>
  wants.includes("notifications") ? SAY().silent(computer) : SAY().whose(nounsSay(wants), computer);

const enc = encodeURIComponent;
const answerPath = (id: string) => `/api/browser/sessions/${enc(id)}/permission`;
const sitesPath = (profile: string) => `/api/browser/profiles/${enc(profile)}/permissions`;

/** "meet.example.com wants to use the camera", whose camera it is, and the three answers. */
export function PermissionPromptView({ ask, busy, error, onAnswer }: { ask: BrowserAsk; busy: boolean; error: string | null; onAnswer: (a: PermissionAnswer) => void }) {
  const t = SAY();
  return (
    <div role="alertdialog" aria-label={askSay(ask.origin, ask.wants)}className="absolute inset-x-0 top-2 z-20 mx-auto flex w-fit max-w-[min(28rem,94%)] flex-col gap-2 rounded-md border bg-background p-3 text-sm text-foreground shadow-lg">
      <p className="font-medium break-words">{askSay(ask.origin, ask.wants)}</p>
      <p className="text-xs text-muted-foreground">{whoseSay(ask.wants, ask.computer)}</p>
      {error && <p role="alert" className="text-xs text-tone-danger-fg">{error}</p>}
      <div className="flex flex-wrap gap-2">
        <Button size="sm" className="max-sm:min-h-11" disabled={busy} title={t.remembered} onClick={() => onAnswer("allow")}>{t.allow}</Button>
        <Button size="sm" className="max-sm:min-h-11" variant="outline" disabled={busy} title={t.untilLeft} onClick={() => onAnswer("once")}>{t.once}</Button>
        <Button size="sm" className="max-sm:min-h-11" variant="outline" disabled={busy} title={t.remembered} onClick={() => onAnswer("block")}>{t.block}</Button>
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
    call("POST", answerPath(session.id), { ask: ask.id, answer: a }).catch((e: unknown) => setError(refusalSay(e))).finally(() => setBusy(false));
  };
  return <PermissionPromptView ask={ask} busy={busy} error={error} onAnswer={answer} />;
}

/** Why an allowed site still has no camera, microphone or location. */
export function DeviceNote({ note }: { note: string | null | undefined }) {
  return note ? <p role="status" className="text-xs font-medium text-tone-warning-fg">{note}</p> : null;
}

/** The remembered answers of a profile, one line each, with Allow or Block and Forget. */
export function SitePermissionsView({ profile, items, error, busy, onChange }: { profile: string; items: readonly SitePermission[] | null; error: string | null; busy: boolean; onChange: (p: SitePermission, setting: PermissionSetting | null) => void }) {
  const t = SAY();
  return (
    <div className="flex w-80 max-w-full flex-col gap-1 px-3 py-2 text-sm">
      <p className="text-xs font-medium text-muted-foreground">{t.heading(profile)}</p>
      {error && <p role="alert" className="text-xs text-tone-danger-fg">{error}</p>}
      {!items && !error && <p role="status" className="text-xs text-muted-foreground">{t.loading}</p>}
      {items?.length === 0 && <p className="text-xs text-muted-foreground">{t.empty}</p>}
      <ul aria-label={t.sites}className="flex max-h-72 flex-col gap-1 overflow-auto">
        {items?.map((p) => (
          <li key={`${p.origin} ${p.name}`} className="flex flex-wrap items-center gap-2 py-1.5">
            <div className="min-w-0 flex-1 basis-32">
              <p className="truncate" title={p.origin}>{siteOf(p.origin)}</p>
              <p className="text-xs text-muted-foreground">{nounsSay([p.name])}: {p.setting === "allow" ? t.allowed : t.blocked}</p>
            </div>
            <Button size="xs" variant="outline" disabled={busy} aria-label={t.change(p.setting === "allow" ? t.block : t.allow, nounsSay([p.name]), siteOf(p.origin))} onClick={() => onChange(p, p.setting === "allow" ? "block" : "allow")}>{p.setting === "allow" ? t.block : t.allow}</Button>
            <Button size="xs" variant="outline" disabled={busy} aria-label={t.change(t.forget, nounsSay([p.name]), siteOf(p.origin))} title={t.asksAgain} onClick={() => onChange(p, null)}>{t.forget}</Button>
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
    req.then((r) => (setItems(r.permissions), setError(null)), (e: unknown) => setError(refusalSay(e))).finally(() => setBusy(false));
  }, []);
  useEffect(() => run(call("GET", sitesPath(profile))), [profile, run]);
  return <SitePermissionsView profile={profile} items={items} error={error} busy={busy} onChange={(p, setting) => run(call("POST", sitesPath(profile), { origin: p.origin, name: p.name, setting }))} />;
}

/** The big view's button that opens the list; `ask` in the key reads it again after each answer. */
export function SitePermissionsButton({ session }: { session: Pick<BrowserSession, "profile" | "ask"> }) {
  const t = SAY();
  return (
    <Popover label={t.sites} align="end" trigger={(p) => <Button size="sm" variant="outline" className="max-sm:min-h-11" title={t.button} {...p}><ShieldCheck aria-hidden /><span className="max-sm:sr-only">{t.sites}</span></Button>}>
      <SitePermissions key={session.ask?.id ?? "none"} profile={session.profile} />
    </Popover>
  );
}
