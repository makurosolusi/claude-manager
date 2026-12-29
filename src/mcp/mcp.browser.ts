import { CliError } from "../cli.error.ts";
import { callerOf, type Caller } from "../control/control.caller.ts";
import { realDeps, type BrowserDeps } from "../browser/browser.deps.ts";
import { execVerb, type ExecResult } from "../browser/browser.exec.ts";
import { PAUSED_EXIT } from "../browser/browser.control.ts";
import { narrate } from "../browser/browser.narrate.ts";
import { pageState } from "../browser/browser.observe.ts";
import { isOwnerStarted } from "../browser/browser.owner.ts";
import { narrateStep, SCROLL_DIRS, scrollPage, scrollYOf, viewportOf, type ScrollDir } from "../browser/browser.page.ts";
import { readSession, readSessions } from "../browser/browser.registry.ts";
import { VIDEO_PROFILE } from "../browser/browser.types.ts";
import { defaultSession, sessionIdArg } from "../commands/browser.command.io.ts";
import { guardVerb } from "../commands/browser.command.guard.ts";
import { HOST_SESSION_ENV } from "../host/host.owned.ts";
import type { HostCall } from "../host/host.types.ts";
import { toolError, toolOk, type McpTool, type ToolResult } from "./mcp.server.ts";

// browser_page (T-906): a manager (Central too, which has no Bash) scrolls, clicks, types and presses keys on a browser
// page it holds, through the same execVerb path as `claude-manager browser <verb>`: the session must be its own (or the
// owner-started one it attached to) and not held by the owner; risky clicks wait for the owner's yes; password and secret
// fields are refused here outright.

export const BROWSER_PAGE_OPS = ["look", "scroll", "click", "type", "key"] as const;
export const PAGE_KEYS = ["Enter", "Tab", "Escape", "PageDown", "PageUp", "Space"] as const;
/** Most snapshot characters `look` returns. */
export const LOOK_MAX_CHARS = 3000;
/** Most characters one `type` sends. */
export const TYPE_MAX_CHARS = 500;
/** Largest pixel amount one scroll takes. */
export const SCROLL_MAX_PX = 20_000;
/** A page's height when the viewport cannot be read. */
const FALLBACK_PAGE_PX = 600;
/** Field words that mark a password or secret: those are the owner's to type. */
export const SECRET_FIELD_RE = /\b(password|passwd|passcode|passphrase|secret|token|api[ _-]?key|one-time-code|otp|2fa|cvv|cvc|cc-number|cc-csc|card ?number|(?:kata|frasa)?[ _-]?sandi|(?:kata[ _-]?)?rahasia|kunci[ _-]?(?:api|akses|privat|pemulihan)|kode[ _-]?(?:otp|pin|verifikasi|keamanan|akses)|nomor[ _-]?kartu)\b/i;
const REF_RE = /^@?(e\d+)$/;

export interface BrowserToolDeps {
  managerId: string;
  call: (req: HostCall) => Promise<unknown>;
}
/** Test seams: the browser wiring and the wait between slow-scroll steps. */
export interface BrowserSeams {
  deps?: () => BrowserDeps;
  wait?: (ms: number) => Promise<void>;
}

const str = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim() : undefined);
const firstLine = (t: string) => t.trim().split("\n")[0] ?? "";
const ok = (body: Record<string, unknown>) => toolOk(JSON.stringify({ ok: true, ...body }));

/** The manager as the browser code sees an agent session: the session owner id is the manager id. */
function managerCaller(managerId: string): Caller {
  const base = callerOf();
  return { ...base, agent: true, id: managerId, by: `manager:${managerId}`.slice(0, 64) };
}

/** A plain error for a failed step: who holds it, the gate, a closed session, a missing element, or the verb's own line. */
export function failText(id: string, op: string, r: ExecResult): string {
  const text = r.err.trim() || r.out.trim() || `exit ${r.code}`;
  if (r.code === PAUSED_EXIT && /^Owner has control/.test(text)) return `the owner holds this browser now (${id}: he pressed Take over). Ask him to press Hand back on the Browser page, then try again; look still works.`;
  if (text.startsWith("held:")) return firstLine(text);
  if (/no browser session|was closed/i.test(text)) return `session closed: ${id} is no longer open.`;
  if (/not found|unknown ref|no element|resolved to 0|stale|no node/i.test(text)) return `no such element (${firstLine(text)}). Run op look for fresh refs.`;
  return `${op} on ${id} failed: ${firstLine(text)}`;
}

/** The session to act on: the one named, else the caller's only one, else the only owner-started browser no agent has attached to. */
function pickSession(given: string | undefined, caller: Caller, verb: string): string {
  if (given) return sessionIdArg(given, caller, verb);
  try {
    return sessionIdArg(defaultSession(caller), caller, verb);
  } catch (e) {
    if (!(e instanceof CliError)) throw e;
    // Only "you have none" goes on to the owner's browsers; a tool names a session by its `session` field.
    if (e.reason !== "not_found") throw new CliError(e.message.replace(/Name yours: .*$/, "Pass session."), e.exitCode, e.reason, e.code);
  }
  const free = readSessions().filter((s) => isOwnerStarted(s) && !s.login && !s.attached && s.profile !== VIDEO_PROFILE);
  if (free.length === 1) return sessionIdArg(free[0]!.id, caller, verb);
  if (free.length > 1) throw new CliError(`Several browsers the owner started are open (${free.map((s) => s.id).join(", ")}); pass session.`);
  throw new CliError("No browser of yours is open and the owner has none open for you. Ask him to open one (Browser page > New browser) and press Hand back.");
}

/** The ref of the one element whose name is `text` (exact first, then containing it), from an interactive snapshot. */
export function refByText(snapshot: string, text: string): { ref: string } | { error: string } {
  const want = text.toLowerCase();
  const rows = [...snapshot.matchAll(/"([^"]*)"[^\n]*\[ref=(e\d+)\]/g)].map((m) => ({ name: m[1]!, ref: m[2]! }));
  const exact = rows.filter((r) => r.name.trim().toLowerCase() === want);
  const near = exact.length ? exact : rows.filter((r) => r.name.toLowerCase().includes(want));
  if (near.length === 1) return { ref: `@${near[0]!.ref}` };
  if (!near.length) return { error: `no such element: nothing named "${text.slice(0, 60)}" on the page. Run op look.` };
  return { error: `${near.length} elements match "${text.slice(0, 60)}": ${near.slice(0, 5).map((r) => `${r.ref} "${r.name}"`).join(", ")}. Click one by ref.` };
}

/** True when the field is a password or secret one, from its type, autocomplete, name, aria-label and placeholder. */
async function secretField(id: string, sel: string, deps: BrowserDeps): Promise<boolean> {
  const attrs = ["type", "autocomplete", "name", "aria-label", "placeholder"];
  const r = await deps.run(["--session", id, "--json", "batch"], JSON.stringify(attrs.map((a) => ["get", "attr", sel, a])));
  if (r.code !== 0) return false; // the typing path's own password check (execVerb) still holds it
  try {
    const steps = JSON.parse(r.out) as { result?: { value?: unknown } }[];
    return SECRET_FIELD_RE.test(steps.map((s) => (typeof s?.result?.value === "string" ? s.result.value : "")).join(" "));
  } catch {
    return false;
  }
}

async function look(id: string, caller: Caller, deps: BrowserDeps): Promise<ToolResult> {
  const snap = await execVerb(id, ["snapshot", "-i", "-c"], caller, deps);
  if (snap.code !== 0) return toolError(failText(id, "look", snap));
  const page = await pageState(id, deps);
  const rec = readSession(id);
  const text = snap.out.trim();
  return ok({ op: "look", session: id, url: page.url ?? rec?.url, title: page.title, scrollY: await scrollYOf(id, deps), control: rec?.control === "owner" ? "owner (read only until he hands back)" : "you", snapshot: text.length > LOOK_MAX_CHARS ? `${text.slice(0, LOOK_MAX_CHARS)}\n… cut` : text });
}

async function scroll(id: string, a: Record<string, unknown>, caller: Caller, deps: BrowserDeps, wait?: (ms: number) => Promise<void>): Promise<ToolResult> {
  const dir = (a.dir ?? "down") as ScrollDir;
  if (!SCROLL_DIRS.includes(dir)) return toolError(`dir must be ${SCROLL_DIRS.join(" or ")}.`);
  const amount = a.amount ?? "page";
  let px: number;
  if (typeof amount === "number") {
    if (!Number.isFinite(amount) || amount < 1 || amount > SCROLL_MAX_PX) return toolError(`amount in pixels must be 1 to ${SCROLL_MAX_PX}.`);
    px = Math.round(amount);
  } else if (amount === "page" || amount === "half") {
    const h = (await viewportOf(id, deps)) ?? FALLBACK_PAGE_PX;
    px = amount === "page" ? h : Math.round(h / 2);
  } else return toolError('amount must be "page", "half" or a number of pixels.');
  const slow = a.slow === true;
  const spoken = narrateStep(id, `Saya gulir ke ${dir === "down" ? "bawah" : "atas"}${slow ? " pelan-pelan" : ""}`, deps);
  const r = await scrollPage(id, dir, px, slow, caller, deps, wait);
  await spoken;
  if (r.code !== 0) return toolError(`${failText(id, "scroll", r)}${r.steps ? ` (stopped after ${r.steps} steps)` : ""}`);
  const moved = r.before !== r.after;
  return ok({ op: "scroll", session: id, dir, px, slow, steps: r.steps, scrollY: { before: r.before, after: r.after }, ...(slow && { trail: r.trail }), moved, ...(!moved && { note: "the page did not move: it is at the end, or it scrolls inside a panel" }) });
}

async function act(id: string, op: string, argv: string[], caller: Caller, deps: BrowserDeps, extra: Record<string, unknown>, then?: string[]): Promise<ToolResult> {
  guardVerb(argv, caller);
  const before = (await pageState(id, deps)).url;
  const y0 = await scrollYOf(id, deps);
  let r = await execVerb(id, argv, caller, deps);
  if (r.code === 0 && then) r = await execVerb(id, then, caller, deps);
  if (r.code !== 0) return toolError(failText(id, op, r));
  const page = await pageState(id, deps);
  return ok({ op, session: id, ...extra, url: { before, after: page.url }, title: page.title, scrollY: { before: y0, after: await scrollYOf(id, deps) }, changed: firstLine(r.out) });
}

async function runOp(op: string, id: string, a: Record<string, unknown>, caller: Caller, deps: BrowserDeps, seams: BrowserSeams): Promise<ToolResult> {
  switch (op) {
    case "look":
      return look(id, caller, deps);
    case "scroll":
      return scroll(id, a, caller, deps, seams.wait);
    case "click": {
      const ref = str(a.ref);
      const text = str(a.text);
      let sel: string;
      if (ref) {
        const m = REF_RE.exec(ref);
        if (!m) return toolError(`ref must look like e3 or @e3, from op look.`);
        sel = `@${m[1]}`;
      } else if (text) {
        const snap = await execVerb(id, ["snapshot", "-i"], caller, deps);
        if (snap.code !== 0) return toolError(failText(id, "click", snap));
        const found = refByText(snap.out, text);
        if ("error" in found) return toolError(found.error);
        sel = found.ref;
      } else return toolError("click needs ref or text.");
      return act(id, "click", ["click", sel], caller, deps, { target: sel });
    }
    case "type": {
      const text = typeof a.text === "string" ? a.text : "";
      if (!text || text.length > TYPE_MAX_CHARS) return toolError(`text must be 1 to ${TYPE_MAX_CHARS} characters.`);
      const ref = str(a.ref);
      const m = ref ? REF_RE.exec(ref) : null;
      if (ref && !m) return toolError("ref must look like e3 or @e3, from op look.");
      const sel = m ? `@${m[1]}` : ":focus";
      if (await secretField(id, sel, deps)) return toolError("refused: that is a password or secret field; only the owner types there. Tell him what is needed.");
      return act(id, "type", ["type", sel, text], caller, deps, { target: sel, typed: text.length, submitted: a.submit === true }, a.submit === true ? ["press", "Enter"] : undefined);
    }
    case "key": {
      const key = a.key as (typeof PAGE_KEYS)[number];
      if (!PAGE_KEYS.includes(key)) return toolError(`key must be one of ${PAGE_KEYS.join(", ")}.`);
      const spoken = narrateStep(id, `Saya tekan ${key}`, deps);
      const res = await act(id, "key", ["press", key], caller, deps, { key });
      await spoken;
      return res;
    }
    default:
      return toolError(`op must be one of ${BROWSER_PAGE_OPS.join(", ")}.`);
  }
}

export function browserPageTool(d: BrowserToolDeps, seams: BrowserSeams = {}): McpTool {
  const caller = managerCaller(d.managerId);
  const realWiring = (): BrowserDeps => {
    const say = (line: string) => narrate(line, { call: d.call, env: { [HOST_SESSION_ENV]: d.managerId }, warn: (l) => console.error(l) });
    return { ...realDeps(), narrate: say };
  };
  const wiring = (): BrowserDeps => ({ ...(seams.deps ?? realWiring)(), ownerAsked: true });
  return {
    name: "browser_page",
    description:
      "Act on the page inside a browser session you hold (your own, or one the owner started and handed to you): when the owner asks you to scroll, click, type or press a key there (gulir, klik, ketik, tekan Enter). " +
      "Not for the dashboard itself (that is drive_dashboard). Ops: look (url, title, scrollY and an interactive snapshot with refs; start here); scroll {dir up|down, amount page|half|pixels, slow: true scrolls in small steps over about 2 s}; " +
      "click {ref from look, or text: the element's name}; type {text, ref (else the focused field), submit: true presses Enter after}; key {key: Enter, Tab, Escape, PageDown, PageUp or Space}. " +
      "Every result says what changed (url and scrollY before and after). While the owner holds the browser (Take over) only look works; risky clicks (log in, pay, send, delete...) are held until he says yes in the live view: tell him why, then repeat the op; password and secret fields are refused. " +
      "session defaults to your one browser, else the one the owner started for you; pass it when several are open.",
    inputSchema: {
      type: "object",
      properties: {
        op: { enum: [...BROWSER_PAGE_OPS] },
        session: { type: "string", description: "browser session id, e.g. b-owner-1; default: yours" },
        dir: { enum: [...SCROLL_DIRS] },
        amount: { type: ["string", "number"], description: 'for scroll: "page" (default), "half" or pixels' },
        slow: { type: "boolean", description: "for scroll: small steps over about 2 s" },
        ref: { type: "string", description: "an element ref from look, e.g. e3" },
        text: { type: "string", maxLength: TYPE_MAX_CHARS, description: "for click: the element's name; for type: the text" },
        submit: { type: "boolean", description: "for type: press Enter after" },
        key: { enum: [...PAGE_KEYS] },
      },
      required: ["op"],
    },
    async handler(a) {
      const op = String(a.op ?? "");
      if (!(BROWSER_PAGE_OPS as readonly string[]).includes(op)) return toolError(`op must be one of ${BROWSER_PAGE_OPS.join(", ")}.`);
      const deps = wiring();
      let id: string;
      try {
        id = pickSession(str(a.session), caller, op === "look" ? "snapshot" : op);
      } catch (e) {
        return toolError(e instanceof CliError ? e.message : `browser_page: cannot pick a session: ${(e as Error).message}`);
      }
      try {
        return await runOp(op, id, a, caller, deps, seams);
      } catch (e) {
        return toolError(`browser_page ${op} on ${id} failed: ${(e as Error).message}`);
      }
    },
  };
}
