import { useState } from "react";
import licences from "../../speech/speech.licences.txt" with { type: "text" };
import { ChevronDown, CircleCheck, Download, RefreshCw } from "lucide-react";
import { Button } from "@/components/ui/button.tsx";
import { speechError, type ProviderView, type SpeechRole, type SpeechView } from "@/lib/speech.client.ts";
import { filesLine, heardLanguages, mb, postSpeechFiles } from "@/lib/speech.here.ts";

// Settings › Voice › This computer: how far its files are, and whose voices these are.

const TAP = "max-sm:min-h-11";
const ROWS: readonly { role: SpeechRole; title: string; model: string }[] = [{ role: "listen", title: "Listening", model: "TinyASR" }, { role: "speak", title: "Speaking", model: "Supertonic 3" }];
/** The licence texts of the code that ships with the page, in a tab of their own. */
const openLicences = (): void => { window.open(URL.createObjectURL(new Blob([licences], { type: "text/plain;charset=utf-8" })), "_blank"); };

const ABOUT: readonly { name: string; href: string; terms: string }[] = [
  { name: "TinyASR", href: "https://github.com/dkaraush/tinyasr", terms: "listens. GPL-3.0-or-later; fetched and run as a separate program." },
  { name: "Supertonic 3", href: "https://github.com/supertone-inc/supertonic", terms: "speaks. OpenRAIL-M: free, also for work. Not for deceiving people or imitating someone without their yes." },
  { name: "sherpa-onnx", href: "https://github.com/k2-fsa/sherpa-onnx", terms: "runs the voices. Apache-2.0." },
  { name: "mediabunny", href: "https://mediabunny.dev/", terms: "reads recordings. MPL-2.0." },
  { name: "opus-decoder", href: "https://github.com/eshaz/wasm-audio-decoders/tree/main/src/opus-decoder", terms: "reads recordings. MIT." },
];

/** One role: its model, how far its files are, and the button that gets them. */
function FilesRow({ row, p, disabled, onView }: { row: (typeof ROWS)[number]; p: ProviderView; disabled: boolean; onView: (v: SpeechView) => void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const files = p.files?.[row.role];
  const able = p.can.includes(row.role);
  const get = () => {
    setBusy(true); setError(null);
    postSpeechFiles(row.role).then(onView, (e: unknown) => setError(speechError(e))).finally(() => setBusy(false));
  };
  const failed = files?.state === "failed";
  const wants = able && (files?.state === "missing" || failed);
  return (
    <div className="flex flex-col gap-2 rounded-md bg-foreground/[0.04] px-3 py-3 sm:flex-row sm:items-center sm:justify-between sm:gap-4" data-files={row.role}>
      <div className="flex min-w-0 flex-1 flex-col gap-1">
        <p className="text-sm font-medium text-foreground">{row.title} <span className="font-normal text-muted-foreground">· {row.model}</span></p>
        {!able ? <p className="text-sm text-muted-foreground">Not in your language yet.{row.role === "listen" && ` It hears ${heardLanguages()}.`}</p>
          : files && (
            <p role="status" className="text-sm tabular-nums [overflow-wrap:anywhere] text-muted-foreground">
              {files.state === "ready" && <CircleCheck aria-hidden className="mr-1 inline size-3.5 shrink-0 align-[-2px] text-tone-success-fg" />}{filesLine(files, row.role)}
            </p>
          )}
        {/* With nothing here yet there is nothing to measure: the moving style of the update card. */}
        {able && files?.state === "fetching" && (
          <div role="progressbar" aria-valuemin={0} aria-valuemax={mb(files.total)} aria-valuenow={files.done ? mb(files.done) : undefined} aria-label={`${row.title} files`} className="h-2 overflow-hidden rounded-full bg-muted">
            <div className={files.done ? "h-full bg-primary" : "h-full w-1/3 bg-primary motion-safe:animate-pulse"} style={files.done ? { width: `${Math.min(100, Math.round((files.done / files.total) * 100))}%` } : undefined} />
          </div>
        )}
        {error && <p role="alert" className="text-sm [overflow-wrap:anywhere] text-tone-danger-fg">{error}</p>}
      </div>
      {wants && (
        <Button type="button" variant="outline" className={`${TAP} shrink-0`} busy={busy && "web"} disabled={disabled || busy} aria-label={`${failed ? "Try again" : "Get it now"}: ${row.title.toLowerCase()}`} onClick={get}>
          {!busy && (failed ? <RefreshCw aria-hidden /> : <Download aria-hidden />)}{failed ? "Try again" : "Get it now"}
        </Button>
      )}
    </div>
  );
}

export function HerePanel({ p, disabled, onView }: { p: ProviderView; disabled: boolean; onView: (v: SpeechView) => void }) {
  return (
    <div className="flex min-w-0 flex-col gap-3 px-4 py-4">
      <div className="flex flex-col gap-2">{ROWS.map((row) => <FilesRow key={row.role} row={row} p={p} disabled={disabled} onView={onView} />)}</div>
      <details className="group/about">
        <summary className="flex min-h-11 w-fit cursor-pointer list-none items-center gap-1.5 text-sm text-foreground focus-ring sm:min-h-8 [&::-webkit-details-marker]:hidden">About these voices
          <ChevronDown aria-hidden className="size-4 text-muted-foreground motion-safe:transition-transform group-open/about:rotate-180" /></summary>
        <div className="flex flex-col gap-2 pt-2 text-sm text-muted-foreground">
          <ul className="flex flex-col gap-1.5">
            {ABOUT.map((a) => <li key={a.name} className="[overflow-wrap:anywhere]"><a href={a.href} target="_blank" rel="noreferrer" className="text-primary underline underline-offset-4 focus-ring">{a.name}</a> {a.terms}</li>)}
          </ul>
          <button type="button" onClick={openLicences} className="flex min-h-11 w-fit cursor-pointer items-center text-primary underline underline-offset-4 focus-ring sm:min-h-8">Licences</button>
        </div>
      </details>
    </div>
  );
}
