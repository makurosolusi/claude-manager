// A choice with one picture per option (docs/plans/picture-choices.md). Downloaded only when a choice is on screen.
import { useEffect, useMemo, useRef, useState } from "react";
import { ImageOff, ZoomIn } from "lucide-react";
import { BlobLightbox, enlargeLabel } from "@/components/chat.lightbox.tsx";
import { useNearScreen } from "@/components/chat.preview.tsx";
import { Button, buttonVariants } from "@/components/ui/button.tsx";
import { Input } from "@/components/ui/input.tsx";
import { getSession } from "@/lib/api.write.ts";
import { fetchServed } from "@/lib/chat.paths.lookup.ts";
import { cn } from "@/lib/cn.ts";
import { whyOf } from "@/lib/managers.client.ts";
import { answerQuestions, refreshNeeds, undoAnswers, UNDO_ANSWER_MS, useNeeds } from "@/lib/needs.store.ts";
import { showPickCard } from "@/lib/pick.shown.ts";
import { COULDNT } from "@/lib/workspace.dock.read.ts";
import { words } from "../../lang/lang.ts";
import { isTall, parsePick, type PickLine, type PickOption } from "../../needs/pick.types.ts";
import type { PickState } from "../../needs/needs.types.ts";

/** Longest own answer the host takes. */
const ANSWER_MAX = 1000;
/** The host's undo window has surely passed, so the list is read again and "Change" goes. */
const UNDO_REREAD_MS = UNDO_ANSWER_MS + 500;

const SAY = words(
  {
    recommended: "Recommended", missing: "Picture not available", loading: "Loading…", other: "Something else…", own: (q: string) => `Something else: ${q}`, send: "Send",
    chose: (what: string) => `You chose ${what}`, answered: (answer: string) => `You answered: ${answer}`, closed: "Closed without an answer",
    change: "Change", show: "Show the pictures", hide: "Hide the pictures", sendIt: "send the answer", changeIt: "change it", choose: "Choose",
  },
  {
    recommended: "Disarankan", missing: "Gambar tidak tersedia", loading: "Memuat…", other: "Yang lain…", own: (q) => `Yang lain: ${q}`, send: "Kirim",
    chose: (what) => `Anda memilih ${what}`, answered: (answer) => `Jawaban Anda: ${answer}`, closed: "Ditutup tanpa jawaban",
    change: "Ubah", show: "Tampilkan gambar", hide: "Sembunyikan gambar", sendIt: "mengirim jawaban", changeIt: "mengubahnya", choose: "Pilih",
  },
);

const letter = (i: number) => String.fromCharCode(65 + i);
const same = (a: string | null | undefined, b: string) => a?.trim().toLowerCase() === b.trim().toLowerCase();

/** By the room of the card itself, which is narrow beside panels: one column on a phone. */
const COLUMNS: Record<number, string> = { 2: "@sm:grid-cols-2", 3: "@sm:grid-cols-2 @xl:grid-cols-3", 4: "@sm:grid-cols-2" };
/** Phone screens stand side by side, on a phone too; two keep to two of three columns, not the whole width. */
const TALL_COLUMNS: Record<number, string> = { 2: "grid-cols-2 @lg:grid-cols-3", 3: "grid-cols-2 @lg:grid-cols-3", 4: "grid-cols-2 @xl:grid-cols-4" };
/** One shape, loading or loaded, so nothing below jumps. */
const FRAME = "flex w-full items-center justify-center overflow-hidden rounded-md bg-foreground/[0.04]";

/** By file: the picture, or null when it cannot be shown; absent while it loads. */
type Loaded = Record<string, { url: string; blob: Blob } | null>;

function usePictures(options: readonly PickOption[], wanted: boolean): [Loaded, (file: string) => void] {
  const files = options.map((o) => o.file).join("\n");
  const [loaded, setLoaded] = useState<Loaded>({});
  useEffect(() => {
    if (!wanted) return;
    let live = true;
    const urls: string[] = [];
    for (const file of files.split("\n")) {
      fetchServed(file).then((blob) => {
        if (!live) return;
        const url = URL.createObjectURL(blob);
        urls.push(url);
        setLoaded((l) => ({ ...l, [file]: { url, blob } }));
      }, (err: unknown) => {
        console.warn(`pick: could not load ${file}: ${whyOf(err)}`);
        if (live) setLoaded((l) => ({ ...l, [file]: null }));
      });
    }
    return () => { live = false; urls.forEach((u) => URL.revokeObjectURL(u)); };
  }, [files, wanted]);
  return [loaded, (file) => setLoaded((l) => ({ ...l, [file]: null }))];
}

interface GridProps {
  question: string;
  options: readonly PickOption[];
  recommend?: string;
  busy?: boolean;
  /** Absent: the pictures are only shown. */
  onPick?: (label: string) => void;
}

function Grid({ question, options, recommend, busy, onPick, chosen, loaded, broke }: GridProps & { chosen?: string | null; loaded: Loaded; broke: (file: string) => void }) {
  const [enlarged, setEnlarged] = useState<string | null>(null);
  const blobs = useMemo(() => options.flatMap((o, i) => { const p = loaded[o.file]; return p ? [{ key: o.file, blob: p.blob, label: `${letter(i)} · ${o.label}` }] : []; }), [loaded, options]);
  const tall = options.every((o) => isTall(o.file));
  return (
    <>
      <div role="group" aria-label={question} className={cn("grid grid-cols-1 items-start gap-2", (tall ? TALL_COLUMNS : COLUMNS)[options.length])}>
        {options.map((o, i) => {
          const p = loaded[o.file];
          const name = `${letter(i)} · ${o.label}`;
          const tile = cn("flex w-full min-w-0 flex-col gap-1 rounded-lg p-1 text-left", same(chosen, o.label) ? "bg-foreground/10" : "bg-foreground/[0.04]");
          const body = (
            <>
              <span className={cn(FRAME, tall ? "aspect-[9/16]" : "aspect-[4/3]")}>
                {p ? <img src={p.url} alt={onPick ? "" : name} onError={() => broke(o.file)} className="max-h-full max-w-full object-contain" />
                  : <span className="flex flex-col items-center gap-1 px-2 text-center text-xs text-muted-foreground">{p === null && <ImageOff aria-hidden className="size-5" />}{p === null ? SAY().missing : SAY().loading}</span>}
              </span>
              <span className="flex flex-wrap items-center gap-1 px-1 pb-0.5 text-sm [overflow-wrap:anywhere]">
                <span className="min-w-0">
                  <span className="font-medium">{name}</span>
                  {same(recommend, o.label) && <span className="text-xs text-muted-foreground"> · {SAY().recommended}</span>}
                </span>
                {/* Only says that the tile picks: part of its button, not of its name. */}
                {onPick && <span aria-hidden="true" className={cn(buttonVariants({ size: "xs", variant: "outline" }), "ml-auto group-hover:bg-accent group-focus-visible:bg-accent dark:group-hover:bg-input/50 dark:group-focus-visible:bg-input/50 max-sm:min-h-9 max-sm:w-full")}>{SAY().choose}</span>}
              </span>
            </>
          );
          return (
            <div key={o.file} className="relative min-w-0">
              {onPick ? <button type="button" disabled={busy} onClick={() => onPick(o.label)} className={cn(tile, "group cursor-pointer hover:bg-foreground/10 focus-ring disabled:cursor-default disabled:opacity-60")}>{body}</button>
                : <div className={tile}>{body}</div>}
              {/* Beside the pick button, never inside it: looking closer must not choose. */}
              {p && (
                <Button type="button" variant="secondary" size="icon-sm" aria-label={enlargeLabel(name)} className="absolute top-2 right-2 max-sm:size-11"
                  onClick={(e) => { e.currentTarget.focus(); setEnlarged(o.file); }}><ZoomIn aria-hidden className="size-4" /></Button>
              )}
            </div>
          );
        })}
      </div>
      {enlarged !== null && <BlobLightbox pictures={blobs} start={enlarged} onClose={() => setEnlarged(null)} />}
    </>
  );
}

/** The pictures alone, for a "Needs you" row, which has its own title and actions. */
export function PickGrid(props: GridProps) {
  const [ref, near] = useNearScreen<HTMLDivElement>();
  const [loaded, broke] = usePictures(props.options, near);
  return <div ref={ref} className="@container w-full min-w-0 max-w-3xl"><Grid {...props} loaded={loaded} broke={broke} /></div>;
}

/** His own words as the answer. */
function Other({ question, busy, onSend }: { question: string; busy: boolean; onSend: (answer: string) => void }) {
  const [text, setText] = useState("");
  return (
    <form className="flex min-w-0 items-center gap-1.5" onSubmit={(e) => { e.preventDefault(); if (text.trim()) onSend(text.trim()); }}>
      <Input aria-label={SAY().own(question)} value={text} maxLength={ANSWER_MAX} placeholder={SAY().other} disabled={busy} className="h-8 flex-1 px-2 text-sm max-sm:h-11" onChange={(e) => setText(e.target.value)} />
      <Button type="submit" size="sm" variant="outline" className="max-sm:h-11" disabled={busy || !text.trim()}>{SAY().send}</Button>
    </form>
  );
}

function Card({ pick }: { pick: PickLine }) {
  const state: PickState | undefined = useNeeds().view?.picks?.find((p) => p.id === pick.cmPick);
  const [ref, near] = useNearScreen<HTMLElement>();
  const [loaded, broke] = usePictures(pick.options, near);
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const line = useRef<HTMLParagraphElement>(null);
  /** He picked here, so the focus follows to the folded line; a reload moves nothing. */
  const picked = useRef(false);
  const settled = !!state && state.state !== "open";
  const at = pick.options.findIndex((o) => same(state?.answer, o.label));
  const chosen = pick.options[at];
  // An id the list does not know (an older host, a very old choice) can't be answered from here.
  const canAnswer = !!state && getSession()?.token !== null;

  useEffect(() => { if (settled && picked.current) { picked.current = false; line.current?.focus(); } }, [settled]);
  useEffect(() => showPickCard(pick.cmPick, ref.current!), [pick.cmPick]);
  useEffect(() => {
    if (!state?.undoable) return;
    const timer = setTimeout(() => void refreshNeeds(), UNDO_REREAD_MS);
    return () => clearTimeout(timer);
  }, [state?.undoable]);

  const run = async (what: string, write: () => Promise<unknown>) => {
    setBusy(true);
    setError(null);
    try {
      await write();
      await refreshNeeds();
    } catch (e) {
      picked.current = false;
      setError(COULDNT()(what, whyOf(e)));
    } finally {
      setBusy(false);
    }
  };
  const send = (answer: string) => { picked.current = true; void run(SAY().sendIt, () => answerQuestions([{ id: pick.cmPick, answer }])); };
  const change = () => { setOpen(false); void run(SAY().changeIt, () => undoAnswers([pick.cmPick])); };
  const thumb = chosen && loaded[chosen.file];

  return (
    // Takes the focus from its "Needs you" row. While it is open, ScrollPane keeps its arrow off it (`data-pick-open`).
    <figure ref={ref} tabIndex={-1} data-pick-open={!settled || undefined} aria-label={pick.question} className="@container flex w-full min-w-0 max-w-3xl flex-col gap-2 rounded-xl bg-foreground/[0.04] p-2 outline-none focus:bg-foreground/[0.08]">
      <figcaption className="text-sm font-medium [overflow-wrap:anywhere]">{pick.question}</figcaption>
      {settled && (
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          {chosen && <span className="flex h-10 w-14 shrink-0 items-center justify-center overflow-hidden rounded-md bg-foreground/[0.04]">{thumb ? <img src={thumb.url} alt="" className="max-h-full max-w-full object-contain" /> : thumb === null && <ImageOff aria-hidden className="size-4 text-muted-foreground" />}</span>}
          {/* Only a place for the focus after a pick, not a control: no ring. */}
          <p ref={line} role="status" tabIndex={-1} title={chosen?.label} className="min-w-0 flex-1 text-sm outline-none [overflow-wrap:anywhere]">
            {state.state === "closed" ? SAY().closed : chosen ? SAY().chose(`${letter(at)} · ${chosen.label}`) : SAY().answered(state.answer ?? "")}
          </p>
          <Button type="button" size="sm" variant="ghost" className="max-sm:h-11" aria-expanded={open} onClick={() => setOpen((o) => !o)}>{open ? SAY().hide : SAY().show}</Button>
          {state.undoable && canAnswer && <Button type="button" size="sm" variant="outline" className="max-sm:h-11" disabled={busy} onClick={change}>{SAY().change}</Button>}
        </div>
      )}
      {(!settled || open) && <Grid question={pick.question} options={pick.options} recommend={pick.recommend} busy={busy} chosen={state?.answer} onPick={canAnswer && !settled ? send : undefined} loaded={loaded} broke={broke} />}
      {canAnswer && !settled && <Other question={pick.question} busy={busy} onSend={send} />}
      {error && <p role="alert" className="text-xs text-tone-danger-fg">{error}</p>}
    </figure>
  );
}

/** The card under a chat's `owner_question` step; a line that is no choice after all stays text. */
export function PickCard({ raw }: { raw: string }) {
  const pick = useMemo(() => parsePick(raw), [raw]);
  return pick ? <Card pick={pick} /> : <p className="text-xs whitespace-pre-wrap [overflow-wrap:anywhere] text-muted-foreground">{raw}</p>;
}
