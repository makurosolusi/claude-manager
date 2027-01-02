import { hostPath } from "./browser.audit.ts";
import { isDashboardAddress } from "./browser.dashboard.ts";
import { resetLoop } from "./browser.loop.ts";
import { maskRemembered } from "./browser.mask.ts";
import type { StoredSession } from "./browser.registry.ts";
import type { Runner } from "./browser.runner.ts";
import type { BrowserCursor, BrowserGate } from "./browser.types.ts";

// T-857: before the agent acts on an element, its box and accessible name are read in one `get` batch. The box becomes
// the manager cursor on the owner's live view; a click on something risky (log in, pay, send, delete…) or plain typing
// into a password field is held until the owner says yes in the live view (clicks on this computer's own app are not). A password field is only ever named
// "password field"; a secret typed through browser.secret.ts is not held. A probe that fails holds nothing (the action runs
// as before), so a page where `get box` cannot answer still works; only the name in the selector is then checked.

/** Verbs that act on one element: the manager cursor goes to it. */
export const ACTION_VERBS: readonly string[] = ["click", "dblclick", "fill", "type", "hover", "check", "uncheck", "select"];
/** Verbs that are held when the element's name is risky. */
const GATED_VERBS: readonly string[] = ["click", "dblclick", "check", "uncheck", "select"];
/** Words of paying and moving money; the desktop's list (desktop.words.ts) holds them too. */
export const PAYING: readonly string[] = [
  "pay|payment|checkout|check out|buy|purchase|order now|place order|transfer|donate|withdraw|book now|reserve now|top[ -]?up",
  "(?:di)?tarik (?:dana|tunai)|(?:menarik|penarikan) (?:dana|tunai)",
  "(?:mem|di)?bayar(?:kan)?|pembayaran|(?:mem|di)?beli(?:kan)?|pembelian|pesan sekarang|buat pesanan",
  "(?:men|di)?transfer(?:kan)?|donasi|(?:(?:meng|di)?isi(?:kan)?|pengisian) (?:ulang|saldo|pulsa)|deposit|(?:di)?setor(?:kan)?",
];
/** Names that need the owner's yes, in English and Indonesian (with its prefixes: "Hapus", "Menghapus", "Konfirmasikan"). */
export const RISKY_RE = new RegExp(`\\b(?:${[
  ...PAYING,
  "log ?in|sign ?in|send|submit|publish|delete|confirm|masuk",
  "(?:di)?kirim(?:kan)?|mengirim(?:kan)?|(?:meng|di)?ajukan|serahkan|(?:me|di)?terbitkan|menerbitkan|(?:mem|di)?publikasikan", // send, submit, publish
  "(?:meng|di)?hapus(?:kan)?|(?:mem|di)?buang|(?:di)?konfirmasi(?:kan)?|mengonfirmasi(?:kan)?", // delete, confirm
].join("|")})\\b`, "i");
/** A yes is good for the same action this long. */
export const GATE_YES_MS = 2 * 60_000;
/** Exit code of a held action: try again later, like a paused session. */
export const HELD_EXIT = 75;
/** Longest name kept in a cursor label or a narration line. */
export const NAME_MAX = 60;
/** Longest name in the gate question, so the owner sees what tells two targets apart. */
export const ASK_MAX = 160;
/** How many refused names a session remembers. */
const REFUSED_MAX = 50;
/** Longest name read from the page: what the risky-word check sees. */
const READ_MAX = 400;
const PASSWORD_NAME = "password field";
/** Input types whose `value` attribute is their visible label (never the text a person typed). */
const LABEL_VALUE_TYPES = ["submit", "button", "reset"];

/** What the probe found: the element's box (null when hidden), its accessible-ish name and whether it is a password field. */
export interface TargetInfo {
  box: { x: number; y: number; w: number; h: number } | null;
  name: string;
  password: boolean;
  /** The host (with port) of the page as it answered; null when it gave no address. */
  host: string | null;
}

/** At most `max` characters; a shortened text ends with "…". */
const cut = (s: string, max: number): string => {
  const chars = Array.from(s);
  return chars.length > max ? `${chars.slice(0, max - 1).join("").trimEnd()}…` : s;
};

const clean = (v: unknown): string => (typeof v === "string" ? cut(v.replace(/\s+/g, " ").trim(), READ_MAX) : "");

/** The selector of an action verb (the first word after it that is not a flag), or null for any other verb. */
export function actionSelector(verb: string, args: string[]): string | null {
  if (!ACTION_VERBS.includes(verb)) return null;
  return args.find((a) => !a.startsWith("-")) ?? null;
}

/** The probe's batch: box, text, aria-label, type and value attributes of one element, then the page's address. */
export const probeCall = (id: string, sel: string) => ({
  argv: ["--session", id, "--json", "batch"],
  stdin: JSON.stringify([["get", "box", sel], ["get", "text", sel], ["get", "attr", sel, "aria-label"], ["get", "attr", sel, "type"], ["get", "attr", sel, "value"], ["get", "url"]]),
});

type Step = { success?: boolean; result?: Record<string, unknown> } | undefined;

/** Reads the batch answer (agent-browser 0.45.1 shape: one {success, result} per command); null when it is not one. */
export function parseProbe(out: string): TargetInfo | null {
  let steps: Step[];
  try {
    steps = JSON.parse(out) as Step[];
  } catch {
    return null; // not JSON: no probe, the action runs unheld
  }
  if (!Array.isArray(steps)) return null;
  const ok = (i: number) => (steps[i]?.success ? (steps[i]!.result ?? {}) : {});
  const b = ok(0);
  const box = [b.x, b.y, b.width, b.height].every((v) => typeof v === "number" && Number.isFinite(v)) ? { x: b.x as number, y: b.y as number, w: b.width as number, h: b.height as number } : null;
  const type = clean(ok(3).value).toLowerCase();
  const password = type === "password";
  const name = password ? PASSWORD_NAME : clean(ok(2).value) || clean(ok(1).text) || (LABEL_VALUE_TYPES.includes(type) ? clean(ok(4).value) : "");
  const url = ok(5).url;
  const host = typeof url === "string" && url ? hostPath(url).split("/")[0]! : null;
  return { box, name, password, host };
}

/** Runs the probe; null when it fails (the action then runs as before). */
export async function probeTarget(run: Runner, id: string, sel: string): Promise<TargetInfo | null> {
  const call = probeCall(id, sel);
  const r = await run(call.argv, call.stdin);
  return r.code === 0 ? parseProbe(r.out) : null;
}

/** This computer's own addresses: the app being built, where a click reaches nobody else. */
const LOCAL_HOSTS = ["localhost", "127.0.0.1", "[::1]"];

/** True for a page on this computer that is not the owner's dashboard; no readable address is not one. */
function onOwnApp(host: string | null): boolean {
  if (!host) return false;
  let name: string;
  try {
    name = new URL(`http://${host}`).hostname;
  } catch {
    return false; // not an address: the click stays held
  }
  return LOCAL_HOSTS.includes(name) && !isDashboardAddress(host);
}

/**
 * The name the owner is asked about, or null when the action needs no yes. Plain typing into a password field is held
 * (`password`: execVerb's own type check); a secret from browser.secret.ts never reaches this check.
 */
export function riskyName(verb: string, info: TargetInfo | null, sel: string, password = false): string | null {
  const name = info?.name || sel;
  if (verb === "fill" || verb === "type") return info?.password || password ? PASSWORD_NAME : null;
  if (!GATED_VERBS.includes(verb)) return null;
  const risky = RISKY_RE.test(info?.name ?? "") || RISKY_RE.test(sel);
  return risky && !onOwnApp(info?.host ?? null) ? name : null;
}

export type GateVerdict = "pass" | "hold" | "no";

/**
 * Checks (under the session lock) whether action `key` may run: a fresh yes for it passes once, a no refuses it once,
 * anything else (no gate, another action, a stale yes, no answer yet) holds it and asks the owner.
 */
export function checkGate(s: StoredSession, key: string, verb: string, name: string, now: number): GateVerdict {
  const g = s.gate;
  if (g && g.key === key && g.answer === "yes" && now - (g.answeredAt ?? 0) <= GATE_YES_MS) return void (s.gate = null), "pass";
  if (g && g.key === key && g.answer === "no") return void (s.gate = null), "no";
  // `at` names the question in the owner's answer, so a new one is always later than the one it replaces.
  if (!g || g.key !== key || g.answer !== null) s.gate = { key, verb, name, at: Math.max(now, (g?.at ?? 0) + 1), answer: null } satisfies BrowserGate;
  return "hold";
}

/** The owner's answer to the pending gate; false when there is none. A yes also clears the loop count, so the re-run is not refused. */
export function answerGate(s: StoredSession, allow: boolean, now: number): boolean {
  if (!s.gate || s.gate.answer !== null) return false;
  const { name } = s.gate;
  s.gate = { ...s.gate, answer: allow ? "yes" : "no", answeredAt: now };
  if (!allow) s.refused = [...(s.refused ?? []).filter((n) => n !== name), name].slice(-REFUSED_MAX);
  resetLoop(s);
  return true;
}

export const heldMessage = (verb: string, name: string) =>
  `held: waiting for the owner's yes to ${verb} "${name}". The live view asks them; tell them why, then run the same command again once they answer.` +
  (name === PASSWORD_NAME ? " For a stored password use --secret-env NAME or --secret-stdin instead: that is not held." : "");
export const refusedMessage = (verb: string, name: string) => `the owner said no to ${verb} "${name}"; do not retry it. Ask the owner what to do instead.`;

/** The manager cursor for an action, its label masked like the session's other output. */
export function cursorOf(s: StoredSession, verb: string, info: TargetInfo, now: number): BrowserCursor | null {
  if (!info.box) return null;
  const label = cut(maskRemembered(s.secrets, `${verb} ${info.name}`.trim()), NAME_MAX);
  return { ...info.box, label, at: now };
}

/** A page name with the session's remembered secrets masked, then cut to `max`. */
export const maskedName = (s: StoredSession, name: string, max = NAME_MAX): string => cut(maskRemembered(s.secrets, name), max);
