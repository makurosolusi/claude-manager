import { CliError } from "../cli.error.ts";
import { type Config, loadConfigSync } from "../config/config.store.ts";
import {
  activeRecording, appendPart, assertCanStart, deleteAudio, finishRecording, finishStale, fixSegment, isActive, listBriefs, readRecording, secondsOf, setPaused,
  startRecording, sweepStagedParts, updateRecording, type AfterEnd, type FreeBytes, type NextOf,
} from "./notes.rec.store.ts";
import {
  REC_RETRY_EVERY_MS, REC_TRASH_KEEP_MS, type RecActive, type RecBrief, type RecErrorCode, type Recording, type RecordingVerbs, type RecPrice, type RecSource, type RecStateResult, type RecSummary, type RecWhy,
} from "./notes.rec.types.ts";
import { taskLine } from "./notes.rec.lines.ts";
import { GLOBAL_PROJECT, NOTE_TITLE_MAX, type Note } from "./notes.types.ts";

// The recording verbs of the host, and what happens after Stop: text, then the summary into the note (docs/plans/record-to-note.md).
// Everything it needs to go on is in rec.json, so a restarted host picks up every state. One recording is worked on at a time.

export type TextResult = { state: "done" } | { state: "waiting"; why: RecWhy };
export type SummaryResult = { summary: RecSummary; usd: number | null } | { failed: true } | { tooLong: true };

/** What the host lends. Without `writeText` and `writeSummary` a finished recording waits as it is. */
export interface RecSteps {
  /** Fills the segments through saveSegmentText. `signal`: the host is stopping, its answer is not used any more. */
  writeText?: (rec: Recording, signal: AbortSignal) => Promise<TextResult>;
  writeSummary?: (rec: Recording, signal: AbortSignal) => Promise<SummaryResult>;
  /** The provider that would write the text now; null = none has a key. */
  price?: () => Promise<RecPrice | null>;
  /** A recording started or goes on: whatever is being read out stops. */
  onRecording?: () => void;
  /** Test seams. */
  isPrivate?: (project: string) => boolean;
  free?: FreeBytes;
}
/** The note side, from notes.host.ts. */
export interface RecNotes {
  create: (a: { project?: string; title: string; by?: string }) => Note;
  /** Null when the note is in the trash or gone. */
  find: (id: string) => Note | null;
  save: (id: string, patch: { title?: string; body: string }) => void;
  trash: (id: string) => void;
}
export interface RecHostDeps extends RecSteps { notes: RecNotes; log: (line: string) => void; now: () => number; everyMs?: number }

type Handlers = { [V in keyof RecordingVerbs]: (a: RecordingVerbs[V]["args"]) => RecordingVerbs[V]["result"] | Promise<RecordingVerbs[V]["result"]> };
export interface RecHost {
  handlers: Handlers;
  /** State and length by note id, for the note rows. */
  briefs: () => Map<string, RecBrief>;
  /** True while audio comes in (not while paused): spoken replies are quiet then. */
  isRecording: () => boolean;
  /** 409 while the note's recording runs. */
  assertTrashable: (note: string) => void;
  onTrash: (note: string) => void;
  onRestore: (note: string) => void;
  /** One round: staged leftovers, a silent browser, the trash, then the work that is due; resolves when that is done. */
  tick: () => Promise<void>;
  dispose: () => void;
}

export const REC_TICK_MS = 60_000;
/** How often all recordings are compared with the trash (a note file can also be moved outside the app). */
const TRASH_CHECK_MS = 60 * 60_000;
const PRICE_FRESH_MS = 30_000;
const AFTER_END: readonly AfterEnd[] = ["held", "writing", "waiting", "summarising", "ready"];

const refused = (msg: string, code?: RecErrorCode) => new CliError(msg, 1, "conflict", code);
const errText = (err: unknown) => (err instanceof Error ? err.message : String(err));

/**
 * True when notes of `project` (a project key) belong to a private or hidden project, or to a folder below one. A key does not tell `/` from
 * `-`, so `client-x` counts as below a private `client`: held once too often, never sent by mistake.
 */
export function isPrivateProject(project: string, config: Config = loadConfigSync()): boolean {
  if (project === GLOBAL_PROJECT) return false;
  return [...(config.privateProjects ?? []), ...(config.hiddenProjects ?? [])].some((path) => {
    const key = path.replace(/[^a-zA-Z0-9]/g, "-"); // as projectKeyOf, but of the listed folder itself, not of the repo around it
    return project === key || project.startsWith(`${key}-`);
  });
}

const two = (n: number) => String(n).padStart(2, "0");
/** The title until the summary has a better one; made again from `startedAt` to see whether the owner changed it. */
export function recordingTitle(at: Date): string {
  return `Recording ${at.getFullYear()}-${two(at.getMonth() + 1)}-${two(at.getDate())} ${two(at.getHours())}:${two(at.getMinutes())}`;
}

const HEADING = "## Summary";
const oneLine = (s: string) => s.replace(/\s+/g, " ").trim();
const section = (heading: string, lines: string[]) => (lines.length ? `${heading}\n\n${lines.join("\n")}` : "");

/** The markdown of a summary; empty sections other than the first are left out. */
export function summaryBlock(s: RecSummary): string {
  const discussed = s.discussed.map((x) => `- ${oneLine(x)}`);
  return [
    section(HEADING, discussed.length ? discussed : ["No main points were found."]),
    section("## Decisions", s.decisions.map((x) => `- ${oneLine(x)}`)),
    section("## Action items", s.tasks.map((t) => `- [ ] ${oneLine(taskLine(t))}`)),
  ].filter(Boolean).join("\n\n");
}

/** Length and sha256, so the block can be found in a longer text without a marker in the note. */
export const blockHash = (block: string): string => `${block.length}:${new Bun.CryptoHasher("sha256").update(block).digest("hex")}`;

/** Puts `block` in place of the one `hash` describes; when that one is gone or the owner changed it, on top of the text. */
export function placeBlock(body: string, block: string, hash: string | null): string {
  const length = Number(hash?.split(":")[0] ?? 0);
  for (let at = length ? body.indexOf(HEADING) : -1; at >= 0; at = body.indexOf(HEADING, at + 1)) {
    // an empty line or the end must follow, else the owner went on writing in the block
    if (blockHash(body.slice(at, at + length)) === hash && /^(?:\n[ \t]*(?:\n|$)|$)/.test(body.slice(at + length))) return body.slice(0, at) + block + body.slice(at + length);
  }
  return body.trim() ? `${block}\n\n${body}` : `${block}\n`;
}

/** Text and summary so far; null when the price of any of it is unknown. */
function costOf(rec: Recording): number | null {
  const parts = rec.segs.filter((s) => s.text !== null).map((s) => s.usd);
  if (rec.summary.state === "done") parts.push(rec.summary.usd);
  return parts.includes(null) ? null : parts.reduce<number>((sum, usd) => sum + usd!, 0);
}
const hasText = (rec: Recording) => rec.segs.some((s) => s.text);
const bytesOf = (rec: Recording) => rec.segs.reduce((sum, s) => sum + s.bytes, 0);
const stateOf = (rec: Recording): RecStateResult => ({ state: rec.state, ended: rec.ended });

export function startRecordings(d: RecHostDeps): RecHost {
  const upSince = d.now();
  const stop = new AbortController();
  const stopped = () => stop.signal.aborted;
  const onBad = (note: string, err: Error) => d.log(`recordings: ${note} skipped: ${err.message}`);
  const briefs = () => listBriefs(onBad);

  const nextOf: NextOf = (project) => {
    try {
      return (d.isPrivate ?? isPrivateProject)(project) ? "held" : "writing";
    } catch (err) {
      d.log(`recordings: private projects unreadable, waiting for the owner's click: ${errText(err)}`);
      return "held";
    }
  };

  let price: { at: number; value: RecPrice | null } | null = null;
  let pricing: Promise<RecPrice | null> | null = null;
  /** The price; after the first time an old one is given at once while a new one is read. */
  const priceNow = async (): Promise<RecPrice | null> => {
    if (!d.price) return null;
    if (price && d.now() - price.at < PRICE_FRESH_MS) return price.value;
    pricing ??= d.price()
      .catch((err: unknown) => (d.log(`recordings: price unknown: ${errText(err)}`), price?.value ?? null))
      .then((value) => (price = { at: d.now(), value }).value)
      .finally(() => { pricing = null; });
    return price ? price.value : pricing;
  };

  const activeView = (rec: Recording): RecActive => ({
    note: rec.note, project: rec.project, title: d.notes.find(rec.note)?.title ?? recordingTitle(new Date(rec.startedAt)), state: rec.state as RecActive["state"],
    startedAt: rec.startedAt, lastAt: rec.lastAt, seconds: secondsOf(rec), nextSeg: rec.segs.length + 1,
  });

  /** When a recording that waits, or whose step broke, is tried again. */
  const nextTry = new Map<string, number>();
  const later = (note: string) => void nextTry.set(note, d.now() + REC_RETRY_EVERY_MS);

  /** The text step; returns whether there may be more to do for this recording. */
  async function textStep(rec: Recording): Promise<boolean> {
    if (!d.writeText) return false;
    if (rec.state === "waiting") updateRecording(rec.note, ["waiting"], (r) => { r.state = "writing"; r.why = null; });
    const result = await d.writeText(rec, stop.signal).catch((err: unknown): TextResult => {
      d.log(`recordings: writing the text of ${rec.note} failed: ${errText(err)}`);
      return { state: "waiting", why: "retry" };
    });
    if (stopped()) return false;
    const after = updateRecording(rec.note, ["writing"], (r) => {
      const open = r.segs.some((s) => s.state === "new");
      if (open && bytesOf(r) !== bytesOf(rec)) return; // late parts came and it ended again meanwhile: once more, with all of it
      if (result.state === "waiting" || open) {
        r.state = "waiting";
        r.why = result.state === "waiting" ? result.why : "retry";
      } else r.state = hasText(r) ? "summarising" : "ready";
    });
    if (after?.state === "waiting") later(rec.note);
    return after !== null && after.state !== "waiting";
  }

  async function summaryStep(rec: Recording): Promise<void> {
    if (!d.writeSummary) return;
    const result = await d.writeSummary(rec, stop.signal).catch((err: unknown): SummaryResult => {
      d.log(`recordings: writing the summary of ${rec.note} failed: ${errText(err)}`);
      return { failed: true };
    });
    if (stopped()) return;
    const note = d.notes.find(rec.note);
    if (!note) return; // trashed meanwhile: written again when it is back
    /** `sources` only with a new block in the note: after a failure the old one still stands there. */
    const done = (state: "done" | "failed", why: RecWhy | null, usd: number | null, sources?: RecSource[]) => updateRecording(rec.note, ["summarising"], (r) => {
      r.state = "ready";
      r.why = why;
      r.summary = { ...r.summary, state, usd, ...(sources ? { sources } : {}) };
    });
    if (!("summary" in result)) return void done("failed", "tooLong" in result ? "too-long" : null, rec.summary.usd);
    const block = summaryBlock(result.summary);
    // The hash goes first: if the host dies before the note is written, the next summary is put on top instead of beside a lost one.
    if (!updateRecording(rec.note, ["summarising"], (r) => { r.summary.hash = blockHash(block); })) return; // it goes on: a late part came
    try {
      const title = oneLine(result.summary.title).slice(0, NOTE_TITLE_MAX);
      const isOurs = note.title === recordingTitle(new Date(rec.startedAt));
      d.notes.save(rec.note, { body: placeBlock(note.body, block, rec.summary.hash), ...(title && isOurs ? { title } : {}) });
      done("done", null, result.usd, result.summary.sources);
    } catch (err) {
      updateRecording(rec.note, ["summarising"], (r) => { r.summary.hash = rec.summary.hash; });
      done("failed", null, result.usd);
      d.log(`recordings: the summary of ${rec.note} could not be put into the note: ${errText(err)}`);
    }
  }

  async function workOn(note: string): Promise<void> {
    while (!stopped() && d.notes.find(note)) { // a trashed note is left alone until it is back
      const rec = readRecording(note);
      if (rec.state === "summarising") return summaryStep(rec);
      if ((rec.state !== "writing" && rec.state !== "waiting") || !(await textStep(rec))) return;
    }
  }

  let busy = false;
  let again = false;
  let round: Promise<void> = Promise.resolve();
  const DUE: ReadonlySet<string> = new Set(["writing", "waiting", "summarising"]);
  async function workAll(): Promise<void> {
    try {
      while (again && !stopped()) {
        again = false;
        for (const [note, b] of briefs()) {
          if (!DUE.has(b.state) || d.now() < (nextTry.get(note) ?? 0)) continue;
          nextTry.delete(note);
          await workOn(note).catch((err: unknown) => { later(note); d.log(`recordings: ${note} is tried again later: ${errText(err)}`); });
        }
      }
    } catch (err) {
      d.log(`recordings: ${errText(err)}`);
    } finally {
      busy = false; // in the same step as the last look at `again`, so no call falls in between
    }
  }
  /** Does all work that is due, one recording after another; a call while it runs makes it look once more. */
  const work = (): Promise<void> => {
    again = true;
    if (!busy) {
      busy = true;
      round = workAll();
    }
    return round;
  };

  const setTrashed = (note: string, at: string | null) => void updateRecording(note, AFTER_END, (r) => { r.trashedAt = at; });
  let trashChecked = -Infinity;
  /** Notes the trash and the recordings agree about: marked when gone, unmarked when back, and the audio deleted after REC_TRASH_KEEP_MS. */
  function checkTrash(): void {
    if (d.now() - trashChecked < TRASH_CHECK_MS) return;
    trashChecked = d.now();
    for (const [note, b] of briefs()) {
      if (isActive(b.state)) continue;
      try {
        const rec = readRecording(note);
        const live = d.notes.find(note) !== null;
        if (live && rec.trashedAt) setTrashed(note, null);
        else if (!live && !rec.trashedAt) setTrashed(note, new Date(d.now()).toISOString());
        else if (!live && rec.audio === "kept" && d.now() - Date.parse(rec.trashedAt!) >= REC_TRASH_KEEP_MS) d.log(`recordings: ${note} was in the trash for 30 days, ${deleteAudio(note)} bytes of audio deleted`);
      } catch (err) {
        onBad(note, err as Error);
      }
    }
  }

  const tick = async (): Promise<void> => {
    if (stopped()) return;
    try {
      sweepStagedParts(d.now());
      finishStale(nextOf, d.now(), upSince, onBad);
      checkTrash();
    } catch (err) {
      d.log(`recordings: tick failed: ${errText(err)}`);
    }
    await work();
  };
  const timer = setInterval(() => void tick(), d.everyMs ?? REC_TICK_MS);
  timer.unref();

  const changed = (rec: Recording): RecStateResult => {
    if (rec.state === "writing") void work();
    return stateOf(rec);
  };

  function retry(a: RecordingVerbs["notes.rec.retry"]["args"]): RecStateResult {
    if (a?.what !== "text" && a?.what !== "summary") throw new CliError('what must be "text" or "summary"');
    const rec = readRecording(a.note);
    if (isActive(rec.state)) throw refused("Finish the recording first.", "rec-active");
    nextTry.delete(a.note);
    if (a.what === "summary") {
      if (rec.state === "summarising") return (void work(), stateOf(rec));
      if (rec.state !== "ready") throw refused("The text is not finished yet.");
      if (!hasText(rec)) throw refused("There is no text to sum up.");
      const next = updateRecording(a.note, ["ready"], (r) => { r.state = "summarising"; r.why = null; })!;
      return (void work(), stateOf(next));
    }
    const failed = rec.segs.some((s) => s.state === "failed");
    if (rec.state === "summarising" || (rec.state === "ready" && !failed)) return stateOf(rec);
    if (failed && rec.audio === "deleted") throw refused("The audio was deleted, so its text can't be written any more.");
    const next = updateRecording(a.note, ["held", "waiting", "writing", "ready"], (r) => {
      for (const s of r.segs) if (s.state === "failed") { s.state = "new"; s.tries = 0; }
      if (a.overCap === true) r.overCap = true;
      r.state = "writing";
      r.why = null;
    })!;
    return changed(next);
  }

  const handlers: Handlers = {
    "notes.rec.start": (a) => {
      assertCanStart(d.free);
      const at = d.now();
      const note = d.notes.create({ project: a?.project, title: a?.title ?? recordingTitle(new Date(at)), by: a?.by });
      try {
        const rec = startRecording({ note: note.id, project: note.project }, at, d.free);
        d.onRecording?.();
        return activeView(rec);
      } catch (err) {
        d.notes.trash(note.id); // no empty note stays behind
        throw err;
      }
    },
    "notes.rec.part": (a) => {
      const r = appendPart(a, nextOf, d.now(), d.free);
      if (r.ok && !r.repeated && r.state === "writing") void work();
      return r;
    },
    "notes.rec.state": (a) => {
      if (a?.action === "finish") return changed(finishRecording(a.note, nextOf, d.now()));
      if (a?.action !== "pause" && a?.action !== "resume") throw new CliError('action must be "pause", "resume" or "finish"');
      const rec = setPaused(a.note, a.action === "pause", d.now());
      if (rec.state === "recording") d.onRecording?.();
      return stateOf(rec);
    },
    "notes.rec.get": async (a) => {
      const now = await priceNow();
      const recording = readRecording(a?.note);
      return { recording, seconds: secondsOf(recording), bytes: recording.audio === "kept" ? bytesOf(recording) : 0, usd: costOf(recording), price: now };
    },
    "notes.rec.active": async () => {
      const now = await priceNow();
      const rec = activeRecording(onBad);
      return { active: rec && activeView(rec), price: now };
    },
    "notes.rec.retry": retry,
    "notes.rec.fix": (a) => ({ ok: true, n: a?.n, fixed: fixSegment(a?.note, a?.n, a?.text).fixed ?? null }),
    "notes.rec.drop": (a) => ({ ok: true, freed: deleteAudio(a?.note) }),
  };

  void tick(); // what the last host left: text and summaries to write, a trash to check
  return {
    handlers, briefs, tick,
    isRecording: () => [...briefs().values()].some((b) => b.state === "recording"),
    // through the briefs: a recording that can't be read must not keep its note out of the trash
    assertTrashable: (note) => { if (isActive(briefs().get(note)?.state ?? "ready")) throw refused("Finish the recording first.", "rec-active"); },
    onTrash: (note) => { if (briefs().has(note)) setTrashed(note, new Date(d.now()).toISOString()); },
    onRestore: (note) => {
      if (!briefs().has(note)) return;
      setTrashed(note, null);
      void work();
    },
    dispose: () => { clearInterval(timer); stop.abort(); },
  };
}
