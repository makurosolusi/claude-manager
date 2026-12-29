import { existsSync, rmSync } from "node:fs";
import { cdpUrlOf } from "../server/browser.tabs.ts";
import { openAsked } from "./browser.qc.arrive.ts";
import { runPlan } from "./browser.qc.batch.ts";
import { bePhone, type Phone } from "./browser.qc.device.ts";
import type { Fault, FaultKind, Gap } from "./browser.qc.faults.ts";
import { QcStop, type QcRig } from "./browser.qc.guard.ts";
import { judge, mediaStep } from "./browser.qc.judge.ts";
import type { Theme } from "./browser.qc.page.ts";
import { ALL_KINDS, isJudgedOnce } from "./browser.qc.report.ts";
import type { QcOpts, QcRun, Stance } from "./browser.qc.types.ts";

// The phone of `browser qc`: a site may send phones another page, so what looks wrong in a window as narrow as a phone is
// only believed of a phone. The address is opened once more in a tab that is one, and what that gave replaces the narrow view.
// Not at every check: it adds more than 2 s, half of an ordinary one.

/** What a phone's own page or layout may not have. */
const DOUBTFUL = new Set<FaultKind>(["sideways", "small", "cut", "covered", "zoomed"]);
const isNarrow = (f: Fault) => f.size === "phone" || f.kind === "zoomed";
/** The narrow view has a fault that a real phone may not show. */
export const needsPhone = (run: QcRun): boolean => run.faults.some((f) => isNarrow(f) && DOUBTFUL.has(f.kind));

/** The site has answered a computer already, so a phone waits less long for it. */
const ANSWER_MS = 10_000;
const RESTLESS = "the page sent itself to another address twice";

/** `run` is missing when the phone could not be judged, `lost` says why; `left` when its tab is still there. */
export interface PhoneSeen { run?: QcRun; lost: string; left?: string }

/** Judges the address in a tab of its own as a phone; the tab that was active is so again afterwards, untouched. */
export async function seeOnPhone(rig: QcRig, url: string, o: QcOpts, stance: Stance): Promise<PhoneSeen> {
  const { id, run } = rig;
  const tab = { before: "", own: "", target: "" };
  const logs = [0, 0];
  const seen: PhoneSeen = { lost: "" };
  let phone: Phone | undefined;
  // The phone's pictures get the same names: where one can't be taken, the narrow view's must not stand in for it.
  if (o.picture) for (const theme of o.themes) rmSync(o.picture(theme, "phone"), { force: true });
  const gone = await runPlan(run, id, [
    { command: ["tab"], take: (r) => void (tab.before = (r.tabs as { active: boolean; tabId: string }[]).find((t) => t.active)?.tabId ?? "") },
    { command: ["console"], take: (r) => void (logs[0] = (r.messages as unknown[]).length) },
    { command: ["errors"], take: (r) => void (logs[1] = (r.errors as unknown[]).length) },
    { command: ["tab", "new"], take: (r) => void Object.assign(tab, { own: r.tabId, target: r.targetId }), failed: (why) => void (seen.lost = why) },
  ]);
  try {
    if (!tab.own || !tab.target) return Object.assign(seen, { lost: gone || seen.lost || "no tab was opened for it" });
    phone = await bePhone(await cdpUrlOf(run, id), tab.target);
    const lost = await openAsked(run, id, url, 0, ANSWER_MS);
    if (lost) return Object.assign(seen, { lost });
    const alone: QcOpts = { ...o, sizes: ["phone"] };
    const got = (await judge(rig, alone, stance, logs, phone)) ?? (await judge(rig, alone, stance, logs, phone)) ?? RESTLESS;
    return Object.assign(seen, typeof got === "string" ? { lost: got } : { run: got });
  } catch (e) {
    if (e instanceof QcStop) throw e.at ? new QcStop(e.result, e.note) : e; // its tab goes, so the browser is not on that page
    return Object.assign(seen, { lost: (e as Error).message });
  } finally {
    if (tab.own) seen.left = await closeTab(rig, tab, stance);
    phone?.release();
  }
}

/** Closes the phone's tab, tried twice; says why when it is still there. The theme goes last, as it holds for the whole session. */
async function closeTab({ id, putBack }: QcRig, tab: { before: string; own: string }, stance: Stance): Promise<string | undefined> {
  let why: string | null = null;
  for (let n = 0; n < 2; n++) {
    let failed = "";
    why = await runPlan(putBack, id, [
      ...(tab.before ? [{ command: ["tab", tab.before] }] : []),
      { command: ["tab", "close", tab.own], failed: (w) => void (failed = w) },
      { ...mediaStep(stance.dark ? "dark" : "light", stance), failed: (w) => void (failed ||= `the theme was not put back, ${w}`) },
    ]) ?? failed;
    if (!why) return undefined;
  }
  return `what was changed for the phone (tab ${tab.own}, the theme) could not be put back: ${why}`;
}

const keyOf = (f: Fault) => JSON.stringify([f.kind, f.name, f.text]);

/** Calls an element of the phone's page as the computer's page does when both name it alike, so one fault stays one line. */
function likeThere(phone: Fault[], there: Fault[]): Fault[] {
  const idsOf = (faults: Fault[]) => new Map([...Map.groupBy(faults, keyOf)].map(([key, all]) => [key, [...new Set(all.map((f) => f.id))]]));
  const [own, others] = [idsOf(phone), idsOf(there)];
  /** The computer has it at some sizes: then the phone is one more of them. */
  const some = new Set(there.filter((f) => f.size && isJudgedOnce(f.kind)).map(keyOf));
  return phone.map((f) => {
    const id = others.get(keyOf(f))?.[own.get(keyOf(f))!.indexOf(f.id)];
    const isPhones = f.kind !== "zoomed" && id === undefined; // the others do not have it
    return { ...f, id: id ?? `phone ${f.id}`, size: isPhones || some.has(keyOf(f)) ? "phone" : f.size };
  });
}

/** A part whose two themes look the same, told for both of them, pictures too. */
async function inBoth(part: QcRun, themes: Theme[], picture: QcOpts["picture"]): Promise<QcRun> {
  const theme = themes[1]!;
  for (const v of part.views) {
    const from = picture?.(v.theme, v.size);
    if (from && existsSync(from)) await Bun.write(picture!(theme, v.size), Bun.file(from));
  }
  const again = <T extends { theme: Theme | null }>(all: T[]) => [...all, ...all.filter((one) => one.theme === themes[0]).map((one) => ({ ...one, theme }))];
  return { ...part, same: false, views: again(part.views), faults: again(part.faults) };
}

/** The run with the phone in place of the narrow view, which is dropped in any case. */
export async function together(all: QcRun, { run: seen, lost, left }: PhoneSeen, o: QcOpts): Promise<QcRun> {
  const main: QcRun = { ...all, views: all.views.filter((v) => v.size !== "phone"), faults: all.faults.filter((f) => !isNarrow(f)), unchecked: all.unchecked.filter((g) => g.size !== "phone") };
  const gaps: Gap[] = left ? [{ kinds: [], why: left }] : [];
  if (!seen) return { ...main, unchecked: [{ kinds: ALL_KINDS, why: `the phone (${lost})` }, ...gaps, ...main.unchecked] };
  if (!main.views.length) return { ...seen, unchecked: [...gaps, ...seen.unchecked] };
  if (seen.page.empty && !main.page.empty) gaps.push({ kinds: ALL_KINDS, why: "the phone (the page it gets is empty)" });
  // What the narrow window had at every size but the phone has not is a fault of the others only.
  const onPhone = new Set(seen.faults.map(keyOf));
  const sizes = [...new Set(main.views.map((v) => v.size))];
  main.faults = main.faults.flatMap((f) => (isJudgedOnce(f.kind) && !f.size && !onPhone.has(keyOf(f)) ? sizes.map((size) => ({ ...f, size })) : f));
  const differ = main.same !== seen.same && o.themes.length > 1;
  const [rest, phone] = await Promise.all([main, seen].map((part) => (differ && part.same ? inBoth(part, o.themes, o.picture) : part))) as [QcRun, QcRun];
  const [most, other] = phone.counted.unsure > rest.counted.unsure ? [phone, rest] : [rest, phone];
  const larger = (what: "ellipsis" | "pictures" | "requests") => Math.max(phone.counted[what] ?? 0, rest.counted[what] ?? 0);
  return {
    page: { ...rest.page, restless: rest.page.restless || phone.page.restless, loading: Math.max(rest.page.loading, phone.page.loading) },
    same: rest.same && phone.same,
    marks: [...new Set([...rest.marks, ...phone.marks])],
    views: o.themes.flatMap((theme) => [...phone.views, ...rest.views].filter((v) => v.theme === theme)),
    faults: [...likeThere(phone.faults, rest.faults), ...rest.faults],
    counted: { ...most.counted, ellipsis: larger("ellipsis"), pictures: larger("pictures"), requests: larger("requests") },
    over: rest.over ?? phone.over,
    unchecked: [...gaps, ...phone.unchecked, ...rest.unchecked],
  };
}
