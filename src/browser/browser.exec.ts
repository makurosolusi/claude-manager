import type { Caller } from "../control/control.caller.ts";
import { CliError } from "../cli.error.ts";
import { blockedOpenError, dropBlockedFailures } from "./browser.adblock.ts";
import { beforeAction, claimPointed, type BeforeAction } from "./browser.act.ts";
import { auditBrowser, errorCode, stepArg } from "./browser.audit.ts";
import { captureThumb, isNavigation } from "./browser.history.ts";
import type { LedgerResult, LedgerStep } from "./browser.ledger.ts";
import { claimHandBack, handBackNote, isReadOnly, pausedMessage, PAUSED_EXIT } from "./browser.control.ts";
import { DASHBOARD_NOTE, DASHBOARD_REFUSED, isDashboardAddress, onDashboard } from "./browser.dashboard.ts";
import type { BrowserDeps } from "./browser.deps.ts";
import { openPage } from "./browser.goto.ts";
import { withNext, loopMessage } from "./browser.hints.ts";
import { callCount, callKey, countCall, resetLoop } from "./browser.loop.ts";
import { maskRemembered, rememberSecrets } from "./browser.mask.ts";
import { observationKind, observedSignals, pageLine, pageState, renderObserved, withObserve } from "./browser.observe.ts";
import { batchCall, hiddenValues, isPasswordType, mask, parseTyping, passwordWarning } from "./browser.secret.ts";
import { parseVerb } from "./browser.verb.ts";
import { readSession, updateSession } from "./browser.registry.ts";
import { VIDEO_PROFILE } from "./browser.types.ts";

export interface ExecResult {
  code: number;
  out: string;
  err: string;
  /** The page title after a page-changing verb, so the caller need not ask again. */
  title?: string;
}

const SECRET_NOTE = "secret";
const LOOP_NOTE = "loop";
/** Launch flags claude-manager sets itself: with them an agent could start Chrome with every site allowed the camera. */
const LAUNCH_FLAGS = ["--args", "--config", "--executable-path", "--extension", "--init-script"];
/** What hands out Chrome's debugging port, which sets site permissions; `batch` would carry it past the verb check. */
const PORT_RE = /\b(?:cdp-url|connect|inspect)\b/;
const OPEN_VERBS = new Set(["open", "goto", "navigate"]);

/** Why an agent may not run this command line, or null: only the owner lets a site use the camera, microphone and so on. */
function reachesPermissions(argv: string[], verb: string): string | null {
  const flag = argv.find((a) => LAUNCH_FLAGS.includes(a.split("=")[0]!));
  if (flag) return `${flag.split("=")[0]} is not available: claude-manager sets how the browser starts, and only the owner lets a site use the camera, microphone or location.`;
  return verb === "batch" && argv.some((a) => PORT_RE.test(a)) ? "the browser's debugging port is never handed out, also not through batch." : null;
}

/**
 * Runs one agent-browser verb in a session. Read-only verbs (snapshot, get, screenshot) always run; any other verb exits
 * 75 while the owner has control. The first command after a hand-back starts with the one "Owner used this browser" note.
 * A verb that changes the page runs with `--observe` and prints the page line and what changed (browser.observe.ts).
 * The 4th identical call with no page change in between is refused (browser.loop.ts); secrets typed in the session
 * stay masked in everything it prints (browser.mask.ts).
 */
export async function execVerb(id: string, argv: string[], caller: Caller, deps: BrowserDeps, secret?: string): Promise<ExecResult> {
  const rec = readSession(id);
  if (!rec) return { code: 1, out: "", err: withNext(`no browser session ${id}; list them with \`claude-manager browser list\``) };
  const isPrivate = rec.profile === VIDEO_PROFILE;
  if (isPrivate && caller.agent) return { code: 1, out: "", err: withNext(`browser ${id} is the owner's own; agents never use it. Open your own with \`claude-manager browser open <url>\``) };
  const parsed = parseVerb(argv);
  if (parsed.sessions.some((s) => s !== id)) return { code: 1, out: "", err: withNext(`--session must be ${id} here; use the session you opened`) };
  const verb = parsed.verb;
  // Typed text (fill, type) travels on stdin through `batch`, never on argv, and is masked in everything we return.
  const typing = parseTyping(parsed, secret);
  if (secret !== undefined && !typing) throw new CliError("--secret-env and --secret-stdin work with fill and type only");
  const readOnly = parsed.known && isReadOnly(verb);
  // Typing verbs carry no argument here (stepArg's allowlist), so the vault read before this call masks it fully.
  let arg = stepArg(verb, parsed.rest.slice(parsed.verbAt + 1), rec.secrets);
  const audit = (decision: "allow" | "deny", note?: string, result?: LedgerResult, thumb?: string | null, step?: LedgerStep) =>
    auditBrowser({ verb, decision, session: id, profile: rec.profile, agent: rec.owner.agent, target: rec.url, callerId: caller.id, by: caller.id, note, result, thumb, step: { ...step, arg } });
  const barred = caller.agent && !typing ? reachesPermissions(argv, verb) : null;
  if (barred) {
    audit("deny", "blocked");
    return { code: 1, out: "", err: barred };
  }
  // The owner may look at his dashboard in a browser he took over; an agent reads or clicks nothing there (a click then exits 75 below).
  if (caller.agent && (readOnly || rec.control !== "owner") && (await onDashboard(rec, verb, readOnly, deps))) {
    audit("deny", DASHBOARD_NOTE);
    return { code: 1, out: "", err: DASHBOARD_REFUSED };
  }
  // A fill is its selector (never the text); a screenshot's path differs every time.
  const key = callKey(id, verb, typing ? [typing.verb, typing.selector] : verb === "screenshot" ? [] : parsed.rest.filter((a) => a !== "--observe"));
  // Check the control, count the call and mark the verb as running in one locked step, so a takeover cannot slip in between.
  const stamp = deps.now();
  let paused = false;
  let looped = 0;
  const marked = updateSession(id, (s) => {
    if (!readOnly && s.control === "owner") return void (paused = true);
    if (s.handBackMs != null) resetLoop(s); // the owner used the page since the last call
    if (!countCall(s, key, stamp)) looped = callCount(s, key);
    else if (!readOnly) s.acting = stamp;
  });
  if (!marked) return { code: 1, out: "", err: withNext(`browser session ${id} was closed`) };
  if (paused) {
    audit("deny", "paused");
    return { code: PAUSED_EXIT, out: "", err: pausedMessage(id) }; // exact text, and it already says what to run
  }
  if (looped) {
    audit("deny", LOOP_NOTE, undefined, undefined, { loop: looped });
    return { code: 1, out: "", err: loopMessage(verb, looped) };
  }
  try {
    const handBackMs = claimHandBack(id);
    const pointed = claimPointed(id, deps.now());
    const note = (handBackMs === null ? "" : `${handBackNote(handBackMs, (await pageState(id, deps)).url ?? rec.url)}\n`) + (pointed ? `${pointed}\n` : "");
    const typeCheck = typing && secret === undefined ? async () => isPasswordType((await deps.run(["--session", id, "get", "attr", typing.selector, "type"])).out) : null;
    // Cursor, yes-gate and narration for a verb on one element (browser.act.ts); held or refused actions stop here. Its probe
    // also says whether plain typing goes into a password field. Typing a secret makes no extra call: its path stays exactly
    // the audited one (browser.secret.ts).
    const act: BeforeAction = readOnly || secret !== undefined ? {} : await beforeAction(id, verb, typing ? [typing.selector] : parsed.rest.slice(parsed.verbAt + 1), typeCheck, deps, caller);
    const password = typeCheck ? (act.password ?? (await typeCheck())) : false;
    // A click he was asked about reads in history by the name the question used; no other page text goes there.
    if (verb === "click" && act.asked) arg = act.asked;
    if (act.stop) {
      audit("deny", act.stop.note);
      return { code: act.stop.code, out: maskRemembered(rec.secrets, note), err: act.stop.err };
    }
    const argv = withObserve(parsed.rest, verb, parsed.verbAt);
    const observe = argv !== parsed.rest;
    let r: ExecResult;
    if (typing) {
      const call = batchCall(id, typing, observe);
      const raw = await deps.run(call.argv, call.stdin);
      const hide = hiddenValues(typing, secret !== undefined, password);
      r = { code: raw.code, out: mask(raw.out, hide), err: mask(raw.err, hide) };
      if (password) r.err = `${r.err.trim() ? `${r.err.trim()}\n` : ""}${passwordWarning(typing.selector)}`;
    } else {
      const call = ["--session", id, ...argv];
      r = OPEN_VERBS.has(verb) ? await openPage(deps, call) : await deps.run(call);
    }
    if (rec.adsBlocked) {
      if (argv.includes("--observe")) r = { ...r, out: dropBlockedFailures(r.out) }; // any other output may be page text
      const target = OPEN_VERBS.has(verb) ? parsed.rest.slice(parsed.verbAt + 1).find((a) => !a.startsWith("-")) : undefined;
      const why = r.code !== 0 && target ? blockedOpenError(target) : null;
      if (why) r.err = why;
    }
    const kind = observationKind(r.out);
    const signals = observedSignals(r.out); // counted before renderObserved caps the text
    // The page changed when an observation says so; without one, any verb that is not read-only is taken to have changed it.
    const changed = r.code === 0 && (kind ? kind !== "unchanged" : !readOnly);
    const state = r.code === 0 && (!readOnly || observe) ? await pageState(id, deps) : null; // a wait is read-only but prints the page line
    const url = state ? (state.url ?? rec.url) : null;
    if (url && caller.agent && isDashboardAddress(url)) {
      // A link, a redirect or a script led there: nothing of the page is printed or kept, and onDashboard refuses what follows.
      updateSession(id, (s) => void Object.assign(s, { lastBeat: deps.now(), lastAction: verb, url }));
      audit("deny", DASHBOARD_NOTE);
      await act.spoken;
      return { code: 1, out: maskRemembered(rec.secrets, note), err: DASHBOARD_REFUSED };
    }
    if (observe && state && r.code === 0) r.out = renderObserved(r.out, pageLine(url!, state.title), [verb, typing?.selector ?? argv[parsed.verbAt + 1]].filter((w) => w && !w.startsWith("-")).join(" "));
    const done = updateSession(id, (s) => {
      s.lastBeat = deps.now();
      s.lastAction = verb;
      if (url && !isPrivate) s.url = url;
      if (state?.title && !isPrivate) s.title = state.title;
      if (typing && (secret !== undefined || password)) rememberSecrets(s, [typing.text.join(" ")]);
      if (changed) resetLoop(s);
    });
    const thumb = r.code === 0 && !readOnly && isNavigation(verb, rec.url, url) ? await captureThumb(id, deps.now(), deps) : null;
    const failed = r.code === 0 ? null : errorCode(r.code, r.err);
    audit("allow", failed ? failed.code : secret === undefined ? undefined : SECRET_NOTE, failed ? "error" : "ok", thumb, { ms: deps.now() - stamp, change: kind ?? undefined, ...signals, to: url ?? undefined, timeoutMs: failed?.ms });
    const shown = (text: string) => maskRemembered(done?.secrets, text);
    const err = r.code === 0 ? r.err : withNext(r.err.trim() || `${verb || "the command"} failed (exit ${r.code})`, r.out);
    await act.spoken;
    return { code: r.code, out: shown(note + r.out), err: shown(err), title: state?.title ?? undefined };
  } finally {
    if (!readOnly) updateSession(id, (s) => void (s.acting === stamp && (s.acting = null)));
  }
}
