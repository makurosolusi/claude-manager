import { useEffect, useRef, useState, type Dispatch, type SetStateAction } from "react";
import { flushSync } from "react-dom";
import { openShortcuts } from "@/components/shortcuts.sheet.tsx";
import { words } from "../../lang/lang.ts";
import { modelLabel } from "./budget.model.ts";
import { fmtInt } from "./format.ts";
import { decide, type Decision, type Deed, type Done, type Handlers, type Picker } from "./workspace.commands.ts";
import { effortLabel, effortWords } from "./workspace.effort.ts";
import type { ChatMeta } from "./workspace.meta.ts";
import { modeLabel } from "./workspace.model.ts";

// Runs the dashboard's own slash commands for the message box: what is typed stays until the command has done its work.

/** Longest side question (QUESTION_MAX in server/side.question.api.ts). */
export const ASIDE_MAX = 2000;

const SAY = words(
  {
    readOnly: "This dashboard is read-only, so this cannot be changed here.", wait: "One moment…", starting: "The chat is still starting. Try again in a moment.",
    model: (name: string) => `Model: ${name}`, mode: (name: string) => `Mode: ${name}`, failed: (name: string, why: string) => `/${name} did not work: ${why}`,
    noPicker: "That choice is not available in this chat.", asideBusy: "A side question is still being answered. Ask again after that.", asideNone: "Start the chat first, then ask on the side.",
    asideLong: (max: string) => `A side question can have ${max} characters at most.`, notSent: "Your message was not sent.", again: "Press Send again to send it anyway.",
  },
  {
    readOnly: "Dashboard ini hanya bisa dibaca, jadi ini tidak bisa diubah di sini.", wait: "Sebentar…", starting: "Chat masih dimulai. Coba lagi sebentar lagi.",
    model: (name) => `Model: ${name}`, mode: (name) => `Mode: ${name}`, failed: (name, why) => `/${name} tidak berhasil: ${why}`,
    noPicker: "Pilihan itu tidak tersedia di chat ini.", asideBusy: "Pertanyaan samping masih dijawab. Tanyakan lagi setelah itu.", asideNone: "Mulai chat dulu, lalu tanya di samping.",
    asideLong: (max) => `Pertanyaan samping paling panjang ${max} karakter.`, notSent: "Pesan Anda tidak terkirim.", again: "Tekan Kirim sekali lagi untuk tetap mengirimnya.",
  },
);

/** The line under the box. `asked`: the text it is about when sending that same text again lets it go. */
export interface CommandNote { tone: "no" | "wait" | "ok"; say: string; asked?: string }

/** What came of a command. `done`: its line leaves the box; `send`: the words that still go from the box; `sent`: they went without it. */
interface Outcome { note: CommandNote | null; done: boolean; send?: string; sent?: boolean }
/** A command at work. `tell`: the box of its chat that is on screen, if one is; `end`: what came of it while none was, for his next visit. */
interface Job { line: string; tell?: (o: Outcome) => void; end?: Outcome }
/** By the draft key of the box, so a box drawn anew takes over from the one he left. */
const jobs = new Map<string, Job>();

interface Input {
  /** Names the box over a visit; without it a command is forgotten with the box. */
  draftKey: string | undefined;
  text: string;
  setText: Dispatch<SetStateAction<string>>;
  meta: ChatMeta;
  can: Handlers;
  readOnly: boolean;
  /** The box can send now; else `blocked` (the chat takes nothing) or `why` (what is in the box) says what is in the way; neither: the chat is starting. */
  canSend: boolean;
  blocked: string | undefined;
  why: string | null;
  /** Sends what stands in the box. */
  send: () => void;
  /** Sends `words` with what is attached while the box is off the screen; false: it was not taken. */
  sendAway: (words: string) => Promise<boolean>;
  /** Takes the text and everything attached out of the box. */
  empty: () => void;
  managerId: string | undefined;
  onAside: ((question: string) => void) | undefined;
  onNewChat: () => void;
  /** Opens a picker of this box; false: it is not there. */
  openPicker: (picker: Picker) => boolean;
  /** Shows the `/` list with every command. */
  showList: () => void;
}

const confirmed = (deed: Deed, value: string | null): string | null =>
  deed === "effort" ? `${effortWords().name}: ${effortLabel(value ?? undefined)}` : deed === "model" ? SAY().model(modelLabel(value ?? undefined)) : deed === "plan" ? SAY().mode(modeLabel("plan")) : null;

export function useCommands(p: Input) {
  const { text, setText, meta, can } = p;
  const [note, setNote] = useState<CommandNote | null>(null);
  /** A command waits for its answer: a second Enter must not run it twice. */
  const job = useRef<Job | null>(null);
  /** The box as last drawn, also once it is off the screen. */
  const last = useRef(p);
  last.current = p;
  /** Words to send once they stand in the box, so they go with what the command just set. */
  const [go, setGo] = useState<string | null>(null);
  useEffect(() => { setNote((n) => (n?.tone === "no" ? null : n)); }, [text]);
  useEffect(() => {
    if (go === null) return;
    setGo(null);
    if (text === go) p.send();
  }, [go]);

  const no = (say: string, asked?: string): false => { setNote({ tone: "no", say, asked }); return false; };
  const did = (): true => { setNote(null); setText(""); return true; };

  /** Shows in this box what came of the command `line`. */
  const settle = (line: string, o: Outcome) => {
    job.current = null;
    setNote(o.note);
    // What he typed while waiting is his.
    if (o.done) setText((cur) => (cur === line ? (o.send ?? "") : cur));
    if (o.send !== undefined) setGo(o.send);
    if (o.sent && last.current.text === line) last.current.empty();
  };
  // Runs again when a hidden page shows, and after the effect above, which would clear the reason.
  useEffect(() => {
    const j = job.current ?? (p.draftKey === undefined ? undefined : jobs.get(p.draftKey));
    if (j?.end) {
      if (p.draftKey !== undefined) jobs.delete(p.draftKey);
      settle(j.line, j.end);
    } else if (j) {
      job.current = j;
      j.tell = (o) => settle(j.line, o);
      setNote({ tone: "wait", say: SAY().wait });
    }
    return () => { if (job.current) job.current.tell = undefined; };
  }, []);

  /** He left before the answer. Pressing Send was his order, so the words go now, to their own chat; waiting for his return would surprise him. */
  const sendAway = async (line: string, o: Outcome & { send: string }): Promise<Outcome> => {
    const { send: words, ...rest } = o;
    const b = last.current;
    if (b.text !== line) return rest;
    const plain = decide(words, b.meta, b.can)?.to ?? "claude";
    if (plain === "claude" && b.canSend && (await b.sendAway(words))) return { ...rest, sent: true };
    return { note: { tone: "no", say: [o.note?.say, SAY().notSent].filter(Boolean).join(". ") }, done: false };
  };

  const run = (d: Extract<Decision, { to: "run" }>): boolean => {
    const t = SAY();
    if (job.current) return false;
    // The mode must not change for words that then cannot go.
    if (d.send !== undefined && !p.canSend) return no(p.blocked ?? p.why ?? t.starting);
    const j: Job = { line: text, tell: (o) => settle(j.line, o) };
    job.current = j;
    if (p.draftKey !== undefined) jobs.set(p.draftKey, j);
    setNote({ tone: "wait", say: t.wait });
    void new Promise<Done>((ok) => ok(can[d.deed]!(d.value)))
      .catch((e: unknown) => ({ ok: false as const, why: t.failed(d.deed, (e as Error).message) }))
      .then(async (r) => {
        const say = r.ok ? [confirmed(d.deed, d.value), r.say].filter(Boolean).join(". ") : r.why;
        const { send } = d;
        const o: Outcome = r.ok ? { note: say ? { tone: "ok", say } : null, done: true, send } : { note: { tone: "no", say }, done: false };
        const end = !j.tell && o.send !== undefined ? await sendAway(j.line, { ...o, send: o.send }) : o;
        if (!j.tell) { j.end = end; return; }
        if (p.draftKey !== undefined) jobs.delete(p.draftKey);
        // At once: words put in the box now must not wait there for his return if he leaves this very moment.
        flushSync(() => j.tell!(end));
      });
    return true;
  };

  const box = (d: Extract<Decision, { to: "box" }>): boolean => {
    const t = SAY();
    switch (d.act) {
      case "clear": did(); p.onNewChat(); return true;
      case "shortcuts": openShortcuts(); return did();
      case "help": did(); p.showList(); return true;
      case "aside":
        if (p.readOnly) return no(t.readOnly);
        if (!p.onAside) return no(p.managerId ? t.asideBusy : t.asideNone);
        if (p.blocked) return no(p.blocked);
        if (d.arg.length > ASIDE_MAX) return no(t.asideLong(fmtInt(ASIDE_MAX)));
        p.onAside(d.arg);
        return did();
    }
  };

  const decision = decide(text, meta, can);
  return {
    note,
    /** He typed: what was said is over, unless a command is still at work. */
    typed: () => setNote((n) => (n?.tone === "wait" ? n : null)),
    /** The box holds a command of ours, so Send works even where a message could not go. */
    own: !!decision && decision.to !== "claude" && (decision.to !== "unknown" || !!decision.ours),
    /** Runs `line` if it is ours: true = done or under way, false = refused and the text stays. Null = a message like any other. */
    take: (line: string = text): boolean | null => {
      const d = line === text ? decision : decide(line, meta, can);
      if (!d) return null;
      switch (d.to) {
        case "claude": return null;
        // A second Send would not get it out either, so none is offered.
        case "unknown": return d.ours && !p.canSend ? no(d.say) : null;
        case "refuse": return no(d.say);
        case "go": location.hash = d.href; return did();
        case "open": return p.readOnly ? no(SAY().readOnly) : p.openPicker(d.picker) ? did() : no(SAY().noPicker);
        case "run": return run(d);
        case "box": return box(d);
      }
    },
    /** A name nobody knows, or words a command of ours does not take: says so once instead of sending. True = it waits for a second Send. */
    asks: (): boolean => {
      if (decision?.to !== "unknown" || note?.asked === text) return false;
      no(`${decision.say} ${SAY().again}`, text);
      return true;
    },
  };
}
