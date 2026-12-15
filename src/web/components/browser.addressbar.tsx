import { useEffect, useState, type RefObject } from "react";
import { ArrowLeft, ArrowRight, Loader2, RotateCw } from "lucide-react";
import { Button } from "@/components/ui/button.tsx";
import { Input } from "@/components/ui/input.tsx";
import { addressOf, type NavAction } from "@/lib/browser.view.ts";
import type { BrowserFeed } from "@/lib/use.browser.feed.ts";

/** How long a refused navigation is shown under the bar. */
export const NAV_ERROR_MS = 5000;
/** The tooltip of a bar the viewer cannot use yet. */
export const TAKE_OVER_FIRST = "Take over first";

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
}

/** The toolbar as plain markup: Back, Forward, Reload (a spinner while loading) and the address field. */
export function AddressBarView({ url, loading, enabled, draft, error, inputRef, onNav, onDraft, onSubmit }: AddressBarViewProps) {
  const tip = (label: string) => (enabled ? label : `${label} (${TAKE_OVER_FIRST.toLowerCase()})`);
  const light = "text-white hover:bg-white/10 hover:text-white";
  return (
    <div className="flex flex-col gap-1">
      <form
        className="flex items-center gap-1"
        role="search"
        aria-label="Address bar"
        onSubmit={(e) => { e.preventDefault(); onSubmit(draft ?? url); }}
      >
        <Button type="button" size="icon-sm" variant="ghost" className={light} disabled={!enabled} aria-label="Back" title={tip("Back")} onClick={() => onNav("back")}><ArrowLeft aria-hidden /></Button>
        <Button type="button" size="icon-sm" variant="ghost" className={light} disabled={!enabled} aria-label="Forward" title={tip("Forward")} onClick={() => onNav("forward")}><ArrowRight aria-hidden /></Button>
        <Button type="button" size="icon-sm" variant="ghost" className={light} disabled={!enabled} aria-label="Reload" title={tip("Reload")} onClick={() => onNav("reload")}>
          {loading ? <Loader2 aria-hidden className="animate-spin" data-loading="true" /> : <RotateCw aria-hidden />}
        </Button>
        <Input
          ref={inputRef}
          type="text"
          inputMode="url"
          aria-label="Address"
          title={enabled ? undefined : TAKE_OVER_FIRST}
          readOnly={!enabled}
          value={draft ?? url}
          autoCapitalize="off"
          autoComplete="off"
          autoCorrect="off"
          spellCheck={false}
          className="h-8 border-white/20 text-white"
          onFocus={(e) => { if (enabled) e.currentTarget.select(); }}
          onChange={(e) => onDraft(e.target.value)}
          onKeyDown={(e) => { if (e.key === "Escape" && draft !== null) { e.stopPropagation(); onDraft(null); e.currentTarget.blur(); } }}
          onBlur={() => onDraft(null)}
        />
        {loading && <span role="status" className="sr-only">Loading</span>}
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
}

/** The address bar of the big view: follows the session's `bstate`, sends `bnav`, and shows a refusal (`bnavres`) for a few seconds. */
export function AddressBar({ feed, id, fallbackUrl, enabled, inputRef }: AddressBarProps) {
  const [state, setState] = useState(() => feed?.state(id) ?? null);
  const [draft, setDraft] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    setState(feed?.state(id) ?? null);
    const offState = feed?.on("state", (s) => { if (s.id === id) setState(s); });
    const offRes = feed?.on("navres", (r) => { if (r.id === id && !r.ok) setError(r.error || "The page did not navigate."); });
    return () => { offState?.(); offRes?.(); };
  }, [feed, id]);
  useEffect(() => {
    if (!error) return;
    const t = setTimeout(() => setError(null), NAV_ERROR_MS);
    return () => clearTimeout(t);
  }, [error]);
  const sent = (ok: boolean | undefined) => { if (ok === false) setError("Not connected. Try again in a moment."); };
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
      onNav={(action) => { setError(null); sent(feed?.nav(id, action)); }}
      onDraft={setDraft}
      onSubmit={submit}
    />
  );
}
