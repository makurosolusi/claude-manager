import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { ChevronDown, Loader2, UserRound } from "lucide-react";
import { TAP } from "@/components/claude.ui.tsx";
import { closeMenu } from "@/components/manager.session.menu.tsx";
import { MENU_ITEM } from "@/components/reminder.snooze.menu.tsx";
import { Button } from "@/components/ui/button.tsx";
import { Input } from "@/components/ui/input.tsx";
import { Popover } from "@/components/ui/popover.tsx";
import { startPageOf } from "@/lib/browser.address.ts";
import { defaultProfile, readLastProfile, rememberStart } from "@/lib/browser.recent.ts";
import type { ProfileChoice, StartPlace } from "@/lib/browser.judge.ts";
import { openRequest, type OpenRequest } from "@/lib/browser.view.ts";
import { cn } from "@/lib/cn.ts";
import { CHIP_FILL } from "@/lib/chip.style.ts";
import { words } from "../../lang/lang.ts";

const SAY = words(
  {
    address: "Search or type an address", profile: "Profile", newProfile: "New profile…", newName: "New profile name",
    nameRule: "Lowercase letters, digits, - and _.", needName: "Type a name for the new profile.", open: "Open", opening: "Opening…", places: "Open again",
  },
  {
    address: "Cari atau ketik alamat", profile: "Profil", newProfile: "Profil baru…", newName: "Nama profil baru",
    nameRule: "Huruf kecil, angka, - dan _.", needName: "Ketik nama untuk profil baru.", open: "Buka", opening: "Membuka…", places: "Buka lagi",
  },
);

/** The profile a first open creates. */
const FIRST_PROFILE = "default";
export const START_FIELD_ID = "browser-start";

/** True when "/" belongs to what has the focus (a field or a dialog), so the page must not take it. */
export function typingIn(el: { tagName?: string; isContentEditable?: boolean; closest?: (s: string) => unknown } | null): boolean {
  if (!el) return false;
  return /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName ?? "") || Boolean(el.isContentEditable) || Boolean(el.closest?.('[role="dialog"], [role="alertdialog"], canvas'));
}

export interface StartBarProps {
  choices: readonly ProfileChoice[];
  places: readonly StartPlace[];
  busy: boolean;
  /** Why the last open was refused, and the way out when there is one. */
  error: string | null;
  wayOut?: ReactNode;
  onStart: (req: OpenRequest) => void;
}

/** One field, a profile menu and Open; below it the places opened most, one click each. */
export function StartBar({ choices, places, busy, error, wayOut, onStart }: StartBarProps) {
  const [text, setText] = useState("");
  const [picked, setPicked] = useState<string | null>(null);
  const [naming, setNaming] = useState(false);
  const [name, setName] = useState("");
  const field = useRef<HTMLInputElement>(null);
  const hintId = useId();
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "/" || e.metaKey || e.ctrlKey || e.altKey || typingIn(document.activeElement as HTMLElement | null)) return;
      e.preventDefault();
      field.current?.focus();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, []);

  const names = choices.map((c) => c.name);
  const profile = naming ? name.trim() : picked && names.includes(picked) ? picked : defaultProfile(names, readLastProfile()) || FIRST_PROFILE;
  const choice = naming ? undefined : choices.find((c) => c.name === profile);
  const open = (url: string) => {
    if (!profile || busy) return;
    rememberStart(profile, url);
    onStart(openRequest(profile, url, false));
  };
  const t = SAY();
  return (
    <div className="flex min-w-0 flex-col gap-2">
      <form className="flex min-w-0 flex-col gap-2 rounded-lg bg-card p-gutter @lg:flex-row @lg:items-center" onSubmit={(e) => { e.preventDefault(); open(startPageOf(text)); }}>
        <Input ref={field} id={START_FIELD_ID} value={text} onChange={(e) => setText(e.target.value)} aria-label={t.address} placeholder={t.address} inputMode="url" autoComplete="off" spellCheck={false} className="min-w-0 flex-1 max-sm:min-h-11 pointer-coarse:min-h-11" />
        <div className="flex min-w-0 items-center gap-2">
          <Popover label={t.profile} align="end" trigger={(p) => (
            <Button {...p} type="button" variant="outline" aria-label={`${t.profile}: ${naming ? t.newProfile : profile}`} className={cn("min-w-0 flex-1 justify-between @lg:max-w-48", TAP)}>
              <UserRound aria-hidden /><span className="truncate">{naming ? t.newProfile : profile}</span><ChevronDown aria-hidden />
            </Button>
          )}>
            <div role="menu" aria-label={t.profile} className="flex max-h-80 w-72 max-w-full flex-col overflow-auto py-1">
              {choices.map((c) => (
                <button key={c.name} type="button" role="menuitemradio" aria-checked={!naming && c.name === profile} className={cn(MENU_ITEM, "h-auto flex-col items-start gap-0 py-1.5")} onClick={(e) => closeMenu(e, () => { setPicked(c.name); setNaming(false); })}>
                  <span className="max-w-full truncate font-medium">{c.name}</span>
                  <span className="max-w-full text-left text-xs text-muted-foreground">{c.line}</span>
                </button>
              ))}
              <button type="button" role="menuitem" className={MENU_ITEM} onClick={(e) => closeMenu(e, () => setNaming(true))}>{t.newProfile}</button>
            </div>
          </Popover>
          <Button type="submit" disabled={busy || !profile} className={TAP}>{busy && <Loader2 aria-hidden className="motion-safe:animate-spin" />}{busy ? t.opening : t.open}</Button>
        </div>
      </form>
      {naming && (
        <label className="flex min-w-0 flex-col gap-1 text-sm">
          <span>{t.newName}</span>
          <Input autoFocus value={name} onChange={(e) => setName(e.target.value.toLowerCase())} aria-describedby={hintId} autoComplete="off" spellCheck={false} className="max-w-xs" />
          <span id={hintId} className="text-xs text-muted-foreground">{profile ? t.nameRule : `${t.needName} ${t.nameRule}`}</span>
        </label>
      )}
      {choice?.inUse && <p className="text-xs text-muted-foreground">{choice.line}</p>}
      {error && (
        <div role="alert" className="flex flex-wrap items-center gap-2 text-sm text-tone-danger-fg">
          <span className="min-w-0 break-words">{error}</span>{wayOut}
        </div>
      )}
      {places.length > 0 && (
        <ul aria-label={t.places} className="flex min-w-0 flex-wrap gap-1.5">
          {places.map((p) => (
            <li key={p.url} className="max-w-full">
              <button type="button" disabled={busy} title={p.label} onClick={() => open(p.url)} className={cn("focus-ring block max-w-full truncate rounded-full px-3 py-1 text-xs text-muted-foreground hover:text-accent-foreground disabled:opacity-50 max-sm:min-h-11 pointer-coarse:min-h-11", CHIP_FILL)}>{p.label}</button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
