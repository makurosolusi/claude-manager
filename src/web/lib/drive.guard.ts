import { ENTRIES } from "./settings.registry.ts";

// T-838 guard: which clicks and sets a manager may never do for the owner (docs/plans/manager-drives-dashboard-t838.md, Guard).
// A pure function over a plain description of the element and its ancestors, so it is tested without a DOM.

/** Pages where a manager never clicks or sets anything; a sub-page of one counts too. */
export const OWNER_ROUTES = [
  "/settings/protection", "/settings/budget", "/settings/claude-code", "/settings/market", "/settings/system", "/settings/feedback",
  "/managers/needs-you", "/inbox", "/remotes", "/nodes", "/machine",
] as const;

/**
 * config.json keys only the owner changes: the SETTINGS entries with `ownerOnly` (src/control/config.settings.ts). That table pulls in
 * server code (node:fs), so the dashboard keeps this copy; test/web.drive.guard.test.ts fails when the two differ.
 */
export const OWNER_ONLY_KEYS: readonly string[] = [
  "logDetail", "autoUpdate", "claudePath", "notifyCommand", "managerApprovals", "managerApprovalGraceMin", "memoryLatelyHidden", "nodes.escalateAfterMin", "feedbackUrl", "linkPreviews",
  "telegram.enabled", "telegram.kinds", "telegram.quietHours", "telegram.summaryEveryMin", "telegram.managerId", "telegram.screenshots",
  "telegram.screenshotDirs", "telegram.screenshotDefaults", "telegram.reminders", "telegram.morning", "voice.enabled", "voice.baseUrl", "voice.model",
  "speech.auto", "speech.listen", "speech.speak", "speech.live", "speech.monthlyCapUsd", "speech.primary.listen", "speech.primary.speak", "speech.models.listen.openai",
  "speech.models.listen.openrouter", "speech.models.listen.server", "speech.models.speak.openai", "speech.models.speak.openrouter",
  "speech.voices.openai", "speech.voices.openrouter", "speech.baseUrls.openai", "speech.baseUrls.openrouter", "speech.customOpen",
  "smart.goOn.afterAdd", "smart.goOn.newDay",
];

/**
 * A control whose name says it deletes, publishes, grants or reveals something, in English or Indonesian (the page speaks both; both
 * are checked whatever its language is). Every English word needs its Indonesian ones here before a button gets that name:
 * test/web.lang.test.ts compares the word tables. The look-arounds keep ordinary words out: "Tolak ukur", "Pisahkan", "Kotak keluar".
 */
export const RISKY_NAME = new RegExp([
  "delete|remove|revoke|forget|trash|reset|uninstall|push|release|publish|deploy|approve|allow|deny|reject|block|kill|quit|pair|key|token|secret|password",
  "hapus|buang|singkirkan|sampah|eluarkan", // delete, remove, trash
  "cabut|tarik kembali|lupakan", // revoke, forget
  "(?:setel|atur) ulang|kembalikan ke (?:\\S+ )?(?:awal|bawaan|semula)|copot", // reset, uninstall
  "\\bdorong\\b|mendorong|kirim\\b.*\\b(?:git\\w*|remote|origin|repo\\w*)", // push
  "rilis|luncurkan|lepaskan|[tn]erbitkan|penerbitan|publikasi|sebarkan", // release, publish, deploy
  "\\bsetuju\\b|[sy]etujui|(?<!pi)sahkan", // approve
  "i[zj]inkan|bolehkan|beri(?:kan)? (?:izin|akses)", // allow
  "(?<!ber)tolak(?![\\s-]+ukur)|nolak|blokir|\\bblok\\b", // deny, reject, block
  "bunuh|paksa|(?<!\\b(?:kotak|pesan|surat) )\\bkeluar\\b|tutup aplikasi", // kill, quit
  "asangkan|\\bpasangan|\\bsandingkan|menyandingkan", // pair
  "\\bkunci|rahasia|\\bsandi(?!ng|wara)", // key, secret, password
].join("|"), "i");

/** One element in the chain, the target first, then its parents up to the root. */
export type GuardNode = {
  tag: string; role?: string | null; drive?: string | null; id?: string | null; variant?: string | null; type?: string | null;
  /** The field's name and autocomplete attributes (the target only), for the type guard. */
  name?: string | null; autocomplete?: string | null;
};
export type GuardInput = { route: string; name: string; chain: readonly GuardNode[] };

const SETTING_ROW = "setting-";
const ownerKeys = new Set(OWNER_ONLY_KEYS);

/** Whether the settings row `setting-<id>` changes an owner-only key (its own config key, or one it covers). */
export function ownerSettingRow(id: string): boolean {
  const e = ENTRIES.find((x) => x.id === id);
  const keys = e ? [e.configKey, ...(e.covers ?? [])] : [id];
  return keys.some((k) => k !== undefined && ownerKeys.has(k));
}

export const ownerRoute = (route: string): boolean => OWNER_ROUTES.some((r) => route === r || route.startsWith(`${r}/`));

/** `data-drive` of a region no manager may see at all, not even its labels (the chat between people); "owner" is seen but not clicked. */
export const PRIVATE_DRIVE = "private";
export const PRIVATE_SELECTOR = `[data-drive="${PRIVATE_DRIVE}"]`;
/** Never says what is in there. */
const PRIVATE_REFUSAL = "a private part of the page";
export const inPrivate = (chain: readonly GuardNode[]): boolean => chain.some((n) => n.drive === PRIVATE_DRIVE);

/** Why a manager may not click or set this element (said to the manager), or null when it may. */
export function refusal({ route, name, chain }: GuardInput): string | null {
  if (inPrivate(chain)) return PRIVATE_REFUSAL;
  if (ownerRoute(route)) return `${route} is the owner's page`;
  const [self] = chain;
  if (self?.variant === "destructive") return "a destructive button";
  if (self?.tag === "INPUT" && self.type === "password") return "a password field";
  for (const n of chain) {
    if (n.role === "alertdialog") return "inside a confirmation dialog";
    if (n.drive === "owner") return "marked for the owner only";
    if (n.id?.startsWith(SETTING_ROW) && ownerSettingRow(n.id.slice(SETTING_ROW.length))) return "an owner-only setting";
  }
  if (RISKY_NAME.test(name)) return `"${name}" needs the owner`;
  return null;
}

/** A field that holds a secret by its label, name, id or autocomplete, in English or Indonesian (an id joins its words: "kata_sandi"). */
export const SECRET_FIELD = /key|token|secret|password|passwd|passphrase|one-time-code|kunci|rahasia|sandi(?!ng|wara)|kode[ _-]?(?:otp|pin|verifikasi|akses|masuk)|\botp\b|^pin$/i;

/** Why a manager may not type into this field (said to the manager), or null when it may (T-857). */
export function typeRefusal({ route, name, chain }: GuardInput): string | null {
  if (inPrivate(chain)) return PRIVATE_REFUSAL;
  if (ownerRoute(route)) return `${route} is the owner's page`;
  const [self] = chain;
  if (self?.type === "password") return "a password field";
  if ([name, self?.name, self?.id, self?.autocomplete].some((s) => s && SECRET_FIELD.test(s))) return "a field for a key, token or password";
  for (const n of chain) {
    if (n.role === "alertdialog") return "inside a confirmation dialog";
    if (n.drive === "owner") return "marked for the owner only";
    if (n.id?.startsWith(SETTING_ROW) && ownerSettingRow(n.id.slice(SETTING_ROW.length))) return "an owner-only setting";
  }
  return null;
}
