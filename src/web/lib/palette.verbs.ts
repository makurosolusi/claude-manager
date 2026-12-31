import { useEffect, useState } from "react";
import { AlarmClock, Bell, Moon, Play, Send, StickyNote, Sun } from "lucide-react";
import type { SleepState } from "../../server/policy.types.ts";
import type { LucideIcon } from "lucide-react";
import { splitQuickAdd } from "../../reminders/reminder.time.ts";
import { NEXT_SESSION, REMINDER_TEXT_MAX } from "../../reminders/reminder.types.ts";
import { couldnt } from "./error.copy.ts";
import { draftOf, jobAction, fetchJobs, jobSubject, jobTitle, runNowDone, type JobView } from "./jobs.client.ts";
import { createNote } from "./notes.client.ts";
import { fuzzyScore } from "./palette.match.ts";
import type { PaletteItem } from "./palette.sources.ts";
import { isAsleep, sleepChoices } from "./policy.status.ts";
import { startSleep, wakeUp } from "./policy.write.ts";
import { quickBody } from "./reminder.form.model.ts";
import { fetchReminders, fmtDueExact, isLive, REMINDERS_PATH, writeReminder, type Reminder } from "./reminders.client.ts";
import { snoozeReminderTo } from "./reminders.actions.ts";
import { settingsHref } from "./settings.routes.ts";
import { keyLabel } from "./shortcuts.keys.ts";

export interface VerbToast { tone: "success" | "danger"; text: string }
/** What the verbs call; injected so tests run without a server. */
export interface VerbApi {
  remind: (text: string, due: string) => Promise<unknown>;
  note: (body: string) => Promise<unknown>;
  runJob: (id: string) => Promise<string>;
  snooze: (r: Reminder, at: string) => Promise<unknown>;
  sleepOn: (etag: string) => Promise<unknown>;
  wake: (etag: string) => Promise<unknown>;
}
export interface VerbCtx {
  now: Date;
  jobs: JobView[];
  reminders: Reminder[];
  sleep: SleepState | null;
  mac: boolean;
  notify: (t: VerbToast) => void;
  api?: VerbApi;
}

/** Snooze with no time in the query moves the reminder this far. */
export const SNOOZE_DEFAULT_MS = 60 * 60_000;
/** Rows listed per job or reminder verb. */
const PICK_MAX = 3;

export const realVerbApi: VerbApi = {
  remind: (text, due) => writeReminder("POST", REMINDERS_PATH, quickBody(text, due)),
  note: (body) => createNote({ body }),
  runJob: async (id) => runNowDone(await jobAction("run", id)),
  snooze: snoozeReminderTo,
  sleepOn: (etag) => startSleep(sleepChoices()[0]!.input, etag),
  wake: (etag) => wakeUp(etag),
};

const VERB = /^(remind|note|new note|run|send|snooze|sleep|wake|open telegram|telegram)\b[\s:]*(.*)$/i;
/** True when the query starts a verb that needs the job or reminder list. */
export const needsLists = (q: string): boolean => /^\s*(run|send|snooze)\b/i.test(q);

type Do = () => Promise<string>;
/** `failed` completes "Couldn't …" when `doIt` fails. */
function row(ctx: VerbCtx, id: string, icon: LucideIcon, label: string, failed: string, hint: string, shortcut: string | undefined, doIt: Do): PaletteItem {
  const run = () => { doIt().then((text) => ctx.notify({ tone: "success", text }), (e) => ctx.notify({ tone: "danger", text: couldnt(failed, e instanceof Error ? e.message : String(e)) })); };
  return { id: `verb:${id}`, group: "Actions", label, hint, href: "", run, icon, shortcut };
}
const clip = (s: string, n = 40): string => (s.length > n ? `${s.slice(0, n - 1)}…` : s);
const pick = <T,>(items: T[], q: string, text: (t: T) => string): T[] => {
  const needle = q.trim();
  return (needle ? items.map((t) => ({ t, s: fuzzyScore(needle, text(t)) })).filter((x) => x.s >= 0).sort((a, b) => b.s - a.s).map((x) => x.t) : items).slice(0, PICK_MAX);
};

/** Rows for a typed verb ("remind me … tomorrow 9am", "note: …", "run job …", "send now", "snooze …", "sleep on", "open telegram"); empty for any other query. */
export function verbItems(query: string, ctx: VerbCtx): PaletteItem[] {
  const m = VERB.exec(query.trim());
  if (!m) return [];
  const verb = m[1]!.toLowerCase();
  const arg = m[2]!.trim();
  const api = ctx.api ?? realVerbApi;
  if (verb === "remind") {
    const text = arg.replace(/^me\b[\s:]*/i, "").replace(/^to\b\s*/i, "");
    const p = splitQuickAdd(text, ctx.now);
    const what = p.text.trim();
    if (!what || what.length > REMINDER_TEXT_MAX) return [];
    const due = p.due ?? NEXT_SESSION;
    return [row(ctx, "remind", Bell, `Remind me: ${clip(what)}`, "set the reminder", fmtDueExact(due), keyLabel("reminders", ctx.mac), async () => { await api.remind(what, due); return `Reminder set · ${fmtDueExact(due)}`; })];
  }
  if (verb === "note" || verb === "new note") {
    return [row(ctx, "note", StickyNote, arg ? `New note: ${clip(arg)}` : "New note", "create the note", "Notes", keyLabel("notes", ctx.mac), async () => { await api.note(arg); return "Note created."; })];
  }
  if (verb === "run" || verb === "send") {
    const telegram = verb === "send";
    const rest = arg.replace(/^(job|now)\b\s*/i, "").replace(/^now\b\s*/i, "");
    const live = ctx.jobs.filter((j) => (j.status === "active" || j.status === "paused") && !draftOf(j) && (j.type === "telegram") === telegram);
    return pick(live, rest, (j) => `${j.id} ${jobSubject(j)} ${j.brief} ${j.project}`).map((j) =>
      row(ctx, `job:${j.id}`, telegram ? Send : Play, `${telegram ? "Send now" : "Run now"}: ${clip(telegram ? j.brief : j.type === "ask" ? jobTitle(j) : `${jobTitle(j)} · ${j.brief}`)}`, telegram ? "send it" : "run the job", `Job ${j.id}`, keyLabel("jobs", ctx.mac), () => api.runJob(j.id)));
  }
  if (verb === "snooze") {
    const p = splitQuickAdd(arg, ctx.now);
    const at = p.due && p.due !== NEXT_SESSION ? p.due : new Date(ctx.now.getTime() + SNOOZE_DEFAULT_MS).toISOString();
    return pick(ctx.reminders.filter(isLive), p.due ? p.text : arg, (r) => r.text).map((r) =>
      row(ctx, `snooze:${r.id}`, AlarmClock, `Snooze: ${clip(r.text)}`, "snooze the reminder", `until ${fmtDueExact(at)}`, keyLabel("reminders", ctx.mac), async () => { await api.snooze(r, at); return `Snoozed · until ${fmtDueExact(at)}`; }));
  }
  if (verb === "sleep" || verb === "wake") {
    const s = ctx.sleep;
    if (!s) return [];
    const asleep = isAsleep(s.sleep);
    const want = verb === "wake" || /^off\b/i.test(arg) ? "off" : /^on\b/i.test(arg) ? "on" : asleep ? "off" : "on";
    if (want === "on" && !asleep) return [row(ctx, "sleep-on", Moon, "Sleep mode on", "turn sleep mode on", sleepChoices(ctx.now)[0]!.label, undefined, async () => { await api.sleepOn(s.etag); return "Sleep mode is on. Wake now any time to undo it."; })];
    if (want === "off" && asleep) return [row(ctx, "sleep-off", Sun, "Sleep mode off (wake now)", "turn sleep mode off", "Agents ask you again", undefined, async () => { await api.wake(s.etag); return "Awake. Agents ask you again."; })];
    return [];
  }
  return [{ id: "verb:telegram", group: "Actions", label: "Open Telegram settings", hint: "Settings", href: settingsHref("notifications", { focus: "telegram" }), icon: Send }];
}

export interface VerbLists { jobs: JobView[]; reminders: Reminder[] }
/** Jobs and open reminders for the verbs, read once and only when the query first starts "run", "send" or "snooze". */
export function useVerbLists(query: string): VerbLists {
  const [lists, setLists] = useState<VerbLists>({ jobs: [], reminders: [] });
  const wanted = needsLists(query);
  useEffect(() => {
    if (!wanted) return;
    let live = true;
    Promise.all([fetchJobs(), fetchReminders("open")]).then(
      ([j, r]) => { if (live) setLists({ jobs: j.items, reminders: r.items }); },
      (e) => console.warn("palette: jobs and reminders failed to load", e),
    );
    return () => { live = false; };
  }, [wanted]);
  return lists;
}
