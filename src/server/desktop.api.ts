import { withConfigLock } from "../config/config.apply.ts";
import { loadConfig, loadConfigSync, saveConfig } from "../config/config.store.ts";
import { OLD_DASHBOARD } from "../desktop/desktop.controls.ts";
import { badClaim } from "../desktop/desktop.claim.ts";
import { badAppName, badInput, badPlace, badSteps, BEHIND_ONLY } from "../desktop/desktop.gate.ts";
import { type Act, type ActResult, type Agent, type AgentCall, ASK_CHOICES, type AskChoice, type Box, type Claim, type DesktopStatus, type JobCall, type Needs, type Place, type Step, type Which } from "../desktop/desktop.types.ts";
import { badGoal } from "../desktop/desktop.job.words.ts";
import { whyProblem } from "../desktop/desktop.yes.ts";
import { callerOfRequest } from "./access.guard.ts";
import type { ApiModule } from "./api.routes.ts";
import { desktop, type DesktopBroker, type DesktopView } from "./desktop.broker.ts";
import { errorText } from "./desktop.deps.ts";
import { type DesktopJobs, realJobs } from "./desktop.job.ts";
import { ownerElsewhere } from "./desktop.remote.ts";
import { refusal, tooOld } from "./desktop.say.ts";
import { hostErrorResponse } from "./managers.service.ts";
import { checkAsset } from "./notes.privacy.ts";
import { fail, STATUS, trim } from "./policy.api.ts";
import { isPrivacy } from "./privacy.state.ts";
import { usesMacItself } from "./quick.facts.ts";
import { quickMode, type QuickModeStore } from "./quick.mode.ts";
import { QUICK_AGENT } from "./quick.steps.ts";
import { checkRead, checkWrite } from "./write.guard.ts";
import { DESKTOP_NAME } from "../desktop/desktop.name.ts";

// The Desktop routes (docs/plans/desktop-build-t2081.md, sections 6 and 10); every decision is made in desktop.broker.ts.
//   GET  /api/desktop         -> DesktopStatus
//   GET  /api/desktop/using   -> { working }: an agent uses the Mac; never connects to the helper or keeps it alive. For every page's menu, so without a token
//   GET  /api/desktop/seen    -> the last window picture an agent got (JPEG); let in like a note's picture
//   POST /api/desktop/enable, /disable, /stop                       -> DesktopStatus
//   POST /api/desktop/open, /repair { which: "ax"|"screen" }        -> DesktopStatus
//   POST /api/desktop/answer { id, yes }                            -> DesktopStatus; a Yes only from a paired device elsewhere
//   POST /api/desktop/allow                                         -> DesktopStatus, or 202 { card: true } on this Mac
//   POST /api/desktop/choose { ask: "risky"|"unknown"|"nothing" }   -> DesktopStatus; what he wants to be asked before; "nothing" on this Mac: 202 { card: true }
//   POST /api/desktop/agent AgentCall | JobCall                     -> ActResult, always 200; a job is not the broker's (desktop.job.ts)
// An agent, or anything else in this process, may only ask (agent), stop, turn off and say No.

const BASE = "/api/desktop";
const SEEN = `${BASE}/seen`;
const USING = `${BASE}/using`;
const ACTIONS = ["enable", "disable", "stop", "open", "repair", "answer", "allow", "choose", "agent"] as const;
type Action = (typeof ACTIONS)[number];
/** Open to every caller. "answer" is judged by what it says. */
const ANYBODY: ReadonlySet<Action> = new Set<Action>(["agent", "stop", "disable", "answer"]);
const ACCEPTED = 202;
const FORBIDDEN = 403;
const AGENT_TEXT_MAX = 100;
/** A list of 50 steps, each with a path of 200,000 characters that its line may quote once more. */
const AGENT_BODY_MAX = 24 * 1024 * 1024;
const OWNER_ONLY = `Only the owner does this, on the ${DESKTOP_NAME} page. Ask the owner.`;

/** What he wants to be asked before; a config that cannot be read asks as when nothing is stored. */
function storedAsk(): AskChoice {
  try {
    return loadConfigSync().desktop?.ask ?? "risky";
  } catch (err) {
    console.error(`dashboard: desktop: cannot read what to ask: ${errorText(err)}`);
    return "risky";
  }
}

/** "risky" is what a missing `ask` means, so it is not stored. */
async function storeAsk(ask: AskChoice): Promise<void> {
  await withConfigLock(async () => {
    const { desktop: stored, ...config } = await loadConfig();
    const enabled = stored?.enabled === true;
    const next = ask !== "risky" ? { enabled, ask } : enabled ? { enabled } : undefined;
    await saveConfig({ ...config, ...(next ? { desktop: next } : {}) });
  });
}

/** Replaced in tests. */
export const desktopApiDeps: { broker: DesktopBroker; elsewhere: (req: Request) => boolean; itself: typeof usesMacItself; mode: Pick<QuickModeStore, "use" | "quiet">; asks: () => AskChoice; choose: (ask: AskChoice) => Promise<void>; jobs: DesktopJobs } =
  { broker: desktop, elsewhere: ownerElsewhere, itself: usesMacItself, mode: quickMode, asks: storedAsk, choose: storeAsk, jobs: realJobs((call, result, came) => void noteUse(call, result, came)) };

/** For the dashboard's end: a running job is ended, and its session. */
export const stopDesktopJobs = (): Promise<void> => desktopApiDeps.jobs.end();

const actionOf = (path: string) => ACTIONS.find((a) => path === `${BASE}/${a}`);
const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const isShort = (v: unknown): v is string => typeof v === "string" && v.trim() !== "" && v.length <= AGENT_TEXT_MAX;

/** Names on the screen are left out in privacy mode; the picture and the detail of the question are only for the owner's page. */
function statusFor(req: Request, v: DesktopView): DesktopStatus {
  const away = desktopApiDeps.elsewhere(req);
  const status: DesktopStatus = { ...v, canAnswer: away, canWatch: away, asks: desktopApiDeps.asks() };
  const caller = callerOfRequest(req);
  if (v.ask && (isPrivacy() || caller)) {
    const { crop: _crop, detail: _detail, ...ask } = v.ask;
    status.ask = ask;
  }
  if (caller) status.notDone = status.halted = null; // what he refused or stopped is told on the owner's page only
  if (!isPrivacy()) return status;
  return { ...status, ask: status.ask && { ...status.ask, name: "" }, action: status.action && { ...status.action, name: "" }, notDone: null, halted: null };
}

/**
 * The owner's page on this Mac, which shows the last window picture: only its reads begin a new one. A command that reads the
 * status over HTTP has no browser's header, and in privacy mode no picture is shown (both as in checkAsset).
 */
const isPageHere = (req: Request): boolean => !isPrivacy() && !callerOfRequest(req) && req.headers.get("sec-fetch-site") === "same-origin" && !desktopApiDeps.elsewhere(req);

const isUsing = ({ state, user }: DesktopView): boolean => state === "working" || state === "asking" || (state === "paused" && user !== null);

/** The part of a look to take again, in pixels of its picture. */
function isArea(v: unknown): v is { snap: string; px: Box } {
  if (!isRecord(v) || !isShort(v.snap) || !Array.isArray(v.px) || v.px.length !== 4) return false;
  return v.px.every((n) => typeof n === "number" && Number.isFinite(n) && n >= 0) && v.px[2] > 0 && v.px[3] > 0;
}

/** The call, or what is wrong with it in words for the agent. */
function agentCallOf(body: unknown): AgentCall | JobCall | string {
  if (!isRecord(body)) return "Expected { agent, do }.";
  const a = body.agent;
  if (!isRecord(a) || !isShort(a.id) || !isShort(a.name)) return `agent: expected an id and a name of 1 to ${AGENT_TEXT_MAX} characters.`;
  const agent: Agent = { id: a.id, name: a.name };
  switch (body.do) {
    case "see": {
      if (typeof body.image !== "boolean") return "image: expected true or false.";
      const bad = body.behind === undefined ? null : badAppName(body.behind);
      if (bad) return bad;
      const see = { agent, do: "see" as const, image: body.image, ...(body.behind === undefined ? {} : { behind: body.behind as string }) };
      if (body.area === undefined) return see;
      return isArea(body.area) ? { ...see, area: { snap: body.area.snap, px: body.area.px } } : "area: expected the id of the last look and x,y,w,h in pixels of its picture.";
    }
    case "look": {
      const { what, image, behind } = body;
      if (what === "screen") {
        if (behind !== undefined) return "The whole screen is not behind anything. Leave out --behind.";
        if (image !== undefined && typeof image !== "boolean") return "image: expected true or false.";
        return { agent, do: "look", what, ...(image === undefined ? {} : { image }) };
      }
      const bad = badPlace(what) ?? (typeof image !== "boolean" ? "image: expected true or false." : behind === undefined ? null : badAppName(behind));
      if (bad) return bad;
      const place = what as Place;
      if (behind !== undefined && place.at !== "window") return BEHIND_ONLY;
      return { agent, do: "look", what: place, image: image as boolean, ...(behind === undefined ? {} : { behind: behind as string }) };
    }
    case "act":
      return badInput(body.act) ?? badClaim(body.claim) ?? { agent, do: "act", act: body.act as Act, ...(body.claim === undefined ? {} : { claim: body.claim as Claim }) };
    case "run": {
      const bad = badSteps(body.steps, body.snap, body.behind);
      if (bad) return bad.line ? `Line ${bad.line}: ${bad.what}` : bad.what;
      return { agent, do: "run", steps: body.steps as (Step | Needs)[], ...(body.snap === undefined ? {} : { snap: body.snap as string }), ...(body.behind === undefined ? {} : { behind: body.behind as string }) };
    }
    case "more":
      if (!isShort(body.run)) return "run: expected the id of a list.";
      return Number.isInteger(body.after) && (body.after as number) >= 0 ? { agent, do: "more", run: body.run, after: body.after as number } : "after: expected a whole number of 0 or more.";
    case "release":
      if (body.close === true && body.keep === true) return "close, keep: expected one of them.";
      return { agent, do: "release", ...(body.close === true ? { close: true } : {}), ...(body.keep === true ? { keep: true } : {}) };
    case "yes": // of a manager chat, about its own step; the broker decides
      if (!isShort(body.ask)) return "ask: expected the id of the question.";
      return whyProblem(body.why) ?? { agent, do: "yes", ask: body.ask, why: (body.why as string).trim() };
    case "wait":
    case "picture":
    case "rest":
      return { agent, do: body.do };
    case "job": {
      const bad = badGoal(body.goal) ?? (body.behind === undefined ? null : badAppName(body.behind));
      return bad ?? { agent, do: "job", goal: body.goal as string, ...(body.behind === undefined ? {} : { behind: body.behind as string }) };
    }
    case "job-more":
    case "job-stop":
      if (body.job === undefined) return { agent, do: body.do };
      return isShort(body.job) ? { agent, do: body.do, job: body.job } : "job: expected the id of a job.";
    default:
      return "do: expected see, look, picture, act, run, rest, more, yes, wait, release, job, job-more or job-stop.";
  }
}

const LISTS: ReadonlySet<AgentCall["do"]> = new Set(["run", "more", "rest"]);

/** A manager that works on the Mac for him turns the on screen mode on. Nobody waits for this, and a host that can't tell leaves it as it is. */
async function noteUse(call: AgentCall, r: ActResult, came: number): Promise<void> {
  const run = r.ok ? r.run : undefined, id = call.agent.id;
  if (!LISTS.has(call.do) || id === QUICK_AGENT.id) return;
  const { itself, mode } = desktopApiDeps;
  if (mode.quiet(id, came) || !run?.done.length) return;
  const steps = new Map(call.do === "run" ? call.steps.flatMap((s) => (s.do === "needs" ? [] : [[s.line, s.text] as const])) : []);
  try {
    // Asked again: he may have ended it meanwhile.
    if ((await itself(id)) && !mode.quiet(id, came)) mode.use(id, run.behind ?? run.snap?.app ?? null, run.done.flatMap(({ line }) => steps.get(line) ?? []));
  } catch {
    // An agent that is no manager, or no host: then it is not his chat's use.
  }
}

/** `signal` ends when the command stopped waiting for its answer. */
async function agentRoute(body: unknown, signal: AbortSignal): Promise<Response> {
  const call = agentCallOf(body);
  if (typeof call === "string") return Response.json(call === OLD_DASHBOARD ? tooOld("bad-input", call) : refusal("bad-input", { what: call }));
  const { broker, jobs } = desktopApiDeps;
  try {
    if (call.do === "job" || call.do === "job-more" || call.do === "job-stop") return Response.json(await jobs.call(call, signal));
    const no = await jobs.before(call, signal);
    if (no) return Response.json(no);
    const came = Date.now(), result = await broker.agent(call, signal);
    void noteUse(call, result, came);
    return Response.json(result);
  } catch (err) {
    console.error(`dashboard: desktop ${call.do} failed: ${errorText(err)}`);
    return Response.json(refusal("helper"));
  }
}

function seenResponse(): Response {
  const seen = desktopApiDeps.broker.seen();
  if (!seen) return fail(STATUS.notFound, "no picture");
  return new Response(Buffer.from(seen.image, "base64"), { headers: { "content-type": "image/jpeg", "cache-control": "no-store", "x-content-type-options": "nosniff" } });
}

/** On this Mac an agent can press the page's "Nothing" too: it is stored only after a real click on the helper's card. */
async function nothingHere(req: Request): Promise<Response> {
  const { broker, asks, choose } = desktopApiDeps;
  if (broker.enabled() && asks() === "nothing") return Response.json(statusFor(req, broker.view()));
  switch (await broker.chooseNothing(() => choose("nothing"))) {
    case "card":
      return Response.json({ card: true }, { status: ACCEPTED });
    case "off":
      return fail(STATUS.conflict, `Turn on ${DESKTOP_NAME} first.`, "off");
    case "asking":
      return fail(STATUS.conflict, "Another question is open on this Mac. Answer it first, then choose again.", "question-open");
    case "closed":
      return fail(STATUS.conflict, "The card on this Mac was closed before it was answered. Choose again.", "card-closed");
  }
}

async function run(action: Exclude<Action, "agent">, body: unknown, req: Request): Promise<Response> {
  const { broker, elsewhere } = desktopApiDeps;
  const input = isRecord(body) ? body : {};
  switch (action) {
    case "enable": {
      const r = await broker.enable();
      if (!r.ok && r.why !== "unsupported") return fail(r.why === "no-service" ? STATUS.conflict : STATUS.internal, r.detail, r.why);
      break;
    }
    case "disable":
      await broker.disable(); // a kept permission is told by the status's hint
      break;
    case "stop":
      broker.stop();
      break;
    case "open":
    case "repair": {
      const which = input.which;
      if (which !== "ax" && which !== "screen") return fail(STATUS.badRequest, "which: expected ax or screen");
      if (!broker.enabled()) return fail(STATUS.conflict, `${DESKTOP_NAME} is off`, "off");
      await broker[action](which satisfies Which);
      break;
    }
    case "choose": {
      const ask = ASK_CHOICES.find((c) => c === input.ask);
      if (!ask) return fail(STATUS.badRequest, "ask: expected risky, unknown or nothing");
      if (ask === "nothing" && !elsewhere(req)) return nothingHere(req);
      broker.dropChoice(); // a late Yes on it must not undo this choice
      await desktopApiDeps.choose(ask);
      break;
    }
    case "allow":
      if ((await broker.allow(elsewhere(req))) === "card") return Response.json({ card: true }, { status: ACCEPTED });
      break;
    case "answer": {
      const { id, yes } = input;
      if (typeof id !== "string" || !id || typeof yes !== "boolean") return fail(STATUS.badRequest, "expected { id, yes }");
      if (yes && callerOfRequest(req)) return fail(FORBIDDEN, OWNER_ONLY);
      // On this Mac an agent can press the page's button too; only the helper can tell a real click on its card.
      if (yes && !elsewhere(req)) return fail(FORBIDDEN, "Answer Yes on the card on this Mac.", "use-card");
      if (!broker.answer(id, yes)) return fail(STATUS.conflict, "That question is already closed.", "question-changed");
    }
  }
  return Response.json(statusFor(req, broker.view()));
}

export const desktopModule: ApiModule = {
  matches: (p) => trim(p) === BASE || trim(p).startsWith(`${BASE}/`),
  isWrite: (method, p) => method === "POST" && actionOf(trim(p)) !== undefined,
  async read(_db, url, req, session) {
    const path = trim(url.pathname);
    if (path === SEEN) return checkAsset(req, session) ?? seenResponse();
    if (path !== BASE && path !== USING) return fail(STATUS.notFound, "not found");
    const denied = path === USING ? undefined : checkRead(req, session);
    if (denied) return denied;
    try {
      if (path === USING) return Response.json({ working: isUsing(desktopApiDeps.broker.view()) });
      return Response.json(statusFor(req!, await desktopApiDeps.broker.status({ here: isPageHere(req!) })));
    } catch (err) {
      return hostErrorResponse(err, `GET ${path}`);
    }
  },
  async write(req, _db, pathname, session, port) {
    const action = actionOf(trim(pathname));
    if (action && callerOfRequest(req) && !ANYBODY.has(action)) return fail(FORBIDDEN, OWNER_ONLY);
    const checked = await checkWrite(req, { ...session, port, isWriteRoute: req.method === "POST" && action !== undefined, ...(action === "agent" ? { maxBytes: AGENT_BODY_MAX } : {}) });
    if (!checked.ok) return checked.res;
    if (action === "agent") return agentRoute(checked.body, req.signal);
    try {
      return await run(action!, checked.body, req);
    } catch (err) {
      return hostErrorResponse(err, `POST ${BASE}/${action}`);
    }
  },
};
