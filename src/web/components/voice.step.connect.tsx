import { useState } from "react";
import { HerePanel } from "@/components/speech.here.tsx";
import { Button } from "@/components/ui/button.tsx";
import { Step } from "@/components/voice.step.tsx";
import { removeSpeechKey, speechError, type SpeechView } from "@/lib/speech.client.ts";
import { hereOf } from "@/lib/speech.here.ts";

// Settings › Voice › This computer: how far its files are, and the old service keys that are still saved.

type OldKeyList = SpeechView["oldKeys"];

/** The keys of the services that are gone: one press removes them all. After it the line says so until the page is opened again. */
export function OldKeys({ keys, disabled, onReload }: { keys: OldKeyList; disabled: boolean; onReload: () => void }) {
  const [state, setState] = useState<"idle" | "busy" | "done">("idle");
  const [error, setError] = useState<string | null>(null);
  if (state === "done") return <p role="status" className="px-4 py-3 text-sm text-muted-foreground">Removed.</p>;
  if (!keys.length) return null;
  const remove = async () => {
    setState("busy"); setError(null);
    const failed: string[] = [];
    for (const k of keys) await removeSpeechKey(k.id).catch((e: unknown) => { failed.push(`${k.name}: ${speechError(e)}`); });
    if (failed.length) { setError(`Couldn't remove ${failed.join(" ")}`); setState("idle"); } else setState("done");
    onReload();
  };
  return (
    <div className="flex flex-col gap-2 px-4 py-3 sm:flex-row sm:items-center sm:justify-between sm:gap-4" data-spot="voice-old-keys">
      <p className="min-w-0 text-sm [overflow-wrap:anywhere] text-muted-foreground">Old keys ({keys.map((k) => k.name).join(", ")}) are still saved. Nothing uses them.
        {error && <span role="alert" className="block text-tone-danger-fg">{error}</span>}</p>
      <Button type="button" variant="outline" className="max-sm:min-h-11 shrink-0" busy={state === "busy" && "tool"} disabled={disabled || state === "busy"} onClick={() => void remove()}>{state === "busy" ? "Removing…" : "Remove"}</Button>
    </div>
  );
}

export function ConnectStep({ view, write, onView, onReload }: { view: SpeechView; write: boolean; onView: (v: SpeechView) => void; onReload: () => void }) {
  const here = hereOf(view);
  return (
    <Step title="This computer" hint="Listens and speaks here. Nothing you say or hear leaves it.">
      {here && <HerePanel p={here} disabled={!write} onView={onView} />}
      <OldKeys keys={view.oldKeys ?? []} disabled={!write} onReload={onReload} />
    </Step>
  );
}
