// The seven cases of update.ci.ts. Each brings the machine into its own "before" and makes sure of it, so that nothing a case before
// left behind can make it pass. Every update is started and judged through the dashboard's own API, the last one in the terminal.
import type { UpdateRunState } from "../src/update/update.progress.ts";
import { type Case, expectAll, type Fact, idOf, installedVersion, keepsake, live, must, quiet, run, runs, served, service, serving, UP_MS, waitFor } from "./install.ci.cases.ts";
import { placesOf } from "./install.ci.machine.ts";
import { downloads, ended, heldBack, knows, makeNewest, onBase, onGood, post, press, runNow, settled, type UpdateTrial, versionOf, view, went } from "./update.ci.ask.ts";
import { DEAD_SAYS, DYING_SAYS, type Key } from "./update.ci.builds.ts";

const MIN = 60_000;
/** The first case may have to install anew, and one failed update takes about three minutes. */
const LONG_MS = 10 * MIN, DYING_MS = 16 * MIN;
/** The dashboard goes back at its fourth start; each lasts 20 s and the service waits up to 10 s between two. */
const CRASHES_MS = 7 * MIN, STARTS_LOST = 3;
const STAYS_MS = MIN, STAYS_LOOK_MS = 5_000;
/** The supervisor on Windows gives up after 5 starts in 120 s. The starts of the case before must not count here. */
const CALM_MS = 130_000;
/** So long nothing may start a dashboard after an update with the service stopped. */
const SILENT_MS = 15_000;

/** How often the dashboard's log has this line. */
const said = async (t: UpdateTrial, text: string) => ((await t.mac.read(placesOf(t.mac).log)) ?? "").split(text).length - 1;
const fetched = (t: UpdateTrial, key: Key): Fact => [downloads(t, key) > 0, `${versionOf(t, key)} was never downloaded from our server`];

/** `key` is newest, on offer and not held back: it was never tried here. */
async function offered(t: UpdateTrial, key: Key): Promise<void> {
  const v = await knows(t, key);
  if (!v.offer || v.heldBack) throw new Error(`before: ${versionOf(t, key)} is not on offer${v.heldBack ? `, it is held back (${v.heldBack.why})` : ""}`);
}

async function forward(t: UpdateTrial): Promise<void> {
  await onBase(t);
  const still = await keepsake(t, t.version), good = versionOf(t, "good");
  await offered(t, "good");
  const run = await press(t, {});
  const facts = await settled(t, "good"), previous = (await view(t))?.previous;
  expectAll(...went(run, { phase: "done", from: t.version, to: good }), ...facts, fetched(t, "good"), ...(await still()),
    [previous?.version === t.version && previous.ready, `the version to go back to is ${JSON.stringify(previous ?? null)}, not ${t.version} and ready`]);
}

/** Back to BASE by the button. */
async function goBack(t: UpdateTrial): Promise<Fact[]> {
  await onGood(t, { overBase: true });
  const good = versionOf(t, "good");
  const run = await press(t, { to: "previous" });
  const facts = await settled(t, "base");
  return [...went(run, { phase: "done", from: good, to: t.version, back: true }), ...facts, ...heldBack(await knows(t, "good"), good, "left")];
}

async function byHand(t: UpdateTrial): Promise<void> {
  const facts = await goBack(t), before = await runNow(t);
  const refused = await post(t, {}), after = await runNow(t);
  expectAll(...facts, [refused?.status === 409, `an update to the version he left is not refused with 409 but answered with ${refused?.status ?? "nothing"}`],
    [before?.pid === after?.pid && before?.phase === after?.phase, "a new update started all the same"]);
}

async function again(t: UpdateTrial): Promise<void> {
  const good = versionOf(t, "good");
  const ready = async () => (await runs(t, t.version)).every(([ok]) => ok) && (await knows(t, "good")).heldBack?.why === "left";
  if (!(await ready())) {
    t.notes.push("Before this case nobody had gone back, so that is done first.");
    expectAll(...(await goBack(t)));
  }
  const run = await press(t, { again: true });
  expectAll(...went(run, { phase: "done", from: t.version, to: good }), ...(await settled(t, "good")), fetched(t, "good"));
}

/** `key` does not work here: the update takes itself back. `ran`: what shows that this version really ran, so that it is no other failure. */
async function takesBack(t: UpdateTrial, key: Key, ran: (run: UpdateRunState) => Promise<Fact>): Promise<void> {
  await onGood(t);
  await offered(t, key);
  const [good, version] = [versionOf(t, "good"), versionOf(t, key)];
  const run = await press(t, {});
  const facts = await settled(t, "good");
  expectAll(...went(run, { phase: "rolled-back", from: good, to: version }), await ran(run), fetched(t, key), ...facts, ...heldBack(await knows(t, key), version, "failed"));
}

const brokenPage = (t: UpdateTrial) => takesBack(t, "broken", async (run) => {
  const reason = `${versionOf(t, "broken")} started, but its page did not load`;
  return [run.error?.includes(reason) === true, `the reason is not "${reason}" but: ${run.error ?? "none"}`];
});

async function dead(t: UpdateTrial): Promise<void> {
  const before = await said(t, DEAD_SAYS);
  await takesBack(t, "dead", async () => [(await said(t, DEAD_SAYS)) > before, `${versionOf(t, "dead")} never ran: its last words are not in the log`]);
}

async function dying(t: UpdateTrial): Promise<void> {
  await onGood(t);
  await waitFor(t, "before: the dashboard has not run long enough", CALM_MS + MIN, async () => t.mac.now() - Date.parse((await serving(t))?.startedAt ?? "") >= CALM_MS);
  await offered(t, "dying");
  const [good, version, before] = [versionOf(t, "good"), versionOf(t, "dying"), await said(t, DYING_SAYS)];
  const first = await press(t, {});
  if (first.phase !== "done" || first.to !== version) throw new Error(`${version} never got to run for good, so this case shows nothing: ${wrongEnd(first)}`);
  let back: UpdateRunState | null = null;
  await waitFor(t, `${version} keeps stopping and the computer did not go back by itself`, CRASHES_MS, async () => ended(back = await runNow(t)) && back.crashed === true && (await served(t)) === good);
  const facts = await settled(t, "good"), stayed = await stays(t, good), lost = (await said(t, DYING_SAYS)) - before;
  expectAll(...went(back!, { phase: "done", from: version, to: good, back: true }), ...facts, stayed, fetched(t, "dying"),
    [lost >= STARTS_LOST, `${version} stopped ${lost} times, not ${STARTS_LOST}`], ...heldBack(await knows(t, "dying"), version, "failed"));
}
const wrongEnd = (run: UpdateRunState) => `the update to ${run.to} ended "${run.phase}": ${run.error ?? run.step}`;

/** One minute more with the same process, answering at every look. */
async function stays(t: UpdateTrial, version: string): Promise<Fact> {
  const before = idOf(await serving(t));
  for (const until = t.mac.now() + STAYS_MS; t.mac.now() < until; await t.mac.sleep(STAYS_LOOK_MS)) {
    const [now, id] = [await served(t), idOf(await serving(t))];
    if (now !== version || id !== before) return [false, `${version} did not stay: ${now ?? "nothing"} answers, the dashboard was ${before} and is ${id}`];
  }
  return [true, ""];
}

async function stopped(t: UpdateTrial): Promise<void> {
  await onGood(t);
  const [good, next] = [versionOf(t, "good"), versionOf(t, "good2")];
  await must(t, [live(t), "service", "stop"]);
  await quiet(t, "the service was stopped");
  if ((await service(t)).running) throw new Error("before: the service still runs after `service stop`");
  makeNewest(t, "good2");
  t.ran = await run(t, [live(t), "update"]);
  const program = await installedVersion(t);
  let answered: string | null = null;
  for (const until = t.mac.now() + SILENT_MS; !answered && t.mac.now() < until; await t.mac.sleep(1_000)) answered = await served(t);
  const state = await service(t);
  const facts: Fact[] = [
    [t.ran.code === 0 && !t.ran.late, `the command ${t.ran.late ? "did not end in time" : `ended with ${t.ran.code}`}`],
    [program === next, `the installed program is ${program ?? "broken"}, not ${next} (it was ${good})`], fetched(t, "good2"),
    [answered === null, `a dashboard of ${answered} answers, but its service was stopped on purpose`],
    [state.installed && !state.running, `the service is ${state.running ? "running" : "not installed"}`],
  ];
  expectAll(...facts);
  await must(t, [live(t), "service", "start"]);
  await waitFor(t, `after \`service start\` ${next} does not answer`, UP_MS, async () => (await served(t)) === next);
  expectAll(...(await runs(t, next)));
}

export const CASES: readonly Case<UpdateTrial>[] = [
  { n: 1, name: "Update, to a good version", expected: "done, the service runs the new version, setting and chat folder kept, the old version is ready to go back to", limitMs: LONG_MS, work: forward },
  { n: 2, name: "going back by hand", expected: "the old version answers, the new one is held back (left), Update is refused with 409", limitMs: LONG_MS, work: byHand },
  { n: 3, name: "Update again after going back", expected: "done, the new version answers", limitMs: LONG_MS, work: again },
  { n: 4, name: "a version whose page does not load", expected: "rolled back by itself, the good version answers, the bad one is held back (failed)", limitMs: LONG_MS, work: brokenPage },
  { n: 5, name: "a version that ends at its start", expected: "rolled back by itself, the good version answers, the bad one is held back (failed)", limitMs: LONG_MS, work: dead },
  { n: 6, name: "a version that ends 20 s after each start", expected: "after some crashes back by itself, the good version answers and stays for a minute, the bad one is held back (failed)", limitMs: DYING_MS, work: dying },
  { n: 7, name: "update in the terminal while the service is stopped", expected: "the program is new, no dashboard answers until `service start`", limitMs: LONG_MS, work: stopped },
];
