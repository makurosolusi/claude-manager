import { useEffect, useRef, useState } from "react";
import { Check, Copy, ExternalLink, Hand, LocateFixed, Maximize, Minimize, Scaling } from "lucide-react";
import { AddressBar } from "@/components/browser.addressbar.tsx";
import { BrowserCanvas } from "@/components/browser.canvas.tsx";
import { DeviceNote, PermissionPrompt } from "@/components/browser.permission.tsx";
import { BrowserSessionMenu } from "@/components/browser.session.menu.tsx";
import { BrowserSteps } from "@/components/browser.steps.tsx";
import { PinnedStep } from "@/components/browser.pin.tsx";
import type { StepRow } from "../../server/browser.steps.ts";
import { BLANK_MS } from "../../browser/browser.signals.ts";
import { StatusPill } from "@/components/status.pill.tsx";
import { TabStrip } from "@/components/browser.tabs.tsx";
import { Button } from "@/components/ui/button.tsx";
import { IconButton } from "@/components/ui/icon.button.tsx";
import { inputRefused } from "@/components/browser.stage.tsx";
import { writeClip } from "@/lib/browser.clip.ts";
import type { NavShortcut } from "@/lib/browser.keys.ts";
import { statusOf } from "@/lib/browser.view.ts";
import { useBrowserSteps } from "@/lib/use.browser.steps.ts";
import type { WorkspaceBrowser } from "@/lib/use.workspace.browser.ts";
import { PANEL_FPS, popOutHash } from "@/lib/workspace.browser.ts";

/** What the owner sees when no agent browser is open. */
export function NoAgentBrowser() {
  return (
    <div className="m-auto flex max-w-sm flex-col gap-2 p-4 text-center text-sm text-muted-foreground">
      <p className="font-medium text-foreground">No agent browser yet</p>
      <p>Ask the agent to open a page, for example &ldquo;open https://example.com and check the sign-up form&rdquo;. Its browser shows up here while you keep chatting.</p>
      <p>You can also start one yourself: <code className="rounded bg-muted px-1 font-mono text-xs">claude-manager browser open https://example.com</code></p>
    </div>
  );
}

/** The signals worth a glance: page errors, failed requests and a blank page. */
function Badges({ net, pageErr, blank }: { net: number; pageErr: number; blank: boolean }) {
  const cls = "rounded px-1.5 py-0.5 text-xs font-medium bg-tone-danger-bg text-tone-danger-fg";
  return (
    <>
      {pageErr > 0 && <span className={cls}>{pageErr} page {pageErr === 1 ? "error" : "errors"}</span>}
      {net > 0 && <span className={cls}>{net} failed {net === 1 ? "request" : "requests"}</span>}
      {blank && <span className="rounded px-1.5 py-0.5 text-xs font-medium bg-tone-warning-bg text-tone-warning-fg">Blank page</span>}
    </>
  );
}

/** The URL while only watching: read-only, with a copy button (the tab and address controls need control, so they stay hidden). */
function WatchUrl({ url }: { url: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="flex items-center gap-1 border-b px-2 py-1">
      <output aria-label="Page address" className="min-w-0 flex-1 truncate font-mono text-xs text-muted-foreground" title={url}>{url || "about:blank"}</output>
      <IconButton label={copied ? "Copied" : "Copy address"} className="size-7" onClick={() => void writeClip(Promise.resolve(url)).then((ok) => { setCopied(ok); setTimeout(() => setCopied(false), 1500); })}>{copied ? <Check aria-hidden className="size-4" /> : <Copy aria-hidden className="size-4" />}</IconButton>
    </div>
  );
}

interface Props { wb: WorkspaceBrowser; chatId: string | null; visible: boolean; max: boolean; onMax: () => void; canMax: boolean; onToast: (text: string) => void }

/** The agent's browser inside the panel: the live view at PANEL_FPS beside the chat, with the session switcher, follow, take control and the steps. */
export function WorkspaceBrowserAgent({ wb, chatId, visible, max, onMax, canMax, onToast }: Props) {
  const { feed, viewed, list, follow, setFollow, pick, error, connected } = wb;
  const stage = useRef<HTMLDivElement>(null);
  const address = useRef<HTMLInputElement>(null);
  const [fit, setFit] = useState(false);
  const [pin, setPin] = useState<StepRow | null>(null);
  const [flat, setBlank] = useState(false);
  const id = viewed?.id ?? null;
  const steps = useBrowserSteps(feed, id);
  useEffect(() => { setPin(null); setBlank(false); }, [id]);
  useEffect(() => {
    if (!feed || !id || !visible) return;
    feed.subscribe(id, "stage", PANEL_FPS);
    return () => feed.unsubscribe(id);
  }, [feed, id, visible]);
  if (!wb.ready) return wb.failed
    ? <div role="alert" className="m-auto flex flex-col items-center gap-2 p-4 text-center text-sm text-tone-danger-fg">{wb.failed}<Button size="sm" variant="outline" className="max-sm:h-11" onClick={wb.retry}>Try again</Button></div>
    : <p role="status" className="m-auto text-sm text-muted-foreground">Looking for agent browsers…</p>;
  if (!viewed || !id) return <NoAgentBrowser />;
  const mine = viewed.control === "owner";
  const driving = mine && !inputRefused(error?.id === id ? error : null);
  const onShortcut = (k: NavShortcut) => { if (k === "address") address.current?.focus(); else feed?.nav(id, k); };
  const endIt = (s: typeof viewed) => void wb.end(s).catch((e: unknown) => onToast(`Could not end the session: ${e instanceof Error ? e.message : String(e)}`));
  const signals = viewed.signals;
  return (
    <>
      <div className="flex flex-none flex-wrap items-center gap-1.5 border-b px-2 py-1">
        <div className="min-w-0 flex-1 basis-40"><BrowserSessionMenu sessions={list} viewed={viewed} chat={chatId} onPick={pick} onEnd={endIt} /></div>
        <IconButton label={follow ? "Following this chat's agent" : "Follow this chat's agent"} pressed={follow} onClick={() => setFollow(!follow)}><LocateFixed aria-hidden className="size-4" /></IconButton>
        <StatusPill status={statusOf(viewed)} />
        <Badges net={signals?.net ?? 0} pageErr={signals?.pageErr ?? 0} blank={flat || (signals?.blankSince != null && Date.now() - signals.blankSince >= BLANK_MS)} />
        <span className="flex-1" />
        {driving && <IconButton label="Fit page to view" pressed={fit} onClick={() => setFit(!fit)}><Scaling aria-hidden className="size-4" /></IconButton>}
        {mine ? <Button size="sm" variant="secondary" onClick={() => feed?.control(id, false)}><Hand aria-hidden />Hand back</Button> : <Button size="sm" onClick={() => feed?.control(id, true)}><Hand aria-hidden />Take control</Button>}
        <IconButton label="Open in its own window" onClick={() => window.open(`${location.pathname}${popOutHash(id)}`, "_blank", "popup,width=1100,height=800,noopener")}><ExternalLink aria-hidden className="size-4" /></IconButton>
        {canMax && <IconButton label={max ? "Restore panel size" : "Maximize panel"} pressed={max} onClick={onMax}>{max ? <Minimize aria-hidden className="size-4" /> : <Maximize aria-hidden className="size-4" />}</IconButton>}
      </div>
      {viewed.needsYou && <p role="status" className="flex-none border-b bg-tone-warning-bg px-3 py-1 text-xs font-medium text-tone-warning-fg">Needs you: {viewed.needsYou.reason}</p>}
      <DeviceNote note={viewed.deviceNote} />
      {driving
        ? <div className="flex flex-none flex-col gap-1 border-b bg-card p-1.5 text-card-foreground"><TabStrip feed={feed} id={id} enabled /><AddressBar feed={feed} id={id} fallbackUrl={viewed.url} enabled inputRef={address} /></div>
        : <WatchUrl url={viewed.url} />}
      <div ref={stage} className="relative min-h-0 flex-1 bg-background">
        <BrowserCanvas feed={feed} id={id} connected={connected} input={driving && !pin} variant="stage" resize={fit} fullscreenRef={stage} className="bg-muted" label={`Live view of ${viewed.url || "the page"}`} placeholder="Waiting for a picture…" onShortcut={onShortcut} onBlank={setBlank} />
        <PermissionPrompt session={viewed} />
        {pin && <PinnedStep row={pin} onLive={() => setPin(null)} />}
      </div>
      <div className="flex h-2/5 min-h-24 flex-none flex-col border-t"><BrowserSteps rows={steps.rows} loading={steps.loading} error={steps.error} onPin={setPin} pinned={pin?.n ?? null} /></div>
    </>
  );
}
