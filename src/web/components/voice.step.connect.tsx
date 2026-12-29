import { useId, useRef, useState, type KeyboardEvent } from "react";
import { Download, type LucideIcon } from "lucide-react";
import { ActMark } from "@/components/act.mark.tsx";
import { HerePanel } from "@/components/speech.here.tsx";
import { ProviderPanel, TONE_ICON } from "@/components/speech.providers.tsx";
import { Button } from "@/components/ui/button.tsx";
import { Step, useReveal } from "@/components/voice.step.tsx";
import { TONE_CLASSES } from "@/lib/color.tokens.ts";
import { cn } from "@/lib/cn.ts";
import { SELECTED_FILL } from "@/lib/selected.style.ts";
import { healthWords, inOrder, removeSpeechKey, speechError, type ProviderView, type SpeechProviderId, type SpeechView } from "@/lib/speech.client.ts";
import { usableIn } from "@/lib/speech.gallery.ts";
import { filesOf, firstOf, gotWords, HERE, hereDoes, hereOf } from "@/lib/speech.here.ts";
import { START_PROVIDER } from "@/lib/voice.abilities.ts";

// Settings › Voice › step 1: this computer first, then a tab per provider with its state. Every panel stays in the page (hidden), so a link to a
// key or an address inside one opens its tab.

/** A provider's state in the few words a tab has room for. */
export function tabWords(p: ProviderView, now: number, checking: boolean, /** A key is only an extra. */ extra = false, /** It is asked first now, for listening or speaking. */ used = false): { tone: ReturnType<typeof healthWords>["tone"]; text: string; icon?: LucideIcon } {
  const w = healthWords(p, now, checking);
  const inUse = { tone: "success", text: "In use" } as const;
  const files = p.id === HERE && p.status === "ready" ? filesOf(p) : null;
  if (files) {
    switch (files.state) {
      case "ready": return used ? inUse : { tone: "success", text: "Ready" };
      case "fetching": return { tone: "info", text: gotWords(files) };
      case "missing": return { tone: "neutral", text: "Comes by itself", icon: Download };
      case "failed": return { tone: "warning", text: "Not here yet" };
    }
  }
  // Custom has no built-in address: a saved key is not the thing that is missing.
  if (p.id === "server" && p.address && !p.address.baseUrl && !p.address.problem) return { tone: "neutral", text: extra && p.status === "needs-key" ? "Optional" : "Not set up" };
  if (p.address?.problem && p.status !== "needs-key") return { tone: "warning", text: "Fix address" };
  // A trouble (warning, danger) and a check in progress keep their own words.
  if (used && p.status === "ready" && (w.tone === "success" || w.tone === "neutral")) return inUse;
  return { tone: w.tone, text: p.status === "needs-key" ? (extra ? "Optional" : "No key") : p.status === "limit" ? "At its limit" : w.badge };
}

/** The tab open at first: the first provider that needs a look, else the first one with a key, else the one to start with. */
export function firstTab(view: SpeechView): SpeechProviderId {
  const list = inOrder(view.providers);
  return (list.find((p) => p.status === "refused" || (p.keySaved && p.address?.problem)) ?? list.find((p) => usableIn(view, p.id)))?.id ?? START_PROVIDER;
}

/** The old key of a provider that is gone: unused, and the owner may remove it. */
function RetiredKey({ retired, disabled, onReload }: { retired: NonNullable<SpeechView["retired"]>; disabled: boolean; onReload: () => void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const remove = () => {
    setBusy(true); setError(null);
    removeSpeechKey(retired.id).then(onReload, (e: unknown) => setError(speechError(e))).finally(() => setBusy(false));
  };
  return (
    <div className="flex flex-col gap-2 px-4 py-3 sm:flex-row sm:items-center sm:justify-between" data-spot="voice-retired">
      <p className="min-w-0 text-sm text-muted-foreground">Your old {retired.name} key is still saved here. Nothing uses it any more.
        {error && <span role="alert" className="block text-tone-danger-fg">{error}</span>}</p>
      <Button type="button" variant="outline" className="max-sm:min-h-11 shrink-0" busy={busy && "tool"} disabled={disabled || busy} onClick={remove}>{busy ? "Removing…" : `Remove the ${retired.name} key`}</Button>
    </div>
  );
}

export function ConnectStep({ view, write, checking, now, onView, onReload }: {
  view: SpeechView; write: boolean; checking: boolean; now: number;
  onView: (v: SpeechView) => void; onReload: () => void;
}) {
  const base = useId();
  const box = useRef<HTMLDivElement>(null);
  const [tab, setTab] = useState<SpeechProviderId>(() => firstTab(view));
  const list = inOrder(view.providers);
  useReveal(box, (target) => {
    const at = target.closest<HTMLElement>("[data-provider]")?.dataset.provider;
    const p = list.find((x) => x.id === at);
    if (p) setTab(p.id);
  });
  const onKey = (e: KeyboardEvent) => {
    const step = e.key === "ArrowRight" ? 1 : e.key === "ArrowLeft" ? -1 : 0;
    if (!step) return;
    e.preventDefault();
    const next = list[(list.findIndex((p) => p.id === tab) + step + list.length) % list.length]!;
    setTab(next.id);
    document.getElementById(`${base}-tab-${next.id}`)?.focus();
  };
  const here = !!hereOf(view);
  const extra = hereDoes(view);
  return (
    <Step n={1} title={here ? "Who listens and speaks" : "Connect a provider"}
      hint={here ? (extra ? "This computer does both, free and without a key. A service is optional." : "This computer speaks, free and without a key. For listening in your language, add a service.")
        : "A provider is the service that turns your voice into text and reads answers aloud. One is enough to start."}>
      <div ref={box} className="flex flex-col">
        <div role="tablist" aria-label="Providers" className={cn("grid border-b", here ? "grid-cols-2 sm:grid-cols-4" : "grid-cols-3")} onKeyDown={onKey}>
          {list.map((p) => {
            const w = tabWords(p, now, checking, extra, firstOf(view, "listen") === p.id || firstOf(view, "speak") === p.id);
            const Icon = w.icon ?? TONE_ICON[w.tone];
            const on = p.id === tab;
            return (
              <button key={p.id} id={`${base}-tab-${p.id}`} type="button" role="tab" aria-selected={on} aria-controls={`${base}-panel-${p.id}`} tabIndex={on ? 0 : -1} onClick={() => setTab(p.id)}
                className={cn("flex min-h-14 min-w-0 flex-col items-center justify-center gap-0.5 rounded-t-md px-1 py-2 transition-colors focus-ring-inset sm:items-start sm:px-4",
                  on ? SELECTED_FILL : "hover:bg-muted/50")}>
                <span className={cn("max-w-full truncate text-sm", on ? "font-semibold" : "font-medium text-muted-foreground")}>{p.name}</span>
                <span className={cn("flex max-w-full items-center gap-1 text-xs", w.tone === "neutral" || w.tone === "info" ? "text-muted-foreground" : TONE_CLASSES[w.tone].text)}>
                  {w.tone === "info" ? <ActMark act="look" size={12} className="text-current" /> : <Icon aria-hidden className="size-3 shrink-0" />}<span className="truncate">{w.text}</span>
                </span>
              </button>
            );
          })}
        </div>
        {list.map((p) => (
          <div key={p.id} id={`${base}-panel-${p.id}`} role="tabpanel" aria-labelledby={`${base}-tab-${p.id}`} hidden={p.id !== tab} data-provider={p.id} data-spot={`speech-${p.id}`}>
            {p.id === HERE ? <HerePanel p={p} view={view} now={now} disabled={!write} checking={checking} onView={onView} onReload={onReload} />
              : <ProviderPanel p={p} view={view} now={now} disabled={!write} checking={checking} onView={onView} onReload={onReload} />}
          </div>
        ))}
      </div>
      {view.retired && <RetiredKey retired={view.retired} disabled={!write} onReload={onReload} />}
    </Step>
  );
}
