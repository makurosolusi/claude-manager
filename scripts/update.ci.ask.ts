// What the trial of update.ci.ts asks the running dashboard, always through its own API as the page does: which release it knows, how
// an update goes, what is held back.
import type { HeldBackWhy } from "../src/update/update.offer.types.ts";
import { FINAL_PHASES, type UpdateRunState } from "../src/update/update.progress.ts";
import { filePath } from "./ci.release.serve.ts";
import { type Fact, live, must, removeAll, runs, service, type Trial, UP_MS, waitFor, served } from "./install.ci.cases.ts";
import type { Built } from "./install.ci.ts";
import type { Key } from "./update.ci.builds.ts";

export interface UpdateTrial extends Trial { releases: Record<Key, Built> }

const RUN = "/api/update/run";
/** On Windows the answer comes only when PowerShell has started the update and named its pid. */
const PRESS_MS = 90_000;
/** The dashboard asks for the newest release at most once a minute. */
const KNOWS_MS = 100_000;
/** Download, install, up to a minute for the new version to answer, and the way back. */
const RUN_MS = 5 * 60_000;
/** After going back the old version gets a minute to come by itself; then its service is restarted. */
const BACK_MS = 3 * 60_000;

/** What GET /api/update answers, as far as the cases need it. */
export interface View {
  current: string; latest: string | null; newer: boolean; error?: string; offer: boolean;
  heldBack: { version: string; why: HeldBackWhy } | null;
  previous: { version: string; ready: boolean } | null;
}

export const versionOf = (t: UpdateTrial, key: Key) => t.releases[key].version;
export const makeNewest = (t: UpdateTrial, key: Key) => t.server.latest(`v${versionOf(t, key)}`);
/** How often our server gave out this release's program. */
export const downloads = (t: UpdateTrial, key: Key) => t.server.count(filePath(`v${versionOf(t, key)}`, t.releases[key].asset), "GET");

/** One question; an answer that is the same as the last one noted is not noted again. */
async function ask(t: Trial, method: "GET" | "POST", path: string, body?: unknown, limitMs?: number) {
  const r = await t.mac.api(method, path, body, limitMs);
  const note = `${method} ${path}${body === undefined ? "" : ` ${JSON.stringify(body)}`}: ${r ? `${r.status} ${JSON.stringify(r.body)}` : "no answer"}`;
  if (t.notes.at(-1) !== note) t.notes.push(note);
  return r;
}

export async function view(t: Trial, fresh = false): Promise<View | null> {
  const r = await ask(t, "GET", `/api/update${fresh ? "?fresh=1" : ""}`);
  return r?.status === 200 ? (r.body as View) : null;
}

/** The dashboard knows that our release `key` is the newest one. Real versions of github.com are never this one. */
export async function knows(t: UpdateTrial, key: Key): Promise<View> {
  makeNewest(t, key);
  const want = versionOf(t, key);
  let last: View | null = null;
  await waitFor(t, `before: the dashboard does not name ${want}, the newest release of our server`, KNOWS_MS, async () => (last = await view(t, true))?.latest === want).catch((e: Error) => {
    throw new Error(`${e.message}; it names ${last?.latest ?? last?.error ?? "nothing"}`);
  });
  return last!;
}

export async function runNow(t: Trial): Promise<UpdateRunState | null> {
  const r = await ask(t, "GET", RUN);
  return r?.status === 200 ? (r.body as { run: UpdateRunState | null }).run : null;
}

export const ended = (run: UpdateRunState | null): run is UpdateRunState => !!run && FINAL_PHASES.includes(run.phase);

/** One press of a button, without waiting for more than its answer. */
export const post = (t: Trial, body: object) => ask(t, "POST", RUN, body, PRESS_MS);

/** Presses a button and waits for the end of the very run it started; one that never started is an error of its own. */
export async function press(t: Trial, body: object): Promise<UpdateRunState> {
  const from = t.mac.now(), r = await post(t, body), pid = (r?.body as { run?: UpdateRunState } | undefined)?.run?.pid;
  if (r?.status !== 202 || pid === undefined) throw new Error(`the update never started: ${r ? `${r.status} ${JSON.stringify(r.body)}` : "no answer"}`);
  let run: UpdateRunState | null = null;
  await waitFor(t, "the update did not end", RUN_MS, async () => { // while the dashboard restarts there is no answer, and that is no end
    const now = await runNow(t);
    if (now) run = now;
    return ended(now) && (now.pid === pid || now.crashed === true);
  }).catch((e: Error) => {
    throw new Error(`${e.message}; last seen: ${run ? `${run.phase}, ${run.step}` : "nothing"}`);
  });
  t.ran = { code: 0, out: "", late: false, ms: t.mac.now() - from };
  return run!;
}

/** The run went as the case wants it. */
export const went = (run: UpdateRunState, want: Pick<UpdateRunState, "phase" | "from" | "to"> & { back?: boolean }): Fact[] => [
  [run.phase === want.phase, `the update ended "${run.phase}", not "${want.phase}": ${run.error ?? run.step}`],
  [run.from === want.from && run.to === want.to, `the update was ${run.from} -> ${run.to}, not ${want.from} -> ${want.to}`],
  [(run.kind === "back") === (want.back ?? false), `the update was ${run.kind === "back" ? "" : "not "}a going back`],
];

/** Waits until `key` answers; its absence is told by the facts, with all else that is wrong. */
export async function settled(t: UpdateTrial, key: Key): Promise<Fact[]> {
  const version = versionOf(t, key);
  const late = await waitFor(t, `${version} does not answer`, BACK_MS, async () => (await served(t)) === version).then(() => null, (e: Error) => e.message);
  return [[late === null, late ?? ""], ...(await runs(t, version))];
}

/** Held back for this reason, by what the dashboard itself says, and so not on offer. */
export const heldBack = (v: View, version: string, why: HeldBackWhy): Fact[] => [
  [v.heldBack?.version === version && v.heldBack.why === why, `held back is ${v.heldBack ? `${v.heldBack.version} (${v.heldBack.why})` : "nothing"}, not ${version} (${why})`],
  [!v.offer, `${version} is still on offer`],
];

/** BASE as a person has it: installed by its own program, with its service. */
export async function installBase(t: UpdateTrial): Promise<void> {
  await must(t, [t.program, "install"]);
  if (!(await service(t)).installed) await must(t, [live(t), "service", "install"]);
  await waitFor(t, `before: the dashboard of ${t.version} does not answer`, UP_MS, async () => (await served(t)) === t.version);
}

const wrongIn = (facts: Fact[]) => facts.filter(([ok]) => !ok).map(([, text]) => text).join("; ");

/** BASE runs and nothing was ever updated here. */
export async function onBase(t: UpdateTrial): Promise<void> {
  const wrong = async () => wrongIn([...(await runs(t, t.version)), [(await view(t))?.previous === null, "there is an earlier version"]]);
  if (!(await wrong())) return;
  await removeAll(t);
  await installBase(t);
  const still = await wrong();
  if (still) throw new Error(`before: a working ${t.version} could not be reached: ${still}`);
}

/** GOOD runs and BASE is kept to go back to. When a case before left it otherwise, all is made anew, and that is told. */
export async function onGood(t: UpdateTrial, o: { overBase?: boolean } = {}): Promise<void> {
  const good = versionOf(t, "good");
  const wrong = async () => {
    const facts = await runs(t, good), previous = (await view(t))?.previous;
    return wrongIn(o.overBase ? [...facts, [previous?.version === t.version && previous.ready, `${t.version} is not kept to go back to`]] : facts);
  };
  const first = await wrong();
  if (!first) return;
  t.notes.push(`Before this case not all was in order (${first}), so everything is installed anew.`);
  await removeAll(t);
  await installBase(t);
  await knows(t, "good");
  const run = await press(t, {});
  t.ran = undefined; // not what this case is about
  await settled(t, "good");
  const still = await wrong();
  if (still) throw new Error(`before: a working ${good} could not be reached: ${still}; the update to it ended "${run.phase}"`);
}
