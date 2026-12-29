import { useRef, useState } from "react";
import licences from "../../speech/speech.licences.txt" with { type: "text" };
import { ChevronDown, CircleCheck, Download, PlugZap, RefreshCw, TriangleAlert } from "lucide-react";
import { ActMark } from "@/components/act.mark.tsx";
import { LineMark } from "@/components/settings.mark.tsx";
import { HINT, TestResult } from "@/components/speech.providers.tsx";
import { Button } from "@/components/ui/button.tsx";
import { focusSpot } from "@/components/voice.abilities.tsx";
import { resetLiveOptions } from "@/lib/live.options.ts";
import { resetLiveWords } from "@/lib/live.words.ts";
import { healthWords, orderOf, ROLE_ING, ROLE_WORDS, speechError, testProvider, type ProviderTest, type ProviderView, type SpeechProviderId, type SpeechRole, type SpeechView } from "@/lib/speech.client.ts";
import { usableIn } from "@/lib/speech.gallery.ts";
import { filesLine, firstOf, heardLanguages, HERE, mb, notYet, postSpeechFiles } from "@/lib/speech.here.ts";
import { putChoice } from "@/lib/speech.models.client.ts";
import { LISTEN_KEY_SPOT } from "@/lib/voice.abilities.ts";

// Settings › Voice › step 1 › This computer: how far its files are, making it the first choice in one press (and back), a test,
// and whose voices these are. It has no key and no address.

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

/** What stands before "Use this computer": the first choice of each role (null = Automatic). Who writes the live words follows from it. */
export interface Before { primary: Partial<Record<SpeechRole, SpeechProviderId | null>> }
export function beforeHere(p: ProviderView, view: SpeechView): Before {
  return { primary: Object.fromEntries(p.can.map((r) => [r, view.choice?.[r].primary ?? null])) };
}

const ings = (roles: readonly SpeechRole[]) => roles.map((r) => ROLE_ING[r]).join(" and ");

/** "In use for …", and until when for a role this computer has only because the saved first choice can't take it now. */
function inUseWords(view: SpeechView, roles: readonly SpeechRole[]): string {
  const standIns = roles.flatMap((role) => {
    const p = view.providers.find((x) => x.id === view.choice?.[role].primary);
    if (!p || p.id === HERE || !p.can.includes(role)) return [];
    const why = !p.keySaved && p.status === "needs-key" ? "key" as const : p.status === "down" ? "down" as const : null;
    return why ? [{ role, name: p.name, why }] : [];
  });
  const clauses = (["key", "down"] as const).flatMap((why) => {
    const of = standIns.filter((s) => s.why === why);
    const names = [...new Set(of.map((s) => s.name))];
    const many = names.length > 1;
    const until = why === "key" ? `until ${names.join(" and ")} ${many ? "have their keys" : "has its key"}` : `while ${names.join(" and ")} ${many ? "do" : "does"} not answer`;
    return of.length ? [{ roles: of.map((s) => s.role), until }] : [];
  });
  const own = roles.filter((r) => !standIns.some((s) => s.role === r));
  const [lead, ...rest] = own.length ? [{ roles: own, until: "" }, ...clauses] : clauses;
  if (!lead) return "";
  const more = rest.map((c) => { const too = ings(c.roles); return ` ${too.charAt(0).toUpperCase()}${too.slice(1)} too, ${c.until}.`; });
  return `In use for ${ings(lead.roles)}${lead.until && ` ${lead.until}`}.${more.join("")}`;
}

/** Which other service is asked first now, for one role or both; with a second sentence when this computer is next for all of them. */
function elsewhereWords(view: SpeechView): string {
  const there = ROWS.flatMap(({ role }) => {
    const p = view.providers.find((x) => x.id === firstOf(view, role));
    return p && p.id !== HERE && p.status === "ready" ? [{ role, p }] : [];
  });
  const [one, two] = there;
  if (!one) return "";
  const lead = !two ? `${one.p.name} ${ROLE_WORDS[one.role].toLowerCase()} now.`
    : one.p.id === two.p.id ? `${one.p.name} is in use now.` : `${one.p.name} listens and ${two.p.name} speaks now.`;
  const next = (role: SpeechRole) => orderOf(view, role).filter((id) => usableIn(view, id) && view.providers.find((x) => x.id === id)?.status !== "refused")[1];
  const backed = there.every(({ role }) => next(role) === HERE && notYet(view, role) === "");
  return backed ? `${lead} This computer steps in if it fails.` : lead;
}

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
  const wants = able && (files?.state === "missing" || files?.state === "failed");
  return (
    <div className="flex flex-col gap-2 rounded-md bg-foreground/[0.04] px-3 py-3 sm:flex-row sm:items-center sm:justify-between sm:gap-4" data-files={row.role}>
      <div className="flex min-w-0 flex-1 flex-col gap-1">
        <p className="text-sm font-medium text-foreground">{row.title} <span className="font-normal text-muted-foreground">· {row.model}</span></p>
        {!able ? <p className="text-sm text-muted-foreground">Not in your language. It hears {heardLanguages()}.</p>
          : files && (
            <p role="status" className={`text-sm tabular-nums [overflow-wrap:anywhere] ${files.state === "failed" ? "text-tone-warning-fg" : "text-muted-foreground"}`}>
              {files.state === "ready" && <CircleCheck aria-hidden className="mr-1 inline size-3.5 shrink-0 align-[-2px] text-tone-success-fg" />}
              {files.state === "failed" && <LineMark icon={TriangleAlert} />}{filesLine(files, row.role)}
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
        <Button type="button" variant="outline" className={`${TAP} shrink-0`} busy={busy && "web"} disabled={disabled || busy} aria-label={files.state === "failed" ? `Try again: ${ROLE_ING[row.role]}` : `Get it now: ${ROLE_ING[row.role]}`} onClick={get}>
          {!busy && (files.state === "failed" ? <RefreshCw aria-hidden /> : <Download aria-hidden />)}{files.state === "failed" ? "Try again" : "Get it now"}
        </Button>
      )}
      {!able && row.role === "listen" && <Button type="button" variant="outline" className={`${TAP} shrink-0`} onClick={() => void focusSpot(LISTEN_KEY_SPOT)}>Add a key that listens</Button>}
    </div>
  );
}

export interface HerePanelProps {
  p: ProviderView; view: SpeechView; now: number; disabled: boolean; checking: boolean;
  onView: (v: SpeechView) => void; onReload: () => void;
}
export function HerePanel({ p, view, now, disabled, checking, onView, onReload }: HerePanelProps) {
  const [busy, setBusy] = useState<"use" | "undo" | "test" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<ProviderTest | null>(null);
  /** Kept from the first press, so a half-done switch pressed again still goes back to what was there. */
  const before = useRef<Before | null>(null);
  const [switched, setSwitched] = useState(false);
  const w = healthWords(p, now, checking);
  const first = p.can.filter((r) => firstOf(view, r) === HERE);
  // Nothing left to switch: it goes first and no other service is the saved choice (one without a key is skipped, not replaced).
  const all = p.can.length > 0 && first.length === p.can.length && p.can.every((r) => (view.choice?.[r].primary ?? HERE) === HERE);
  // In use only once its files are here; until then it is only the first choice.
  const inUse = first.filter((r) => notYet(view, r) === "");
  const chosen = first.filter((r) => notYet(view, r) !== "");
  const off = disabled || busy !== null;
  const elsewhere = elsewhereWords(view);

  /** Writes who goes first, then shows the outcome once, also when a write in the middle failed. */
  const write = async (what: "use" | "undo") => {
    setBusy(what); setError(null); setResult(null); setSwitched(false);
    let seen: SpeechView | null = null;
    try {
      const was = beforeHere(p, view);
      if (what === "use" && (switched || !before.current)) before.current = was; // an older, finished switch is no longer what to go back to
      const back = before.current ?? was;
      for (const role of p.can) {
        const primary = what === "undo" ? back.primary[role] ?? null : HERE;
        if (primary !== was.primary[role]) seen = await putChoice({ role, primary });
      }
      if (what === "use") setSwitched(true); else before.current = null;
    } catch (e) {
      setError(`Couldn't switch everything. ${speechError(e)}`);
    } finally {
      resetLiveOptions(); resetLiveWords(); // who writes the live words changes with who listens, also after half a switch
      if (seen) onView(seen); else onReload();
      setBusy(null);
    }
  };
  const test = async () => {
    setBusy("test"); setError(null); setResult(null);
    try { setResult(await testProvider(HERE)); onReload(); } catch (e) { setError(speechError(e)); } finally { setBusy(null); }
  };
  const undo = (switched || busy === "undo") && all;
  return (
    <div className="flex min-w-0 flex-col gap-5 px-4 py-4">
      <div className="flex flex-col gap-1">
        <p className="min-w-0 text-sm text-foreground">{HINT[p.id]}</p>
        {w.line && <p role="status" className={`break-words text-sm ${w.tone === "warning" || w.tone === "danger" ? "text-tone-warning-fg" : "text-muted-foreground"}`}>{w.line}</p>}
      </div>
      <div className="flex flex-col gap-2">{ROWS.map((row) => <FilesRow key={row.role} row={row} p={p} disabled={disabled} onView={onView} />)}</div>
      <div className="flex flex-col gap-3" aria-live="polite">
        {(undo || inUse.length > 0) && (
          <p className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm font-medium text-foreground" data-here-use>
            <span className="flex items-center gap-1.5"><CircleCheck aria-hidden className="size-4 shrink-0 text-tone-success-fg" />{undo ? `From now on only this computer is used for ${ings(first)}.` : inUseWords(view, inUse)}</span>
            {undo && <Button type="button" variant="outline" size="sm" className={TAP} busy={busy === "undo" && "write"} disabled={off} onClick={() => void write("undo")}>Undo</Button>}
          </p>
        )}
        {elsewhere && <p className="break-words text-sm font-medium text-foreground" data-here-elsewhere>{elsewhere}</p>}
        {!undo && chosen.length > 0 && <p className="text-sm text-muted-foreground">First choice for {ings(chosen)}.</p>}
        <div className="flex flex-col gap-2 sm:flex-row">
          {p.can.length > 0 && !all && <Button type="button" className={TAP} busy={busy === "use" && "write"} disabled={off} onClick={() => void write("use")}>Use this computer</Button>}
          <Button type="button" variant="outline" className={TAP} disabled={off} onClick={() => void test()}>
            {busy === "test" ? <ActMark act="web" className="text-current" /> : <PlugZap aria-hidden />}{busy === "test" ? "Testing…" : "Test"}
          </Button>
        </div>
        {error && <p role="alert" className="text-sm [overflow-wrap:anywhere] text-tone-danger-fg"><LineMark icon={TriangleAlert} />{error}</p>}
        {result && <TestResult p={p} result={result} />}
      </div>
      <details className="group/about">
        <summary className="flex min-h-11 w-fit cursor-pointer list-none items-center gap-1.5 text-sm text-foreground focus-ring sm:min-h-8 [&::-webkit-details-marker]:hidden">About these voices
          <ChevronDown aria-hidden className="size-4 text-muted-foreground motion-safe:transition-transform group-open/about:rotate-180" /></summary>
        <div className="flex flex-col gap-2 pt-2 text-sm text-muted-foreground">
          <p>What these voices hear and read aloud stays on this computer.</p>
          <ul className="flex flex-col gap-1.5">
            {ABOUT.map((a) => <li key={a.name} className="[overflow-wrap:anywhere]"><a href={a.href} target="_blank" rel="noreferrer" className="text-primary underline underline-offset-4 focus-ring">{a.name}</a> {a.terms}</li>)}
          </ul>
          <button type="button" onClick={openLicences} className="flex min-h-11 w-fit cursor-pointer items-center text-primary underline underline-offset-4 focus-ring sm:min-h-8">Licences</button>
        </div>
      </details>
    </div>
  );
}
