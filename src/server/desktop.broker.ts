import { randomUUID } from "node:crypto";
import { type Helper, HelperError, type HelperMethod } from "../desktop/desktop.client.ts";
import { isNewAct, listSpeaks, needsNew, OLD_HELPER, speaksFor, withoutNeeds } from "../desktop/desktop.controls.ts";
import type { DesktopAudit } from "../desktop/desktop.audit.ts";
import { isConsequence } from "../desktop/desktop.claim.ts";
import { askKey, detailOf, differing, judge, type Judged, leansOnAround, missesField, nameOf, tooLong, warnings } from "../desktop/desktop.gate.ts";
import type { DisableResult, EnableResult } from "../desktop/desktop.install.ts";
import { createLock } from "../desktop/desktop.lock.ts";
import { type Act, type ActResult, type Agent, type AgentCall, ASK_CHOICES, ASK_MS, type Ask, type AskChoice, type Box, type Consequence, type Count, type DesktopStatus, type Front, IDLE_MS, type On, type Probe, QUIET_MS, type Reason, type ScreenView, type Shown, type Snap, SPEAKS, type State, type Target, type Which } from "../desktop/desktop.types.ts";
import { clearedText, isVague, NO_NOTIFICATIONS, UNDER_OTHER_TEXT } from "../desktop/desktop.words.ts";
import { managerYes } from "../desktop/desktop.yes.ts";
import type { PastStep, StepPlace } from "../host/owner.steps.ts";
import { type OrderedStep, orderedStep, orderQuestion, ownWords, pastStep } from "./desktop.asked.ts";
import { createAsks } from "./desktop.asks.ts";
import { createAway, ended } from "./desktop.away.ts";
import { type BrokerDeps, errorText, realBrokerDeps } from "./desktop.deps.ts";
import { createLink } from "./desktop.link.ts";
import { createLive, type Works } from "./desktop.live.ts";
import { actedIn, askedText, comesAfter, isNeverWindow, located, mayQuote, shownName, visible, ZONE_NAME } from "./desktop.place.ts";
import { ANSWER_MS, createRuns } from "./desktop.runs.ts";
import { allowTitle, askTitle, detailLine, nothingTitle, counted, countOf, halfDone, lookBehind, refusal, type Refusal, tooOld } from "./desktop.say.ts";
import { createSetup } from "./desktop.setup.ts";
import { actLimitMs, type Acted, type ActOptions, type Mark, pinned, staysInField, type Turn } from "./desktop.step.ts";
import { createTidy, newReport } from "./desktop.tidy.ts";
import { createWatch } from "./desktop.watch.ts";
import { pressOf, settle as settled, type Settled } from "./desktop.witness.ts";
import { DESKTOP_NAME } from "../desktop/desktop.name.ts";

// Decides whether an agent may use this Mac's mouse and keyboard right now (docs/plans/desktop-build-t2081.md, section 10).
// Everything is in memory except the Stop. A doubt refuses: nothing here ever lets an action go because a check failed.

const TICK_MS = 1_000;
/** How long a lost connection is made again, once a tick. */
const RECONNECT_MS = 10_000;
/** The longest detail line the helper's card takes, in characters. */
const DETAIL_MAX = 600;
/** Cutting a picture out for the question takes longer than a plain look. */
const CROP_TIMEOUT_MS = 5_000;
/** How long the card of the choice "nothing" waits. Short: he has just pressed it, and while a card is open the helper refuses every action. */
const CHOICE_MS = 60_000;
/** How long an action is tried again while its target changes, and the wait before every try after the second. */
const AGAIN_MS = 2_000;
const AGAIN_GAP_MS = 60;
/** How long `type` waits for a text field to get the keyboard, and between two looks for it. */
const FIELD_MS = 2_000;
const FIELD_GAP_MS = 100;
/** The longest a release keeps the Mac to close what its agent opened. */
const TIDY_MS = 8_000;
/** How many times a question is prepared while its target changes, and how many second looks one action may take. */
const ASK_ROUNDS = 3;
const NO_STATE = "This is no checkbox or switch, so it cannot be checked or unchecked. Use click.";
const RADIO_OFF = "A radio button cannot be unchecked. Choose another one of its group.";
const NO_LOOK = "You have no look to show the picture of. Run `desktop see`.";
const MAYBE_DONE = "Part of this step may already have happened: check before you do it again.";
const MAYBE_CLEARED = "Some notifications may already be closed.";
/** What a Stop ends a wait with. The helper's own answer is always another error, so the two can be told apart. */
const CUT = new HelperError("stopped", "stopped");

/** What the page shows; who may answer and watch depends on the request (desktop.api.ts). */
export type DesktopView = Omit<DesktopStatus, "canAnswer" | "canWatch"> & {
  /** The card that asks whether agents may do everything without asking is open on this Mac. */
  choosing?: true;
};

/** Nothing an agent reads of the window tells the two looks apart. */
const isSameList = (a: Snap, b: Snap) => a.windowId === b.windowId && a.title === b.title && Bun.deepEquals(a.nodes, b.nodes);

type Look = { agent: string; snap: Snap; behind: boolean; on?: On };

export function createDesktopBroker(deps: BrokerDeps) {
  const asks = createAsks(deps.now);
  const watch = createWatch(deps.now);
  let lock = createLock(deps.now);
  let lastHolder: string | null = null;
  let since: number | null = null;
  /** Who had the Mac last, also while it is free. */
  let lastAgent: string | null = null;
  /** Turned on after it was off, and no proven helper has answered since. */
  let justEnabled = false;
  /** Since when nobody holds the Mac; at first, since this process started. */
  let freedAt = deps.now();
  /** Pictures for an agent may be on the disk: left by a process before this one, or given to a holder since. */
  let pictures = true;
  /** The holder's last look (`see`). One made behind is never good for a call in front, nor one `on` a place of macOS for a window. */
  let look: Look | null = null;
  /** The last look of a list's search by name. */
  let found: { id: string; behind: boolean; on?: On } | null = null;
  let seen: { image: string; app: string; at: number } | null = null;
  let action: DesktopStatus["action"] = null;
  /** The open question of [Allow again], or with `choose` the one before nothing is asked any more; `drawn` is its card on the connection `on`. */
  let allowCard: { id: string; until: number; choose?: () => Promise<void>; on?: Helper; drawn?: Promise<unknown> } | null = null;
  /** Until when his hand pauses calls in front, and calls behind: those only after the helper refused one. */
  let pausedUntil = 0, pausedBehind = 0;
  /** The agents whose last call was for behind. */
  const askedBehind = new Set<string>();
  /** The window each of them really worked in behind. */
  const workers = new Map<string, Works>();
  /** The agents whose window behind is put away. */
  const away = createAway({ now: deps.now, look: lookFor });
  let lockedHeard = false;
  let stoppedHere = false;
  let halted: DesktopStatus["halted"] = null;
  /** The helper still has to be told that he allowed it again. */
  let resumeDue = false;
  let stopSent: Promise<unknown> = Promise.resolve();
  let disabling = false;
  let resetFailed = false;
  let installing: Promise<EnableResult> | null = null;
  let viewers = 0;
  let wasOn = false;
  let lastNeed = 0;
  let reconnectUntil = 0;
  /** The connection the open question was drawn on. */
  let drawnOn: Helper | null = null;
  let noteKey: string | undefined;
  let untick: (() => void) | null = null;
  let tail: Promise<unknown> = Promise.resolve();
  /** Work on the Mac that runs right now. */
  let busy = 0;
  /** Whose turn it is. */
  let running: Turn | null = null;
  /** Whose `act` the helper has not answered yet. */
  let acting: Turn | null = null;
  /** The second look or the order check that runs, for whom, and what ends it. */
  let looking: { turn: Turn; end: AbortController } | null = null;
  /** What the owner said in the quick order that works now, and since when, by its agent, which has no chat. */
  const handed = new Map<string, { words: () => string; at: number }>();
  /** The step the open question is about, as it is kept after a No. */
  let askedAbout: { id: string; step: StepPlace | null } | null = null;
  /** Counts every Stop: work begun before one never goes on after it. */
  let epoch = 0;
  /** Counts whatever else ends all work: a locked screen, a lost connection, another holder, a step behind refused for the owner's hand. */
  let breaks = 0;
  let broken: Reason = "see-first";
  /** Counts the moves of the owner's hand: they end work in front only. */
  let hands = 0;
  const cuts = new Set<(err: Error) => void>();
  /** Each wakes an action that waits for its next try. */
  const naps = new Set<() => void>();
  const said = new Map<string, string>();

  /** A failure that lasts is one line, not one for every try. */
  function logOnce(what: string, err: unknown | null) {
    const message = err === null ? "" : errorText(err);
    if (message && said.get(what) !== message) console.error(`desktop: ${what}: ${message}`);
    said.set(what, message);
  }

  function settings(): { enabled: boolean; lang: "en" | "id"; asks: AskChoice; broken: boolean } {
    try {
      const s = deps.config();
      logOnce("read the settings", null);
      return { ...s, asks: ASK_CHOICES.find((c) => c === s.asks) ?? "risky", broken: false };
    } catch (err) {
      logOnce("read the settings", err);
      return { enabled: false, lang: "en", asks: "risky", broken: true };
    }
  }
  const on = () => deps.supported() && !disabling && settings().enabled;
  const isStopped = () => stoppedHere || deps.stopped.read();
  const isLocked = () => lockedHeard && link.live() !== null;
  const isPaused = (behind: boolean) => deps.now() < (behind ? pausedBehind : pausedUntil);
  const isBehind = (turn: Turn) => turn.behind !== undefined;
  function holderBehind(): boolean {
    const holder = lock.holder();
    if (!holder) return false;
    return running?.agent.id === holder.id ? isBehind(running) : askedBehind.has(holder.id);
  }
  /** An object: its window was found, so `app` is the program's own name and no longer the agent's words. */
  const worksOf = ({ behind, app }: Turn): Works | null => (typeof behind === "object" && app ? { app, ...behind } : null);
  /** The window the holder works in behind; null for a holder in front, none, or one whose window was never found. */
  function worksIn(): Works | null {
    const holder = lock.holder();
    if (!holder || !holderBehind()) return null;
    return (running?.agent.id === holder.id ? worksOf(running) : null) ?? workers.get(holder.id) ?? null;
  }
  const worksBehind = (): string | null => worksIn()?.app ?? null;
  /** `workers` only has windows of agents whose last call was for behind. */
  function hinted(agentId: string, no: Refusal): Refusal {
    const name = workers.get(agentId)?.app;
    return name === undefined ? no : lookBehind(no, name);
  }
  const wanted = () => lock.holder() !== null || viewers > 0 || asks.open() !== null || allowCard !== null || setup.active() || runs.waits();

  const link = createLink(deps, {
    blocked: () => (!deps.supported() ? "unsupported" : !on() ? "off" : !deps.supervised() ? "helper" : null),
    // Who only watches does not count: the live picture goes on by itself with the new helper.
    free: () => !asks.open() && !allowCard && busy === 0 && asks.yes().size === 0 && !runs.waits(),
    install,
    opened(helper, grants) {
      lockedHeard = false;
      forget();
      setup.take(grants);
      const first = justEnabled;
      justEnabled = false;
      if (first && grants.ax === false && isStopped()) liftFresh();
      if (isStopped()) tell(helper, "stop");
      else if (resumeDue) tell(helper, "resume");
      drawCard();
      syncNote();
    },
    event(event) {
      sync();
      if (event.ev === "owner") pause();
      else if (event.ev === "stop") stop();
      else if (event.ev === "grants") setup.take(event);
      else if (event.ev === "card") cardAnswer(event.ask, event.yes);
      else {
        screenLocked(event.locked);
        drawnOn = null;
        if (allowCard) allowCard.on = undefined;
        drawCard();
      }
      syncNote();
    },
    over() {
      dropChoice();
      asks.voidYes();
      forget();
      away.clear();
      runs.drop();
      interrupt("helper");
    },
    gone() {
      drawnOn = null;
      if (!wanted()) return;
      reconnectUntil = deps.now() + RECONNECT_MS;
      connect();
      wake();
    },
  });
  const setup = createSetup(deps, link);

  const connect = () => void link.ensure().catch(() => {}); // logged by the link

  function tell(helper: Helper, m: "stop" | "resume"): Promise<unknown> {
    return helper.call(m).then(
      () => void (m === "resume" && (resumeDue = false)),
      (err) => console.error(`desktop: ${m}: ${errorText(err)}`),
    );
  }

  /** A wait that Stop ends at once, whatever the helper does. */
  function cuttable<T>(work: Promise<T>): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      cuts.add(reject);
      work.then(resolve, reject).finally(() => cuts.delete(reject));
    });
  }
  function request<T>(m: HelperMethod, fields: Record<string, unknown>, timeoutMs?: number): Promise<T> {
    const helper = link.live(), at = deps.now();
    // All that is asked this way makes the helper watch the owner's hand.
    return helper ? cuttable(helper.call<T>(m, fields, timeoutMs).then((r) => (watch.heard(helper, at), r))) : Promise.reject(new HelperError("helper", `${m}: the connection to the ${DESKTOP_NAME} helper is closed`));
  }

  const mark = (): Mark => ({ epoch, breaks, hands });
  /** What runs now ends before its next step; a sleeping list wakes for it. */
  function interrupt(reason: Reason) {
    breaks++;
    broken = reason;
    looking?.end.abort();
    nudge();
  }
  /** Whatever waits looks at once whether it may still go on. */
  function nudge() {
    runs.nudge();
    for (const wake of [...naps]) wake();
  }
  /** Ends early when something happens that the action must look at. */
  function nap(ms: number): Promise<void> {
    return new Promise((resolve) => {
      const wake = () => {
        off();
        naps.delete(wake);
        resolve();
      };
      const off = deps.after(ms, wake);
      naps.add(wake);
    });
  }
  /** Every look is over: numbers and pixels need a new one. */
  function forget() {
    look = found = null;
  }
  function screenLocked(locked: boolean) {
    lockedHeard = locked;
    forget();
    if (!locked) return;
    dropChoice();
    runs.drop();
    away.clear(); // without its rest the agent has nothing to wait for
    interrupt("locked");
  }

  // ---- time ----

  function wake() {
    lastNeed = deps.now();
    untick ??= deps.every(TICK_MS, tick);
  }

  function tick() {
    sync();
    runs.tick();
    if (wanted()) lastNeed = deps.now();
    if (on()) {
      setup.tick(link.live() !== null && lock.holder() === null && viewers === 0 && !allowCard);
      link.tick();
      if (!link.live() && !link.opening() && wanted() && deps.now() < reconnectUntil) connect();
      drawCard();
    }
    if (deps.now() - lastNeed < IDLE_MS || (on() && (pictures || tidy.keeps()))) return; // not before `sync` has deleted them
    runs.clear();
    askedBehind.clear();
    workers.clear();
    away.clear();
    link.close();
    untick?.();
    untick = null;
  }

  /** Brings everything that ends by itself up to now. Called before every decision. */
  function sync() {
    const isOn = on();
    if (wasOn && !isOn) turnedOff();
    wasOn = isOn;
    if (!isOn) halted = null;
    if (isOn && !stoppedHere && deps.stopped.read()) {
      stoppedHere = true; // by another process, or before the restart
      halt();
    }
    const q = asks.open();
    if (q && deps.now() >= q.until) settle("timeout", false);
    if (allowCard && deps.now() >= allowCard.until) allowCard = null;
    const holder = lock.holder();
    if (holder && (asks.open() || isLocked() || isPaused(holderBehind()))) lock.touch(holder);
    holderChanged();
    if (!holder && deps.now() - freedAt >= IDLE_MS) {
      seen = null;
      if (pictures && isOn) dropPictures(); // the files live as long as `seen`
    }
    syncNote();
  }

  /** A failure does not keep the clock going; the next Stop or holder brings the next try. */
  function dropPictures() {
    pictures = false;
    try {
      deps.dropPictures();
      logOnce("delete the pictures", null);
    } catch (err) {
      logOnce("delete the pictures", err);
    }
  }

  function holderChanged() {
    const id = lock.holder()?.id ?? null;
    if (id === lastHolder) return;
    if (lastHolder !== null) {
      deps.second.rest().catch((err) => console.error(`desktop: end the second look: ${errorText(err)}`));
      deps.asked.rest().catch((err) => console.error(`desktop: end the order check: ${errorText(err)}`));
    }
    lastHolder = id;
    forget();
    action = null;
    interrupt("see-first");
    since = id === null ? null : deps.now();
    if (id === null) {
      freedAt = deps.now();
      runs.freed();
      // Nobody works here now: the helper takes back what it switched on in programs. It does that too when the connection ends, so a failure changes nothing.
      void link.live()?.call("release").catch(() => {});
      return;
    }
    pictures = true;
    if (id !== lastAgent) {
      if (lastAgent !== null) away.drop(lastAgent);
      asks.voidYes();
      runs.drop();
    }
    lastAgent = id;
  }

  /** The file "Needs you" is built from: a lost permission or the open question. */
  function syncNote() {
    if (!deps.supervised()) return; // it belongs to the service's dashboard
    const lost = on() ? setup.lost() : null;
    const q = asks.open();
    const key = lost ? `grant-${lost}` : (q?.id ?? "");
    if (key === noteKey) return;
    noteKey = key;
    try {
      if (lost) deps.note.write({ kind: "grant", id: key, agent: null, verb: null, name: lost, app: "", at: deps.now() });
      else if (q) deps.note.write({ kind: "ask", id: q.id, agent: q.agent, verb: q.verb, ...(q.leads ? { leads: q.leads } : {}), name: q.name, app: q.app, at: q.at });
      else deps.note.clear();
      logOnce("write the note", null);
    } catch (err) {
      noteKey = undefined; // tried again at the next tick
      logOnce("write the note", err);
    }
  }

  // ---- stop ----

  /** Ends all work now. Nothing in here waits. */
  function halt() {
    epoch++;
    tidy.clear();
    asks.clear();
    allowCard = drawnOn = null;
    lock = createLock(deps.now);
    seen = action = null;
    forget();
    runs.clear();
    askedBehind.clear();
    workers.clear();
    away.clear();
    pausedUntil = pausedBehind = 0;
    resumeDue = false;
    const helper = link.live();
    if (helper) stopSent = tell(helper, "stop"); // it closes its card too
    looking?.end.abort();
    for (const cut of [...cuts]) cut(CUT);
    cuts.clear();
    holderChanged();
    nudge();
    syncNote();
    dropPictures();
  }

  function stop(): void {
    if (!deps.supported()) return;
    const { enabled, broken } = settings();
    const first = !isStopped();
    if (enabled || broken) stoppedHere = true;
    justEnabled = false; // a Stop pressed after turning on is not lifted by it
    const q = asks.open();
    const who = lock.holder()?.name ?? q?.agent.name;
    const was = who === undefined ? null : { name: who, at: deps.now(), undone: q ? q.name : null };
    halt();
    if (!stoppedHere) return;
    if (first) halted = was;
    try {
      deps.stopped.write();
    } catch (err) {
      console.error(`desktop: keep the Stop over a restart: ${errorText(err)}`);
    }
    if (first) deps.audit({ verb: "stop", decision: "deny", agent: null, note: "stopped" });
  }

  /** The setting was turned off elsewhere (another process, a hand in config.json). */
  function turnedOff() {
    justEnabled = false;
    halted = null;
    halt();
    link.close();
    setup.reset();
  }

  /** Throws when the Stop cannot be taken back: then it stays. */
  function lift() {
    deps.stopped.clear();
    stoppedHere = false;
    halted = null;
    allowCard = null;
    resumeDue = true;
  }

  function resume() {
    const card = allowCard;
    lift();
    const helper = link.live();
    if (!helper) return;
    if (card?.on === helper) closeCard(card.id); // while it is open the helper refuses every action
    void tell(helper, "resume");
  }

  /** After turning off and on, macOS itself asks the owner again; that replaces [Allow again]. */
  function liftFresh() {
    try {
      lift();
    } catch (err) {
      console.error(`desktop: lift the Stop after turning on: ${errorText(err)}`);
    }
  }

  /** [Allow again]. "card": the owner is asked on this Mac. */
  async function allow(elsewhere: boolean): Promise<"done" | "card"> {
    sync();
    wake();
    if (!on() || !isStopped()) return "done";
    if (elsewhere) {
      resume();
      return "done";
    }
    dropChoice();
    await raise((allowCard = { id: randomUUID(), until: deps.now() + ASK_MS }));
    return "card";
  }

  /** Connects and draws this card. Throws when it cannot be drawn: then it is gone. */
  async function raise(card: NonNullable<typeof allowCard>): Promise<void> {
    try {
      await link.ensure();
      if (allowCard === card) await drawAllow();
    } catch (err) {
      if (allowCard === card) allowCard = null;
      throw new Error(`show the card on this Mac: ${errorText(err)}`, { cause: err });
    }
  }

  /**
   * The choice "nothing", made on this Mac: an agent can press the page's button too, so `store` runs only after a Yes on the card.
   * "asking": another question to the owner goes first. "closed": the card could not stay open, as on a locked Mac.
   */
  async function chooseNothing(store: () => Promise<void>): Promise<"card" | "off" | "asking" | "closed"> {
    sync();
    if (!on()) return "off";
    if (asks.open() || (allowCard && !allowCard.choose)) return "asking";
    wake();
    const card = (allowCard ??= { id: randomUUID(), until: deps.now() + CHOICE_MS, choose: store });
    await raise(card);
    if (allowCard === card && card.on) return "card";
    if (allowCard === card) dropChoice();
    return asks.open() || allowCard ? "asking" : "closed";
  }

  /** Takes the card for "nothing" away; the choice stays as it is. */
  function dropChoice() {
    const card = allowCard;
    if (!card?.choose) return;
    allowCard = null;
    if (card.on && card.on === link.live()) closeCard(card.id); // while it is open the helper refuses every action
  }

  // ---- the owner's answer ----

  /** The card of [Allow again] or of "nothing", once per connection; undefined when it cannot be drawn now. */
  function drawAllow(): Promise<unknown> | undefined {
    const card = allowCard;
    const helper = link.live();
    if (!card || !helper || isLocked() || deps.now() >= card.until) return;
    if (card.on === helper) return card.drawn;
    card.on = helper;
    const { lang } = settings();
    card.drawn = helper.call("card", { ask: card.id, kind: "allow", title: card.choose ? nothingTitle(lang) : allowTitle(lang), lang, agent: "", app: "", name: "", until: card.until });
    card.drawn.then(
      () => logOnce("draw the card", null),
      (err) => {
        if (allowCard !== card) return;
        logOnce("draw the card", err);
        if (card.on === helper) card.on = undefined; // tried again at the next tick
      },
    );
    return card.drawn;
  }

  /** Draws what waits for his answer. After a Stop that is only [Allow again]. */
  function drawCard() {
    const q = asks.open();
    if (q) dropChoice(); // an agent's question goes first
    void drawAllow();
    const helper = link.live();
    if (!q || !helper || drawnOn === helper || isLocked()) return;
    drawnOn = helper;
    const { lang } = settings();
    const detail = q.detail && [...detailLine(q.detail, lang)].slice(0, DETAIL_MAX).join("");
    helper.call("card", { ask: q.id, kind: "ask", title: askTitle(q, lang), ...(detail ? { detail } : {}), lang, agent: q.agent.name, app: q.app, name: q.name, until: q.until, ...(q.crop ? { crop: q.crop } : {}) }).then(
      () => logOnce("draw the card", null),
      (err) => {
        if (asks.open()?.id !== q.id) return;
        logOnce("draw the card", err);
        if (drawnOn === helper) drawnOn = null; // tried again at the next tick
        if (err instanceof HelperError && err.code === "permission") void setup.poll().then(syncNote);
      },
    );
  }

  function closeCard(id: string) {
    link.live()?.call("card-close", { ask: id }).catch((err) => console.warn(`desktop: card-close: ${errorText(err)}`));
  }

  function settle(answer: boolean | "timeout", onCard: boolean, byManager = false) {
    const q = asks.settle(answer);
    if (!q) return;
    drawnOn = null;
    if (answer === false && askedAbout?.id === q.id) keepPast(q.agent, "no", askedAbout.step);
    askedAbout = null;
    deps.audit({ verb: "answer", decision: answer === true ? "allow" : "deny", agent: q.agent, app: q.app, note: q.risk, ...(byManager ? { byManager } : {}) });
    if (!onCard) closeCard(q.id);
    syncNote();
  }

  function cardAnswer(id: string, yes: boolean) {
    if (asks.open()?.id === id) return settle(yes, true);
    if (allowCard?.id !== id) return;
    const { choose } = allowCard;
    allowCard = null;
    if (!yes) return;
    if (choose) return void choose().catch((err) => console.error(`desktop: store the choice "nothing": ${errorText(err)}`));
    try {
      resume();
    } catch (err) {
      console.error(`desktop: allow again: ${errorText(err)}`);
    }
  }

  /** False: that question is not open any more. */
  function answer(id: string, yes: boolean): boolean {
    sync();
    if (asks.open()?.id !== id) return false;
    settle(yes, false);
    return true;
  }

  /** A manager chat's own Yes. No await in here: what was checked is what is answered. */
  function answerAsManager(call: Extract<AgentCall, { do: "yes" }>): ActResult {
    sync();
    const stops = blocked();
    if (stops) return refusal(stops);
    const r = managerYes(asks.open(), call, deps.manager);
    if ("no" in r) return refusal("denied", { own: r.no });
    settle(true, false, true);
    return { ok: true, answered: r.yes };
  }

  // ---- one agent call ----

  /** The owner's hand. `there`: the helper refused a step behind for it, so he is in that very program and everything ends. */
  function pause(there = false) {
    tidy.hand();
    if (!lock.holder()) return;
    hands++;
    pausedUntil = deps.now() + QUIET_MS;
    if (there) {
      pausedBehind = pausedUntil;
      forget();
      return interrupt("paused");
    }
    if (!look?.behind) look = null;
    if (!found?.behind) found = null;
    if (running && isBehind(running)) return;
    if (acting && action?.verb === "clear") cancel(acting); // the helper ends every other action in front for his hand by itself
    nudge();
  }

  function blocked(): Reason | null {
    if (!deps.supported()) return "unsupported";
    if (!on()) return "off";
    const g = setup.grants();
    if (g && !(g.ax && g.screen)) return "permission";
    if (isLocked()) return "locked";
    return isStopped() ? "stopped" : null;
  }

  /** Every check, in the plan's order; the first that hits wins. Takes the lock, or a place in the queue. */
  function check(agent: Agent, behind: boolean): Refusal | null {
    sync();
    const why = blocked();
    if (why) return refusal(why);
    const n = lock.take(agent);
    holderChanged();
    if (n > 0) return refusal("busy", { name: lock.holder()?.name, n });
    return asks.open() ? refusal("asking") : isPaused(behind) ? refusal("paused") : null;
  }

  /** The same checks after a wait on the helper. The lock is not taken anew: whoever lost it must look again. */
  function recheck(turn: Turn): Refusal | null {
    const { agent, was } = turn;
    sync();
    const why = blocked();
    if (why) return refusal(why);
    const holder = lock.holder();
    if (epoch !== was.epoch || !holder) return refusal("see-first");
    if (holder.id !== agent.id) return refusal("busy", { name: holder.name, n: lock.queue().findIndex((a) => a.id === agent.id) + 1 || lock.queue().length + 1 });
    if (asks.open()) return refusal("asking");
    if (isPaused(isBehind(turn))) return refusal("paused");
    if (breaks !== was.breaks) return refusal(broken);
    return isBehind(turn) || hands === was.hands ? null : refusal("paused"); // his quiet time may be over while it waited for its turn
  }

  /** What a failed call means for everybody, and what this agent reads. `act`: what was asked for; of a `file` no text that may hold its path is logged or told. */
  function failed(m: HelperMethod, err: unknown, turn: Turn, act?: Act): Refusal {
    sync();
    if (epoch !== turn.was.epoch) return refusal(blocked() ?? "see-first");
    const code = err instanceof HelperError ? err.code : "helper";
    const { typed, near, partly, began, answered } = err instanceof HelperError ? err : ({} as Partial<HelperError>);
    const path = act?.verb === "file" ? act.path : undefined;
    const count = countOf(act?.verb, typed);
    // What the helper says of a `read` may quote the text it was reading.
    if (code === "helper") console.error(`desktop: ${m}: ${path === undefined && m !== "read" ? errorText(err) : code}`);
    const what = path !== undefined && mayQuote(errorText(err), path) ? undefined : errorText(err);
    if (code === "paused") pause(isBehind(turn));
    if (code === "see-first" || (code === "changed" && m !== "act" && m !== "probe")) forget(); // our own `act` tries again first
    if (code === "locked") screenLocked(true);
    if (code === "permission") void setup.poll().then(syncNote);
    if (code === "stopped") stop();
    if (code === "away") {
      turn.app = (err as HelperError).app ?? turn.app; // its own name, when no window was found yet
      return { ...refusal(code, { name: turn.app }), ...count, ...(began ? { began } : {}) };
    }
    // Only a search looks for a name: here the helper alone knows what is missing, as it does what went wrong when it answers, and whose window lies over it.
    const own = code === "not-found" ? m === "probe" || m === "act" : code === "covered" ? what === UNDER_OTHER_TEXT : code === "helper" && answered;
    return refusal(code, { ...count, near: path === undefined ? near : undefined, partly, began, ...(code === "bad-input" ? { what } : {}), ...(own ? { own: what } : {}) });
  }

  /** From here on this agent waits for its window. Only for a step or call that was refused for it, never for a look of our own. */
  function putAway(turn: Turn) {
    if (epoch === turn.was.epoch && breaks === turn.was.breaks && lock.holder()?.id === turn.agent.id) away.found(turn);
  }

  async function admit(agent: Agent, behind: boolean): Promise<Refusal | null> {
    sync();
    if (blocked() === "permission") await cuttable(setup.poll()).catch(() => {}); // cut by Stop: the check below says so
    const refused = check(agent, behind);
    if (refused || link.live()) return refused;
    try {
      await cuttable(link.ensure());
    } catch {
      sync();
      return refusal(blocked() ?? "helper"); // logged by the link
    }
    return check(agent, behind);
  }

  /** The last look that went out to an agent. `look` is also taken anew in the middle of a list, where the agent sees nothing of it. */
  let shownLook: Look | null = null;
  /** By agent, the window of its last look: its next list begins there. A look at a place of macOS says nothing of the windows, and one whose caller had left was shown to nobody. */
  const shownWindow = new Map<string, Shown>();
  function showed({ agent, on, gone }: Turn, { bundleId, windowId }: Shown) {
    shownLook = look;
    if (!on && !gone()) shownWindow.set(agent.id, { bundleId, windowId });
  }

  /** A new look, with its picture: the owner's page shows it, and `picture` hands it over later. It is the `same` as the last one this agent was shown only when the helper says so of the picture and the list agrees: a list alone misses too much. */
  async function take(turn: Turn, area?: { snap: string; px: Box }): Promise<{ snap: Snap } | { no: Refusal }> {
    const was = shownLook?.agent === turn.agent.id ? shownLook.snap : null;
    let got: Snap, same: true | undefined;
    try {
      ({ same, ...got } = (await request<{ snap: Snap }>("see", { image: true, ...(area ? { area } : {}), ...(was ? { since: was.id } : {}), ...pinned(turn) })).snap);
    } catch (err) {
      return { no: failed("see", err, turn) };
    }
    const no = recheck(turn);
    if (no) return { no };
    if (!turn.on && isNeverWindow({ bundleId: got.bundleId ?? "", app: got.app ?? "", title: got.title ?? "" })) return { no: refusal("never") }; // whatever the helper says
    if (same && was && isSameList(was, got)) got.same = true;
    look = { agent: turn.agent.id, snap: got, behind: isBehind(turn), on: turn.on };
    found = null; // the newest look wins: what names no place is based on this one, not on an older search
    if (got.image) seen = { image: got.image, app: got.app, at: deps.now() };
    return { snap: got };
  }

  function shown(agent: Agent, snap: Snap, withImage: boolean, on: On | undefined): ActResult {
    action = { verb: "see", name: "", app: snap.app };
    deps.audit({ verb: "see", decision: "allow", agent, app: snap.app, ...(on ? { place: on.at } : {}) });
    const { image: _image, ...rest } = snap;
    return { ok: true, snap: withImage ? snap : rest };
  }

  /** The whole screen: only to look at, so no number or pixel of it is good for an action. */
  async function screen(turn: Turn, image?: boolean): Promise<ActResult> {
    let got: ScreenView | null;
    try {
      got = visible(await request<ScreenView>("screen", image === false ? { image } : {}));
    } catch (err) {
      return failed("screen", err, turn);
    }
    const no = recheck(turn);
    if (no) return no;
    if (!got) {
      console.error("desktop: screen: the helper's answer could not be read");
      return refusal("helper");
    }
    action = { verb: "see", name: "", app: "" };
    deps.audit({ verb: "see", decision: "allow", agent: turn.agent, place: "screen" });
    return { ok: true, screen: got };
  }

  const goodFor = (turn: Turn, made: { behind: boolean; on?: On }) => (!made.behind || isBehind(turn)) && made.on?.at === turn.on?.at;
  const lookedOn = (turn: Turn, id: string | undefined): On | undefined => (!isBehind(turn) && look?.agent === turn.agent.id && look.snap.id === id ? look.on : undefined);
  /** Behind, only a look of the very window the turn works in. */
  const sameWindow = ({ behind }: Turn, snap: Snap) => behind === undefined || (typeof behind === "object" && behind.windowId === snap.windowId);
  const lookOf = (turn: Turn, id: string | undefined): Snap | null => (look?.agent === turn.agent.id && look.snap.id === id && goodFor(turn, look) && sameWindow(turn, look.snap) ? look.snap : null);
  const foundFor = (turn: Turn): string | null => (found && goodFor(turn, found) ? found.id : null);

  async function see(turn: Turn, withImage: boolean, area?: { snap: string; px: Box }): Promise<ActResult> {
    if (area && !lookOf(turn, area.snap)?.view) return refusal("see-first");
    const got = await take(turn, area);
    if ("no" in got) return got.no;
    showed(turn, got.snap);
    return shown(turn.agent, got.snap, withImage, turn.on);
  }

  /** The window at the end of a list: it goes out to the agent with the list's answer. */
  async function takeLast(turn: Turn): ReturnType<typeof take> {
    const got = await take(turn);
    if (!("no" in got)) showed(turn, got.snap);
    return got;
  }

  /** A call in front that names a look made behind: its numbers and pixels belong to another window. */
  function misplaced(agent: Agent, call: AgentCall): Refusal | null {
    const id = call.do === "act" ? call.act.snap : call.do === "run" ? call.snap : call.do === "see" ? call.area?.snap : undefined;
    if (!look?.behind || look.agent !== agent.id || look.snap.id !== id) return null;
    return refusal("bad-input", { what: `That look was made behind other windows. Add --behind "${look.snap.app}"${call.do === "see" ? "" : " to desktop do"}.` });
  }

  /** The agent's last look and its picture. Never a new one: that has other numbers than those the agent has read. */
  function picture(agent: Agent): ActResult {
    sync();
    const why = blocked();
    if (why) return refusal(why);
    if (look?.agent !== agent.id || !look.snap.image) return hinted(agent.id, { ...refusal("see-first"), message: NO_LOOK });
    lock.touch(agent); // a look is only kept while its agent holds the Mac
    return shown(agent, look.snap, true, look.on);
  }

  /** Where the helper looks for an action and does it: a `clear` has no window, wherever its agent works. */
  const pinnedFor = (turn: Turn, a: Act) => (a.verb === "clear" ? {} : pinned(turn));
  /** The place an action counts for in the audit. */
  const placeFor = ({ on }: Turn, a: Act): Pick<DesktopAudit, "place"> => (on && a.verb !== "clear" ? { place: on.at } : {});

  /** What lies at the action's place now, for this turn only. crop: with the picture for a question; view: with those for the second look. */
  async function probed(turn: Turn, a: Act, picture?: "crop" | "view"): Promise<{ probe: Probe } | { no: Refusal }> {
    if (isStale(turn, a)) return { no: refusal("see-first") };
    try {
      return checked(turn, a, (await request<{ probe: Probe }>("probe", { act: a, ...(picture ? { [picture]: true } : {}), ...pinnedFor(turn, a) }, picture ? CROP_TIMEOUT_MS : undefined)).probe);
    } catch (err) {
      return { no: failed("probe", err, turn, a) };
    }
  }

  /** A `clear` needs no look: it names nothing on the screen. */
  const isStale = (turn: Turn, a: Act) => a.verb !== "clear" && a.snap !== foundFor(turn) && !lookOf(turn, a.snap);
  /** What every look at an action's place has to pass, whichever message brought it. */
  function checked(turn: Turn, a: Act, raw: Probe): { probe: Probe } | { no: Refusal } {
    let probe: Probe;
    try {
      probe = a.verb === "clear" ? { ...raw, app: ZONE_NAME.notifications } : located(turn, raw);
    } catch (err) {
      return { no: failed("probe", err, turn, a) };
    }
    const no = recheck(turn) ?? (isStale(turn, a) ? refusal("see-first") : turn.gone() ? nobodyWaits() : null);
    if (no) return { no };
    if (a.verb === "clear") return { probe }; // the program at work and the end of a drag say nothing about it
    if (turn.pid !== undefined && probe.pid !== turn.pid) return { no: refusal(isNeverWindow(probe) ? "never" : "other-app") };
    const wanted = turn.end, { end } = probe;
    if (!wanted) return { probe };
    if (!end) return { no: refusal("helper") }; // without it nobody can judge where the drag ends
    const other = (wanted.at !== "menubar" && end.pid !== wanted.pid) || (wanted.at === "window" && end.windowId !== wanted.windowId); // each icon in the menu bar has a program of its own
    return other ? { no: refusal("changed") } : { probe };
  }

  /** The second look's word on a press; null when it has none, and the owner is asked. Whatever ends the work ends it too. */
  async function secondWord(turn: Turn, a: Act, probe: Probe): Promise<Consequence | null> {
    const question = pressOf(a, probe);
    const word = question && (await heard(turn, "second look", (signal) => deps.second.ask(question, signal)));
    return isConsequence(word) ? word : null;
  }

  async function heard(turn: Turn, what: string, ask: (signal: AbortSignal) => Promise<unknown>): Promise<unknown> {
    const mine = (looking = { turn, end: new AbortController() }), { signal } = mine.end;
    try {
      const ended = new Promise<null>((resolve) => signal.addEventListener("abort", () => resolve(null)));
      return await Promise.race([ask(signal), ended]);
    } catch (err) {
      console.error(`desktop: ${what}: ${errorText(err)}`);
      return null;
    } finally {
      if (looking === mine) looking = null;
    }
  }

  /** The owner's own messages to this agent, or the words of his quick order. */
  function hisWords({ id }: Agent): { text: string; at: number }[] {
    try {
      const order = handed.get(id);
      return (order ? [{ text: order.words(), at: order.at }] : deps.asked.said(id)).filter((s) => ownWords(s.text));
    } catch (err) {
      console.error(`desktop: read the owner's words to ${id}: ${errorText(err)}`);
      return [];
    }
  }

  /** What already happened in this agent's chat; null: nobody knows, so he is asked. */
  function pastOf({ id }: Agent): PastStep[] | null {
    try {
      return deps.asked.past(id);
    } catch (err) {
      console.error(`desktop: read what already happened for ${id}: ${errorText(err)}`);
      return null;
    }
  }

  function keepPast({ id }: Agent, how: PastStep["how"], step: StepPlace | null) {
    if (!step || settings().asks !== "risky") return;
    try {
      deps.asked.keep(id, { how, ...step });
    } catch (err) {
      console.error(`desktop: keep what happened for ${id}: ${errorText(err)}`);
    }
  }

  /** He wrote again after his last No: only then can an order of his reach a step he refused. */
  function wroteSinceNo(agent: Agent): boolean {
    const no = pastOf(agent)?.findLast((p) => p.how === "no");
    return no !== undefined && hisWords(agent).some((s) => s.at > no.at);
  }

  /** One action, alone or as a step of a list. The agent must look again only when its target would not hold still. */
  async function act(turn: Turn, given: Act, options: ActOptions = {}): Promise<Acted> {
    const differed = new Set<string>();
    const r = await tried(turn, given, options, differed);
    if (differed.size) console.warn(`desktop: looked again: ${[...differed].join(", ")}`);
    if ("refused" in r && r.refused === "changed") forget();
    return r;
  }

  /** Probed, checked, judged, sent; all of it again while the target changes and nothing went out. `differed` gets the names of what did. */
  async function tried(turn: Turn, given: Act, { claim, set, relook, send, unique, first: seen = {}, tidy: tidying, probe: searched }: ActOptions, differed: Set<string>): Promise<Acted> {
    const { agent, was } = turn;
    let whole = given;
    /** What goes out in one message: all of it, or a part of a drawing. */
    const part = (i: number): Act => (send && whole.verb === "draw" ? { ...whole, strokes: send.parts[i]!.strokes } : whole);
    let first = searched ? checked(turn, given, searched) : await probed(turn, part(0));
    if (relook && "no" in first && ["changed", "see-first"].includes(first.no.refused) && !recheck(turn) && !turn.gone()) {
      const got = await take(turn);
      if ("no" in got) return got.no;
      whole = { ...whole, snap: got.snap.id };
      first = await probed(turn, part(0));
    }
    if ("no" in first) return first.no;
    // The keys are judged by where they go once they have arrived there: a menu item may still be opening its field.
    for (const until = deps.now() + FIELD_MS; deps.now() < until && missesField(whole, first.probe, asks.yes(), agent); ) {
      await nap(FIELD_GAP_MS);
      const end = recheck(turn) ?? (turn.gone() ? nobodyWaits() : null);
      if (end) return end;
      first = await probed(turn, part(0));
      if ("no" in first) return first.no;
    }
    // Between a verdict and what follows from it nothing waits.
    const aim = first.probe;
    /** The newest one: only this is judged, shown to the owner and pressed. */
    let probe = aim;
    const good = asks.yes(); // his Yes serves every try of this one action
    const place = placeFor(turn, whole), clears = whole.verb === "clear";
    const no = (reason: Reason, what?: string) => {
      deps.audit({ verb: whole.verb, decision: "deny", agent, app: actedIn(probe), ...place, note: reason });
      return refusal(reason, { what });
    };
    /** What makes it the thing the agent meant, besides its place: never the address in a field, and the texts around it only for a vague name. */
    const traits = (p: Probe): string => {
      const placed = whole.verb !== "key" && whole.verb !== "type" && whole.verb !== "choose" && whole.verb !== "window" && whole.verb !== "file";
      const vague = [nameOf(p.target), p.to ? nameOf(p.to) : "", p.effect ?? ""].some(isVague); // "OK" is another one in another dialog
      const thing = (t?: Target) => t && [t.role, t.subrole, nameOf(t), t.help, t.trash, t.id ?? null, unique ? null : (t.row ?? (placed ? t.context : null)), vague ? t.context : null];
      return JSON.stringify([p.pid, p.owner?.bundleId ?? null, p.opens ?? null, thing(p.target), thing(p.to), p.end ? [p.end.pid, p.end.windowId] : null, p.panel ? [p.panel.kind, p.panel.button, !!p.panel.own, p.panel.folders ?? null] : null, p.paths ?? null, p.effect ?? null, set === undefined ? (p.on ?? null) : null]);
    };
    /** Still what the agent meant: the only thing that is asked about or pressed. */
    const aimed = () => (seen.meant ??= traits(probe)) === traits(probe) && probe.spot === aim.spot;
    /** The title he saw, once a part of a drawing went out with his Yes. */
    let yesTitle: string | undefined;
    /** The second look's last word, and what it was about: the place with its title, and the warnings around it. */
    let word: { place: string; warned: string[]; leads: Consequence | null } | undefined;
    /** A part of the drawing went out: it changes the title and what lies under the next part. */
    let drawn = false;
    /** How many second looks there were, and how long they took: that is not the target's changing. */
    let looks = 0, lookedMs = 0;
    /** Whether he ordered it in his own messages, and the very step that was asked about. It ends with this action. */
    let ordered: { step: string; asked: boolean } | undefined, checks = 0;
    const stepIs = (key: string, step: OrderedStep) => JSON.stringify([key, probe.hash, probe.title, step]);
    /** What the order check is asked about it; null: this goes to the owner. */
    const orderOf = (r: Extract<Settled, { ask: unknown }>) => (settings().asks === "risky" ? orderedStep(whole, probe, r, claim) : null);
    const about = () => ({ place: JSON.stringify([probe.hash, probe.title]), warned: [probe.target, probe.to].flatMap((t) => (t ? warnings(t.context, !drawn) : [])) });
    /** Its word holds while nothing new is said around the same place. A clock that changes around a button costs no new look. */
    const holds = (w: NonNullable<typeof word>, now = about()) => (drawn || w.place === now.place) && now.warned.every((s) => w.warned.includes(s));
    /** Every rule on `probe`, then the witnesses. `lean`: it may go only while what is around the target stays the same too. `lost`: not what was meant. `look`: the second look is to be asked. */
    const weigh = (): { end: { ok: true; note: string } | Refusal } | ({ key: string } & Extract<Settled, { ask: unknown }>) | { look: true } | { lean: boolean; yes: boolean; said: Pick<DesktopAudit, "leads" | "by"> } | { lost: true } => {
      let key: string;
      let yes = good, refused = false;
      let verdict: Judged;
      if (clears && probe.notifications === 0) return { end: { ok: true, note: NO_NOTIFICATIONS } };
      try {
        if (!aimed() && !probe.target.secure) return { lost: true }; // a password field ends it at once
        key = askKey(agent, whole, probe);
        if (yesTitle !== undefined) {
          if (probe.title !== yesTitle) return { end: refusal("changed") };
          yes = new Set([key]); // the drawing itself changes the texts around it
        }
        refused = asks.refused(key);
        verdict = refused && (tidying || settings().asks !== "risky" || !wroteSinceNo(agent)) ? { refuse: "denied" } : judge(whole, probe, yes, agent);
      } catch {
        return { end: no("helper") }; // a probe the rules cannot read; its text is not logged, it may quote the screen
      }
      if ("refuse" in verdict) return { end: no(verdict.refuse, verdict.what) };
      if (set !== undefined) {
        if (probe.on === undefined) return { end: no("bad-input", NO_STATE) };
        if (!set && probe.target.role === "AXRadioButton") return { end: no("bad-input", RADIO_OFF) };
        if (probe.on === set) return { end: { ok: true, note: "already so" } };
      }
      // The one exception to "ask before text is lost": `release --close` drops what this agent typed in the very window it opened, once all of that is proven. Closing never asks the owner anything else.
      if (tidying && !("go" in verdict)) {
        const own = tidying === "discard" && whole.verb === "click" && "ask" in verdict && verdict.ask === "delete" && tidy.mayDiscard(turn, nameOf(probe.target));
        return own ? { lean: true, yes: false, said: {} } : { end: no("denied") };
      }
      const r = settled(verdict, { act: whole, probe, claim, yes: yes.has(key), choice: settings().asks, seen: word && holds(word) ? word.leads : undefined });
      if ("refuse" in r) return { end: no(r.refuse, r.what) };
      if ("look" in r) return r;
      if ("go" in r && refused) return { end: no("denied") }; // only his new order lets it go
      if ("go" in r) return { lean: r.lean ?? leansOnAround(whole, probe, yes, agent), yes: yes.has(key), said: r.by ? { leads: r.leads, by: r.by } : {} };
      const step = ordered?.asked ? orderOf(r) : null;
      if (step && ordered!.step === stepIs(key, step)) return { lean: true, yes: false, said: { ...(r.leads ? { leads: r.leads } : {}), by: "owner" } };
      const long = tooLong(whole, probe);
      return long ? { end: no("bad-input", long) } : { key, ...r };
    };
    const differ = (before: Probe) => differing(before, probe).forEach((name) => differed.add(name));
    /** Asks the second look about `probe` and keeps its word. While it thinks anything may happen: what ends the action comes back. */
    const looked = async (): Promise<Refusal | null> => {
      if (looks++ === ASK_ROUNDS) return no("changed");
      const asked = about(), since = deps.now();
      const leads = await secondWord(turn, whole, probe);
      lookedMs += deps.now() - since;
      word = { ...asked, leads };
      return recheck(turn) ?? (turn.gone() ? nobodyWaits() : null);
    };
    /** Asks whether he ordered the step himself; false: nobody is asked, or has answered about this very step. Then as `looked`: what ends the action comes back, else it is looked at anew. */
    const orderChecked = async (verdict: { key: string } & Extract<Settled, { ask: unknown }>): Promise<Refusal | boolean> => {
      const step = orderOf(verdict);
      if (!step) return false;
      const is = stepIs(verdict.key, step);
      if (ordered?.step === is) return false;
      const said = hisWords(agent), past = said.length ? pastOf(agent) : null;
      const question = past && orderQuestion(said, past, step, deps.now());
      if (!question) return false;
      if (checks++ === ASK_ROUNDS) return no("changed");
      const since = deps.now();
      const word = await heard(turn, "order check", (signal) => deps.asked.ask(question, signal));
      lookedMs += deps.now() - since;
      ordered = { step: is, asked: word === "asked" };
      return recheck(turn) ?? (turn.gone() ? nobodyWaits() : true);
    };
    /** The same, and what the rules cannot tell goes to the second look, a question to the owner: always about the probe whose picture is shown. */
    const decide = async (): Promise<{ end: Acted } | Exclude<ReturnType<typeof weigh>, { end: unknown } | { ask: unknown } | { look: unknown }>> => {
      let verdict = weigh();
      for (let round = 0; "ask" in verdict || "look" in verdict; ) {
        const second = "look" in verdict;
        if (!second && round++ === ASK_ROUNDS) return { end: no("changed") };
        const again = await probed(turn, part(0), second ? "view" : "crop"); // the pictures are taken only now
        if ("no" in again) return { end: again.no };
        const before = probe;
        probe = again.probe;
        verdict = weigh();
        if (second && "look" in verdict) {
          const end = await looked();
          if (end) return { end };
          verdict = weigh();
        } else if (!second && "ask" in verdict && probe.hash === before.hash) {
          const end = await orderChecked(verdict);
          if (!end && asks.refused(verdict.key)) return { end: no("denied") }; // he wrote since, but not that
          if (!end) return { end: { ok: false, held: openQuestion(turn, whole, verdict, probe) } };
          if (end !== true) return { end };
          round--; // it has its own limit
        }
        if (!second || probe.hash !== before.hash) differ(before);
      }
      return verdict;
    };

    let goes = await decide();
    if ("end" in goes) return goes.end;
    asks.voidYes(); // this one is spent, any other was for the screen before it
    /** Notifications a `clear` closed, also one that broke off. */
    let closed: number | undefined;
    const log = (typed?: number, note?: Reason) => deps.audit({ verb: whole.verb, decision: "allow", agent, app: actedIn(probe), ...place, ...("said" in goes ? goes.said : {}), ...(typed === undefined ? {} : { typed }), ...(closed === undefined ? {} : { closed }), ...(note ? { note } : {}) });
    /** It went out, maybe only in part: on his word it is used up now. */
    let kept = false;
    const ran = () => {
      if (kept || "lost" in goes || !("said" in goes) || !(goes.yes || goes.said.by === "owner")) return;
      kept = true;
      keepPast(agent, "done", pastStep(whole, probe));
    };
    let count: Count = {};
    /** `unconfirmed`: of any part that went out. The rest is of the last one; `other` ends the action at once. */
    let unconfirmed = false, other = false;
    let proof: string | undefined, from: Front | null | undefined;
    /** What a closing window asks: it goes back to the agent, and nowhere else. */
    let asked: string | undefined;
    const maybe = clears ? MAYBE_CLEARED : MAYBE_DONE;
    for (let i = 0; i < (send?.parts.length ?? 1); i++) {
      /** Nothing of this part went out, but the parts before it did. */
      const over = (r: Refusal): Refusal => {
        log(count.typed, r.refused);
        return i > 0 ? begun(r) : r;
      };
      /** Judges a newer look; what ends the action comes back. */
      const rejudge = async (next: Probe): Promise<Acted | null> => {
        probe = next;
        const verdict = i > 0 ? weigh() : await decide();
        if ("ask" in verdict || "look" in verdict) return over(refusal("changed")); // no question in the middle of a drawing
        if ("end" in verdict) return i > 0 && "refused" in verdict.end ? over(verdict.end) : verdict.end;
        goes = verdict;
        return null;
      };
      if (i > 0) {
        const next = await probed(turn, part(i));
        const end = "no" in next ? over(next.no) : await rejudge(next.probe);
        if (end) return end;
        if ("lost" in goes) return over(refusal("changed"));
      }
      const until = deps.now() + AGAIN_MS - lookedMs;
      for (let tries = 0; ; ) {
        if (!("lost" in goes)) {
          show(turn, whole.verb, shownName(whole, probe), actedIn(probe));
          acting = turn;
          if (!tidying && !clears) tidy.acted(turn, whole);
          try {
            const fields = { act: part(i), expect: probe.hash, ...(goes.lean ? { around: probe.around ?? "" } : {}), ...(set === undefined ? {} : { set }), ...(send ? { gapMs: send.gapMs } : {}), ...pinnedFor(turn, whole) };
            const sent = await request<{ typed?: number; outcome?: string; proof?: string; same?: boolean | null; confirmed?: boolean; asks?: unknown; was?: Front | null }>("act", fields, send?.parts[i]!.timeoutMs ?? actLimitMs(part(i)));
            count = countOf(whole.verb, sent.typed);
            if (clears) closed = sent.typed ?? 0;
            ({ proof, was: from } = sent);
            asked = askedText(sent.asks);
            const { outcome, same } = sent;
            if (outcome !== undefined) { // "sent": nothing could be read back, so nothing was compared; a word not known here is no proof
              other = outcome === "other";
              unconfirmed ||= outcome !== "done";
            } else { // an older helper
              other = same === false;
              unconfirmed = sent.confirmed === false || (isBehind(turn) && same === null); // a field that cannot be read back
            }
            break;
          } catch (err) {
            let r = failed("act", err, turn, whole);
            if (clears) {
              if (r.refused === "helper") r = recheck(turn) ?? r; // ended for his hand, see `pause`
              if (err instanceof HelperError) closed = err.typed;
            }
            // After a Stop `r` no longer says it: only an answer of the helper itself can say that nothing had begun.
            const silent = err === CUT || !(err instanceof HelperError) || (err.code === "helper" && !err.answered);
            const sent = silent || err.began || !!(r.typed || r.presses || closed);
            if (sent) ran();
            if (sent || r.refused !== "changed") {
              log(r.typed, r.refused);
              if (r.refused === "helper") {
                forget();
                if (silent) return { ...halfDone(counted(r)), began: true, ...(clears ? { message: `The ${DESKTOP_NAME} helper stopped answering. ${MAYBE_CLEARED}` } : {}) };
              }
              return sent || i > 0 ? begun(r, maybe) : r;
            }
          } finally {
            acting = null;
          }
        }
        // Nothing went out, so it is looked at and judged anew.
        let next: Awaited<ReturnType<typeof probed>>;
        do {
          if (tries++ > 0) await nap(AGAIN_GAP_MS);
          const end = recheck(turn) ?? (turn.gone() ? nobodyWaits() : deps.now() >= until + lookedMs ? refusal("changed") : null);
          if (end) return over(end);
          next = await probed(turn, part(i));
          if ("no" in next && next.no.refused !== "changed") return over(next.no);
          if ("no" in next) differed.add("window");
        } while ("no" in next);
        const before = probe;
        const end = await rejudge(next.probe);
        differ(before);
        if (end) return end;
      }
      ran();
      drawn = true;
      if (i === 0 && "yes" in goes && goes.yes) yesTitle = probe.title;
      sync();
      if (epoch !== was.epoch) {
        log(count.typed);
        return begun(refusal(blocked() ?? "see-first", count), maybe);
      }
      lock.touch(agent);
      if (other) {
        log(count.typed, "not-as-typed");
        return begun(refusal("not-as-typed", count));
      }
    }
    log(count.typed);
    asks.tellOnce(agent.id); // it went on: an older No is no news any more
    if (clears) {
      const now = await probed(turn, whole), left = "no" in now ? undefined : now.probe.notifications; // the helper does not say how many stayed
      return { ok: true, note: clearedText(closed ?? 0, left ?? null) };
    }
    const comes = comesAfter(whole, probe);
    return {
      ok: true, ...count, ...(unconfirmed ? { unconfirmed: true } : proof === undefined ? {} : { proof }),
      ...(comes ? { comes, from } : unconfirmed ? {} : { wrote: staysInField(whole, probe) }), ...(asked === undefined ? {} : { asks: asked }),
    };
  }

  /** Ends what the helper does for this turn right now and lets go of the button. Not a Stop: the next request works. */
  function cancel(turn: Turn) {
    if (looking?.turn === turn) looking.end.abort();
    if (acting !== turn) return;
    acting = null; // once is enough
    link.live()?.call("cancel").catch((err) => console.error(`desktop: cancel: ${errorText(err)}`));
  }

  const begun = (r: Refusal, maybe = MAYBE_DONE): Refusal => ({ ...r, message: `${r.message} ${maybe}`, began: true });

  function show({ step }: Turn, verb: NonNullable<DesktopStatus["action"]>["verb"], name: string, app: string) {
    action = { verb, name, app, ...(step ? { step } : {}) };
  }

  /** Asks the owner; what the agent gets back has no picture and no detail. */
  function openQuestion(turn: Turn, a: Act, { key, ask: risk, name, leads, by, closes }: { key: string } & Extract<Settled, { ask: unknown }>, probe: Probe): Ask {
    const { agent } = turn;
    const told = detailOf(a, probe);
    const app = actedIn(probe);
    const { crop, detail, ...held } = asks.ask({ key, agent, verb: a.verb, risk, ...(closes ? { leads: closes, closes } : leads ? { leads } : {}), name, app, ...(told ? { detail: told } : {}), ...(probe.crop ? { crop: probe.crop } : {}) });
    askedAbout = { id: held.id, step: pastStep(a, probe) };
    drawnOn = null;
    deps.audit({ verb: a.verb, decision: "ask", agent, app, ...placeFor(turn, a), note: risk, ...(by ? { leads, by } : {}) });
    syncNote();
    drawCard();
    return held;
  }

  async function waitFor(agent: Agent): Promise<ActResult> {
    sync();
    if (blocked() === "permission") await cuttable(setup.poll()).catch(() => {}); // as in admit
    sync();
    if (!blocked() && asks.tellOnce(agent.id)) return refusal("denied");
    // A window that is away comes first. Then a kept rest is what goes on after the wait, whatever was looked at since.
    const isAway = away.app(agent.id) !== null;
    const no = check(agent, isAway || (runs.rests(agent.id) ? runs.behind(agent.id) !== undefined : askedBehind.has(agent.id)));
    if (no) return no;
    if (!isAway) return { ok: true };
    runs.keep(agent.id); // the owner may leave the window away for as long as he likes
    return (await away.waits(agent)) ?? { ok: true };
  }

  /** Whether a window that was put away is on the screen again. It only reads and answers: by now the agent may do something else, or be gone. */
  async function lookFor(agent: Agent, behind: NonNullable<Turn["behind"]>, app: string): Promise<Refusal | null> {
    const turn: Turn = { agent, was: mark(), gone: () => false, behind, app };
    try {
      await request("front", pinned(turn));
    } catch (err) {
      if (!(err instanceof HelperError) || err.code !== "changed") return failed("front", err, turn);
      return recheck(turn) ?? (ended(err) ? refusal("bad-input", { what: `"${app}" is not running.` }) : refusal("changed")); // the look of before stays: it may be a moment only
    }
    return recheck(turn);
  }

  /** Closes what this agent opened while it holds the Mac. Never throws, and never takes longer than TIDY_MS. What it reads comes back. */
  async function tidied(agent: Agent, close: boolean): Promise<ActResult> {
    const report = newReport();
    let over = false;
    const turn: Turn = { agent, was: mark(), gone: () => over };
    const work = inTurn(turn, async () => {
      if (over) return;
      await cuttable(link.ensure());
      turn.was = mark();
      await tidy.run(turn, close, report);
    }).catch((err) => console.error(`desktop: close what ${agent.id} opened: ${errorText(err)}`));
    let off = () => {};
    await Promise.race([work, new Promise<void>((resolve) => (off = deps.after(TIDY_MS, resolve)))]);
    off();
    over = true;
    if (acting?.agent.id === agent.id) cancel(acting);
    return released(agent, close, report);
  }
  /** Always ok: the Mac is free, also while the agent has to decide about its text. */
  function released(agent: Agent, close: boolean, report = newReport()): ActResult {
    const { lines, undecided } = tidy.words(agent.id, report, close);
    return { ok: true, ...(lines.length ? { tidied: lines } : {}), ...(undecided ? { undecided } : {}) };
  }

  /** For an agent that never released. While the Mac is in use nothing is done. */
  async function late(agent: Agent): Promise<void> {
    const free = () => {
      sync();
      return !blocked() && (lock.holder()?.id ?? agent.id) === agent.id && busy === 0 && !asks.open() && !runs.waits() && !isPaused(false);
    };
    if (!free()) return;
    wake();
    await link.ensure();
    if (!free()) return;
    lock.take(agent);
    holderChanged();
    await tidied(agent, false);
    letGo(agent);
  }

  function letGo(agent: Agent) {
    lock.release(agent);
    holderChanged();
    syncNote();
  }

  function release(agent: Agent, close: boolean, keep: boolean): ActResult | Promise<ActResult> {
    sync();
    if (!deps.supported() || !on()) return refusal(deps.supported() ? "off" : "unsupported");
    const q = asks.open();
    if (q?.agent.id === agent.id) {
      asks.drop();
      closeCard(q.id);
    }
    if (acting?.agent.id === agent.id) cancel(acting);
    runs.drop(agent.id);
    askedBehind.delete(agent.id);
    workers.delete(agent.id);
    handed.delete(agent.id);
    away.drop(agent.id);
    if (keep) tidy.keep(agent.id);
    else if (!close) tidy.named(agent.id);
    const free = (lock.holder()?.id ?? agent.id) === agent.id;
    if (!free || blocked() || !tidy.has(agent.id, close)) {
      letGo(agent);
      tidy.renew(agent);
      return released(agent, close);
    }
    lock.take(agent);
    holderChanged();
    interrupt("see-first"); // a list of its own that still runs ends now
    return tidied(agent, close).then((told) => {
      letGo(agent);
      tidy.renew(agent);
      return told;
    });
  }

  /** Its request was closed: nothing is done for it, and nobody reads this. */
  const nobodyWaits = () => refusal("see-first");

  /** The command only knows a role; the owner knows the call name. */
  function known({ id, name }: Agent): Agent {
    try {
      const called = deps.nameOf({ id, name });
      logOnce("read the agent's name", null);
      return { id, name: called };
    } catch (err) {
      logOnce("read the agent's name", err);
      return { id, name };
    }
  }

  /** `signal`: the command stopped waiting. An action on its way ends then; a look runs to its end. `words`: the owner's, of the quick order this belongs to; only this app hands them over. */
  async function agentCall(call: AgentCall, signal?: AbortSignal, words?: () => string): Promise<ActResult> {
    if (on()) wake();
    const agent = known(call.agent);
    if (call.do === "release") return release(agent, call.close === true, call.keep === true);
    tidy.renew(agent);
    if (call.do === "act") tidy.loosen();
    if (call.do === "yes") return answerAsManager(call);
    if (call.do === "wait") return waitFor(agent);
    const by = deps.now() + ANSWER_MS;
    if (call.do === "more") {
      sync();
      return runs.more(agent, call.run, call.after, by, signal);
    }
    if (call.do === "picture") return (await runs.settled(agent, by, signal)) ?? picture(agent);
    const wholeScreen = call.do === "look" && call.what === "screen";
    const behind = call.do === "run" || call.do === "see" || (call.do === "look" && call.what !== "screen") ? call.behind : call.do === "rest" ? runs.behind(agent.id) : undefined;
    sync();
    const wrong = behind === undefined ? misplaced(agent, call) : null;
    if (wrong) return wrong;
    if (behind !== undefined) askedBehind.add(agent.id);
    else if (!wholeScreen && (call.do !== "rest" || runs.rests(agent.id))) { // a `--rest` with nothing kept says nothing about front or behind, nor does a look at everything
      askedBehind.delete(agent.id);
      workers.delete(agent.id);
    }
    const turn: Turn = { agent, was: mark(), gone: () => signal?.aborted === true, behind, app: behind };
    /** A refusal behind sends the agent to the look behind, never to the window in front. */
    const told = (r: ActResult): ActResult => (r.ok || turn.behind === undefined ? r : lookBehind(r, turn.app!));
    const refused = await admit(agent, behind !== undefined);
    if (refused) return told(refused);
    const isNew = call.do === "look" || (call.do === "run" ? needsNew(call.steps) : call.do === "act" && isNewAct(call.act));
    const needed = call.do === "run" ? listSpeaks(call.steps) : call.do === "act" ? speaksFor(call.act) : SPEAKS;
    if (isNew && link.speaks() < needed) return tooOld("helper", OLD_HELPER);
    if (call.do === "run" || call.do === "act" || call.do === "rest") {
      // An order he was asked about while it works is older than his answer.
      if (!words) handed.delete(agent.id);
      else if (handed.get(agent.id)?.words !== words) handed.set(agent.id, { words, at: deps.now() });
    }
    if ((call.do === "run" || call.do === "act") && settings().asks === "risky") { // with another choice nothing asks them
      deps.second.warm();
      if (hisWords(agent).length) deps.asked.warm();
    }
    if (call.do === "run") {
      const { steps, shown = shownWindow.get(agent.id) ?? null } = call;
      return runs.start(agent, { ...call, steps: withoutNeeds(steps), shown }, by, signal);
    }
    if (call.do === "rest") return runs.rest(agent, by, signal);
    const work = async (): Promise<ActResult> => {
      if (signal?.aborted) return nobodyWaits();
      const no = check(agent, isBehind(turn));
      if (no) return no;
      turn.was = { ...mark(), hands: turn.was.hands }; // his hand since it was asked for ends it, also when a list behind ran for longer than his quiet time
      const late = recheck(turn);
      if (late) return late;
      if (call.do === "see") return (isBehind(turn) ? await runs.bind(turn) : null) ?? (call.calm ? await runs.calm(turn) : null) ?? see(turn, call.image, call.area);
      if (call.do === "look") return call.what === "screen" ? screen(turn, call.image) : (await runs.openPlace(turn, call.what, by)) ?? see(turn, call.image);
      const left = () => cancel(turn);
      signal?.addEventListener("abort", left);
      const { act: only, claim } = call as Extract<AgentCall, { do: "act" }>; // the only one left; TypeScript cannot rule out "release" | "wait"
      turn.on = lookedOn(turn, only.snap);
      try {
        const r = await act(turn, only, { claim });
        if (!r.ok) return r;
        const { comes: _comes, from: _from, wrote: _wrote, ...rest } = r; // for a list only
        return rest;
      } finally {
        signal?.removeEventListener("abort", left);
      }
    };
    return told(await inTurn(turn, async () => {
      const got = await work();
      if ("refused" in got && got.refused === "away" && !got.elsewhere) putAway(turn); // in its own turn: the next one of this agent finds out anew
      return got;
    }));
  }

  /** One after the other. A Stop ends the wait of the running one, so the others are answered at once too. */
  function inTurn<T>(turn: Turn, work: () => Promise<T>): Promise<T> {
    const mine = tail.then(async () => {
      busy++;
      running = turn;
      away.drop(turn.agent.id); // this call finds out anew
      try {
        return await work();
      } finally {
        busy--;
        running = null;
        const works = worksOf(turn);
        if (works && askedBehind.has(turn.agent.id)) workers.set(turn.agent.id, works);
      }
    });
    tail = mine.catch(() => {}); // its own caller gets the error
    return mine;
  }

  const foundIn = (turn: Turn, id: string) => void (found = { id, behind: isBehind(turn), on: turn.on });
  const tidy = createTidy({ deps, mark, recheck, request, act, late, found: foundIn, busy: () => busy > 0, watched: () => watch.since(link.live()) });
  const runs = createRuns({
    deps, mark, recheck, inTurn, request, cuttable, failed, act, cancel, take: takeLast, lookOf, show, blocked, putAway, tidy,
    newest: (turn) => foundFor(turn) ?? lookOf(turn, look?.snap.id)?.id ?? null,
    found: foundIn, lookedOn, speaks: () => link.speaks(),
    touch: (agent) => lock.touch(agent), hinted,
  });

  // ---- on and off ----

  function install(): Promise<EnableResult> {
    return (installing ??= deps.enable().finally(() => (installing = null)));
  }

  async function enable(): Promise<EnableResult> {
    sync();
    if (!deps.supported()) return { ok: false, why: "unsupported", detail: `${DESKTOP_NAME} needs a Mac with macOS 14 or newer.` };
    if (!deps.supervised()) return { ok: false, why: "no-service", detail: `${DESKTOP_NAME} needs the dashboard to run as a service on this Mac.` };
    if (on() && lock.holder()) return { ok: true }; // a new helper now would cut the agent's work
    const { enabled, broken } = settings();
    link.close();
    const r = await install();
    if (!r.ok) return r;
    resetFailed = false;
    if (!enabled && !broken) justEnabled = true; // turning on what is on never lifts a Stop
    link.close(); // one made during the install would not count as the first
    sync();
    wake();
    connect();
    return r;
  }

  /** The Stop stays, also after turning on again (see `opened`). Throws when the helper could not be removed. */
  async function disable(): Promise<DisableResult> {
    if (!deps.supported()) return { ok: true };
    stop();
    disabling = true;
    try {
      await stopSent; // the helper's own time limit ends it
      sync();
      await installing?.catch(() => {}); // its caller gets the error; what it installed goes now
      const r = await deps.disable();
      resetFailed = !r.ok;
      return r;
    } finally {
      disabling = false;
      sync();
    }
  }

  // ---- what the page reads ----

  function state(): State {
    if (!deps.supported()) return "unsupported";
    if (!on()) return "off";
    // Before the first answer of the helper only the Stop is certain.
    if (!setup.complete() && !(setup.grants() === null && isStopped())) return "needs-grant";
    if (isLocked()) return "locked";
    if (isStopped()) return "stopped";
    if (asks.open()) return "asking";
    if (!lock.holder()) return "ready";
    return isPaused(holderBehind()) || awayFrom() ? "paused" : "working";
  }
  /** The program whose window the holder waits for; null while the owner's hand is what it waits for. */
  function awayFrom(): string | null {
    const holder = lock.holder();
    return holder && !isPaused(holderBehind()) ? away.app(holder.id) : null;
  }

  function hint(): DesktopStatus["hint"] {
    if (!deps.supported()) return null;
    if (resetFailed || (!on() && deps.resetLeft())) return "reset-failed";
    if (on()) return setup.hint();
    return deps.supervised() ? null : "no-service";
  }

  function view(): DesktopView {
    sync();
    const now = state();
    return {
      state: now, away: now === "paused" ? awayFrom() : null, grants: setup.grants() ?? { ax: false, screen: false }, lost: setup.lost(), hint: hint(),
      user: lock.holder(), since, queue: lock.queue(), action, ask: asks.open(), notDone: asks.notDone(),
      seen: seen && { at: seen.at, app: seen.app }, halted, behind: worksBehind(), asks: settings().asks,
      ...(allowCard?.choose ? { choosing: true as const } : {}),
    };
  }

  /** Its pictures keep neither the lock nor the helper. */
  const live = createLive(deps, link, {
    on, sync, worksIn, nap, logOnce,
    watch() {
      const stops = epoch, holder = lock.holder()?.id;
      return () => epoch === stops && !blocked() && lock.holder()?.id === holder;
    },
    seen: (image, app) => void (seen = { image, app, at: deps.now() }),
  });

  /** The view after asking the helper what only it knows. `here`: the owner's page on this Mac asks, so a new picture is begun for its next read. */
  async function status({ here = false } = {}): Promise<DesktopView> {
    sync();
    if (on()) {
      wake();
      if (!setup.complete() || setup.lost()) await setup.poll();
      else connect();
      if (here && !awayFrom()) live.shoot();
    }
    return view();
  }

  /** The Dock badges, for the owner's page. Not through `request()`: nothing of this watches his hand, takes the lock or minds a Stop. */
  async function badges(): Promise<unknown> {
    wake();
    const helper = await link.ensure();
    return helper.call("badges");
  }

  return {
    view, status, enable, disable, stop, allow, chooseNothing, dropChoice, answer, badges,
    agent: agentCall,
    open: (which: Which) => (wake(), setup.open(which)),
    repair: (which: Which) => (wake(), setup.repair(which)),
    /** The newest picture of a window agents work in: base64 JPEG. */
    seen: () => (sync(), seen),
    /** At the start of the dashboard: a question of the one before it is gone, its pictures go in a while. Never throws: the dashboard starts without Desktop too. */
    start() {
      try {
        sync();
        if (on()) wake();
      } catch (err) {
        console.error(`desktop: start: ${errorText(err)}`);
      }
    },
    enabled: () => on(),
    /** The live picture: the window worked in behind while there is one, else the display. */
    frame() {
      if (on()) wake();
      return live.frame();
    },
    /** Counts one live viewer until the returned function is called. */
    watching(): () => void {
      viewers++;
      if (on()) wake();
      let left = false;
      return () => {
        if (!left) viewers--;
        left = true;
      };
    },
  };
}

export type DesktopBroker = ReturnType<typeof createDesktopBroker>;

/** The one of this process. It connects and writes only when something is asked of it. */
export const desktop: DesktopBroker = createDesktopBroker(realBrokerDeps());
