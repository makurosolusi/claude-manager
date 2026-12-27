import { useEffect, useState, type RefObject } from "react";
import { ArrowLeft, ArrowRight, RotateCw } from "lucide-react";
import { ActMark } from "@/components/act.mark.tsx";
import { Button } from "@/components/ui/button.tsx";
import { Input } from "@/components/ui/input.tsx";
import { cn } from "@/lib/cn.ts";
import { chromeTone } from "@/lib/browser.tone.ts";
import { addressOf, type NavAction } from "@/lib/browser.view.ts";
import type { BrowserFeed } from "@/lib/use.browser.feed.ts";
import { words } from "../../lang/lang.ts";

const SAY = words(
  {
    takeOverFirst: "Take over first", bar: "Address bar", back: "Back", forward: "Forward", reload: "Reload", address: "Address", loading: "Loading",
    noNav: "The page did not navigate.", offline: "Not connected. Try again in a moment.",
  },
  {
    takeOverFirst: "Ambil alih dulu", bar: "Address bar", back: "Kembali", forward: "Maju", reload: "Muat ulang", address: "Alamat", loading: "Memuat",
    noNav: "Halaman tidak berpindah.", offline: "Belum tersambung. Coba lagi sebentar lagi.",
  },
);

/** How long a refused navigation is shown under the bar. */
export const NAV_ERROR_MS = 5000;
/** The English tooltip of a bar the viewer cannot use yet. */
export const TAKE_OVER_FIRST = SAY("en").takeOverFirst;

export interface AddressBarViewProps {
  /** The page's current address (host and path only for a viewer without input rights). */
  url: string;
  loading: boolean;
  /** True while this viewer holds input: buttons and the field work. */
  enabled: boolean;
  /** What is typed while editing; null shows `url`. */
  draft: string | null;
  /** A short message under the bar (a refused address or a failed navigation). */
  error: string | null;
  inputRef?: RefObject<HTMLInputElement | null>;
  onNav: (action: Exclude<NavAction, "goto">) => void;
  onDraft: (text: string | null) => void;
  onSubmit: (text: string) => void;
  /** On the black stage (white text); otherwise the colours follow the theme. */
  onDark?: boolean;
}

/** The toolbar as plain markup: Back, Forward, Reload (a spinner while loading) and the address field; only while `enabled` do the buttons show (watching leaves the read-only address). */
export function AddressBarView({ url, loading, enabled, draft, error, inputRef, onNav, onDraft, onSubmit, onDark }: AddressBarViewProps) {
  const tone = chromeTone(onDark);
  const light = tone.ghost;
  const t = SAY();
  return (
    <div className="flex flex-col gap-1">
      <form
        className="flex items-center gap-1"
        role="search"
        aria-label={t.bar}
        data-drive-url={url}
        onSubmit={(e) => { e.preventDefault(); onSubmit(draft ?? url); }}
      >
        {enabled && (
          <>
            <Button type="button" size="icon-sm" variant="ghost" className={light} aria-label={t.back} title={t.back} onClick={() => onNav("back")}><ArrowLeft aria-hidden /></Button>
            <Button type="button" size="icon-sm" variant="ghost" className={light} aria-label={t.forward} title={t.forward} onClick={() => onNav("forward")}><ArrowRight aria-hidden /></Button>
            <Button type="button" size="icon-sm" variant="ghost" className={light} aria-label={t.reload} title={t.reload} onClick={() => onNav("reload")}>
              {loading ? <span data-loading="true" className="inline-flex"><ActMark act="web" alone /></span> : <RotateCw aria-hidden />}
            </Button>
          </>
        )}
        <Input
          ref={inputRef}
          type="text"
          inputMode="url"
          aria-label={t.address}
          title={enabled ? undefined : t.takeOverFirst}
          readOnly={!enabled}
          value={draft ?? url}
          autoCapitalize="off"
          autoComplete="off"
          autoCorrect="off"
          spellCheck={false}
          className={cn("h-8", tone.edge, tone.field)}
          onFocus={(e) => { if (enabled) e.currentTarget.select(); }}
          onChange={(e) => onDraft(e.target.value)}
          onKeyDown={(e) => { if (e.key === "Escape" && draft !== null) { e.stopPropagation(); onDraft(null); e.currentTarget.blur(); } }}
          onBlur={() => onDraft(null)}
        />
        {loading && <span role="status" className="sr-only">{t.loading}</span>}
      </form>
      {error && <p role="alert" className="text-xs text-tone-danger-fg">{error}</p>}
    </div>
  );
}

export interface AddressBarProps {
  feed: BrowserFeed | null;
  id: string;
  /** The address from the session list, shown until the first `bstate`. */
  fallbackUrl: string;
  enabled: boolean;
  inputRef?: RefObject<HTMLInputElement | null>;
  /** On the black stage (white text); otherwise the colours follow the theme. */
  onDark?: boolean;
}

/** The address bar of the big view: follows the session's `bstate`, sends `bnav`, and shows a refusal (`bnavres`) for a few seconds. */
export function AddressBar({ feed, id, fallbackUrl, enabled, inputRef, onDark }: AddressBarProps) {
  const [state, setState] = useState(() => feed?.state(id) ?? null);
  const [draft, setDraft] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    setState(feed?.state(id) ?? null);
    const offState = feed?.on("state", (s) => { if (s.id === id) setState(s); });
    const offRes = feed?.on("navres", (r) => { if (r.id === id && !r.ok) setError(r.error || SAY().noNav); });
    return () => { offState?.(); offRes?.(); };
  }, [feed, id]);
  useEffect(() => {
    if (!error) return;
    const t = setTimeout(() => setError(null), NAV_ERROR_MS);
    return () => clearTimeout(t);
  }, [error]);
  const sent = (ok: boolean | undefined) => { if (ok === false) setError(SAY().offline); };
  const submit = (text: string) => {
    if (!enabled) return;
    const a = addressOf(text);
    if ("error" in a) return setError(a.error);
    setError(null);
    sent(feed?.nav(id, "goto", a.url));
    setDraft(null);
    inputRef?.current?.blur();
  };
  return (
    <AddressBarView
      url={state?.url || fallbackUrl}
      loading={state?.loading ?? false}
      enabled={enabled}
      draft={draft}
      error={error}
      inputRef={inputRef}
      onDark={onDark}
      onNav={(action) => { setError(null); sent(feed?.nav(id, action)); }}
      onDraft={setDraft}
      onSubmit={submit}
    />
  );
}
