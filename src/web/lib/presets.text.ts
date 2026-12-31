import { currentLang, words } from "../../lang/lang.ts";
import { BUILTINS, MODE_TEXT, NAME_MAX, nameProblem, SKIP_RISK } from "../../policy/preset.builtin.ts";
import type { PermissionMode, PresetDef } from "../../policy/policy.types.ts";
import type { PolicyResponse } from "../../server/policy.types.ts";
import type { PresetsResponse, PresetView } from "../../server/presets.types.ts";

// The preset words in the page's language. The server and the CLI keep the English of preset.builtin.ts; mode and preset names are Claude Code's own.

const modeText = (m: PermissionMode) => ({ itself: MODE_TEXT[m].itself, asks: MODE_TEXT[m].asks, never: MODE_TEXT[m].never });
const bestFor = (id: string) => BUILTINS.find((b) => b.id === id)!.bestFor;

const SAY = words(
  {
    mode: {
      auto: modeText("auto"), default: modeText("default"), acceptEdits: modeText("acceptEdits"), plan: modeText("plan"),
      bypassPermissions: modeText("bypassPermissions"), dontAsk: modeText("dontAsk"),
    } satisfies Record<PermissionMode, unknown>,
    bestFor: { auto: bestFor("auto"), manual: bestFor("manual"), "accept-edits": bestFor("accept-edits"), plan: bestFor("plan"), skip: bestFor("skip") },
    own: "Your own preset.",
    means: {
      auto: "Claude does the work after a safety check and asks you rarely.",
      default: "Claude reads by itself and asks you before edits and most commands.",
      acceptEdits: "Claude edits files in your project and asks you before other commands.",
      plan: "Claude reads and plans, and waits for your OK before it edits.",
      bypassPermissions: "Claude does everything at once, with no safety check.",
      dontAsk: "Claude does only what you allowed before and refuses the rest.",
    } satisfies Record<PermissionMode, string>,
    itself: "By itself:", asks: "Asks:", never: "Never:",
    byHand: (n: number) => `${n} ${n === 1 ? "choice" : "choices"} set by hand.`,
    risk: SKIP_RISK,
    noName: "Give it a name.", longName: (max: number) => `Use at most ${max} characters.`,
    badName: "Use letters, numbers, spaces and punctuation, without a slash.",
    takenName: (name: string) => `"${name}" is already used. Choose another name.`,
    claudeDefault: "Claude Code's default",
    oneProject: "claude-manager is installed in one project only, and presets set your user settings.",
    notSetUp: "claude-manager is not set up yet.",
  },
  {
    mode: {
      auto: { itself: "Semuanya, setelah pemeriksaan keamanan di latar belakang.", asks: "Hanya untuk aturan tanya milik Anda, atau saat pemeriksaan itu terus memblokirnya.", never: "Menjalankan tindakan yang diblokir pemeriksaan." },
      default: { itself: "Membaca file di proyek Anda.", asks: "Sebelum mengubah file dan sebelum sebagian besar perintah.", never: "Mengubah file yang tidak Anda setujui." },
      acceptEdits: { itself: "Membaca dan mengubah file di proyek Anda, serta perintah file sederhana (mkdir, mv, cp, rm).", asks: "Sebelum perintah lain dan apa pun di luar proyek Anda.", never: "Menjalankan perintah lain tanpa bertanya." },
      plan: { itself: "Membaca, menjelajah, dan menulis rencana.", asks: "Anda, untuk menyetujui rencananya. Perintah juga bisa bertanya.", never: "Mengubah file Anda sebelum Anda menyetujui rencananya." },
      bypassPermissions: { itself: "Semuanya, langsung.", asks: "Hanya untuk aturan tanya milik Anda dan untuk menghapus folder penting.", never: "Memeriksa dulu apakah suatu tindakan aman." },
      dontAsk: { itself: "Membaca file di proyek Anda dan memakai tool yang sudah Anda izinkan sebelumnya.", asks: "Tidak ada.", never: "Apa pun yang belum Anda izinkan sebelumnya; itu ditolak." },
    },
    bestFor: {
      auto: "Claude memeriksa tiap langkah dan sesekali bertanya.",
      manual: "Paling cocok bila Anda di depan laptop dan menjawab pertanyaan.",
      "accept-edits": "Paling cocok bila Claude mengubah file dan Anda menyetujui perintah.",
      plan: "Paling cocok bila Anda ingin rencana dulu.",
      skip: "Bawaannya: agent bekerja tanpa bertanya.",
    },
    own: "Preset buatan Anda.",
    means: {
      auto: "Claude mengerjakan setelah pemeriksaan keamanan dan jarang bertanya.",
      default: "Claude membaca sendiri dan bertanya sebelum mengubah file dan sebagian besar perintah.",
      acceptEdits: "Claude mengubah file di proyek Anda dan bertanya sebelum perintah lain.",
      plan: "Claude membaca dan menyusun rencana, lalu menunggu persetujuan Anda sebelum mengubah.",
      bypassPermissions: "Claude mengerjakan semuanya langsung, tanpa pemeriksaan keamanan.",
      dontAsk: "Claude hanya melakukan yang sudah Anda izinkan dan menolak sisanya.",
    },
    itself: "Sendiri:", asks: "Bertanya:", never: "Tidak pernah:",
    byHand: (n) => `${n} pilihan diatur sendiri.`,
    risk: "Claude bisa mengubah atau menghapus apa pun yang bisa diubah atau dihapus akun Anda, dan halaman web atau file berbahaya bisa mengendalikannya, tanpa ada yang menghentikannya lebih dulu.",
    noName: "Beri nama.", longName: (max) => `Paling banyak ${max} karakter.`,
    badName: "Pakai huruf, angka, spasi, dan tanda baca, tanpa garis miring.",
    takenName: (name) => `"${name}" sudah dipakai. Pilih nama lain.`,
    claudeDefault: "Bawaan Claude Code",
    oneProject: "Saat ini claude-manager hanya terpasang di satu proyek, sedangkan preset mengatur pengaturan pengguna Anda.",
    notSetUp: "Penyiapan claude-manager belum dilakukan.",
  },
);

/** The server's notes (preset.facts.ts, presets.api.ts). Mode names, paths, versions, models and setting keys are kept as sent. */
const NOTE = words(
  {
    org: "your organization",
    managed: (mode: string) => `Your organization set the starting mode to ${mode}.`,
    managedWins: (mode: string) => `Your organization set the starting mode to ${mode}; it wins over the preset.`,
    offBy: (who: string, key: string) => `Turned off by ${who} (${key}).`,
    autoOff: (reason: string) => `Auto isn't available here: ${reason}. With Auto, sessions start in Manual.`,
    root: "Claude Code refuses this for the root account.",
    reasonOff: (who: string) => `turned off by ${who}`,
    reasonOld: (version: string) => `Claude Code ${version} is too old`,
    reasonModel: (model: string) => `your model ${model} doesn't support it`,
    planOnly: "With no mode set, your Claude Code version starts in Auto only on some plans. Pick Auto to set it.",
    startsIn: (mode: string) => `Sessions there start in ${mode}.`,
    ignoresAuto: "Claude Code ignores Auto set there and uses its built-in default.",
    ignoresSkip: (mode: string) => `Claude Code ignores ${mode} set there and starts in Manual.`,
  },
  {
    org: "organisasi Anda",
    managed: (mode) => `Organisasi Anda menetapkan mode awal ke ${mode}.`,
    managedWins: (mode) => `Organisasi Anda menetapkan mode awal ke ${mode}; itu mengalahkan preset.`,
    offBy: (who, key) => `Dimatikan oleh ${who} (${key}).`,
    autoOff: (reason) => `Auto tidak tersedia di sini: ${reason}. Dengan Auto, sesi mulai dalam mode Manual.`,
    root: "Claude Code menolak ini untuk akun root.",
    reasonOff: (who) => `dimatikan oleh ${who}`,
    reasonOld: (version) => `Claude Code ${version} terlalu lama`,
    reasonModel: (model) => `model Anda ${model} tidak mendukungnya`,
    planOnly: "Bila mode tidak diatur, versi Claude Code Anda hanya mulai dalam Auto pada paket tertentu. Pilih Auto untuk mengaturnya.",
    startsIn: (mode) => `Sesi di sana mulai dalam mode ${mode}.`,
    ignoresAuto: "Claude Code mengabaikan Auto yang diatur di sana dan memakai bawaannya sendiri.",
    ignoresSkip: (mode) => `Claude Code mengabaikan ${mode} yang diatur di sana dan mulai dalam mode Manual.`,
  },
);

type Note = ReturnType<typeof NOTE>;
const who = (name: string, t: Note): string => (/^your organization$/.test(name) ? t.org : name);
const REASONS: readonly [RegExp, (m: string[], t: Note) => string][] = [
  [/^turned off by (.+)$/, ([, by], t) => t.reasonOff(who(by!, t))],
  [/^Claude Code (\S+) is too old$/, ([, version], t) => t.reasonOld(version!)],
  [/^your model (.+) doesn't support it$/, ([, model], t) => t.reasonModel(model!)],
];
/** The first rule that fits `text`, or null. */
function matched(rules: typeof REASONS, text: string, t: Note): string | null {
  for (const [re, say] of rules) {
    const m = re.exec(text);
    if (m) return say(m, t);
  }
  return null;
}
const NOTES: typeof REASONS = [
  [/^Your organization set the starting mode to (.+); it wins over the preset\.$/, ([, mode], t) => t.managedWins(mode!)],
  [/^Your organization set the starting mode to (.+)\.$/, ([, mode], t) => t.managed(mode!)],
  [/^Turned off by (.+) \((disableBypassPermissionsMode|disableAutoMode)\)\.$/, ([, by, key], t) => t.offBy(who(by!, t), key!)],
  [/^Claude Code refuses this for the root account\.$/, (_, t) => t.root],
  [/^Auto isn't available here: (.+)\. With Auto, sessions start in Manual\.$/, ([text, reason], t) => {
    const said = matched(REASONS, reason!, t);
    return said ? t.autoOff(said) : text!;
  }],
  [/^With no mode set, your Claude Code version starts in Auto only on some plans\. Pick Auto to set it\.$/, (_, t) => t.planOnly],
  [/^Sessions there start in (.+)\.$/, ([, mode], t) => t.startsIn(mode!)],
  [/^Claude Code ignores Auto set there and uses its built-in default\.$/, (_, t) => t.ignoresAuto],
  [/^Claude Code ignores Skip permissions set there and starts in Manual\.$/, (_, t) => t.ignoresSkip(MODE_TEXT.bypassPermissions.label)],
];

/** A note the server sent, in the page's language; one it doesn't know is shown as sent. */
export const noteText = (text: string): string => (currentLang() === "id" ? (matched(NOTES, text, NOTE()) ?? text) : text);

export const skipRisk = (): string => SAY().risk;
export const byLines = (): { itself: string; asks: string; never: string } => SAY();

/** What a card says: the server's English, or the same words in Indonesian (by the preset's id and mode). */
export function cardText(p: PresetView): Pick<PresetView, "bestFor" | "itself" | "asks" | "never"> {
  if (currentLang() !== "id") return p;
  const t = SAY();
  const known = t.bestFor as Readonly<Record<string, string>>;
  return { ...t.mode[p.mode], bestFor: p.ready ? (known[p.id] ?? p.bestFor) : t.own };
}

/** What a mode means in one sentence, plus how many choices were set by hand on top of it. */
export function meaningText(mode: PermissionMode, overrides: PresetDef["overrides"] = {}): string {
  const t = SAY();
  const n = countByHand(overrides);
  return n ? `${t.means[mode]} ${t.byHand(n)}` : t.means[mode];
}

const countByHand = (overrides: PresetDef["overrides"]): number => Object.values(overrides).reduce((sum, cells) => sum + Object.keys(cells).length, 0);

/** `previewLines` of preset.builtin.ts in the page's language. */
export function previewText(d: PresetDef): string[] {
  const t = SAY();
  const mode = t.mode[d.mode];
  const n = countByHand(d.overrides);
  return [`${t.itself} ${mode.itself}`, `${t.asks} ${mode.asks}`, `${t.never} ${mode.never}`, ...(n ? [t.byHand(n)] : [])];
}

/** `nameProblem` of preset.builtin.ts in the page's language: it decides, these words only say why. */
export function nameProblemText(name: string, others: readonly string[]): string | null {
  if (!nameProblem(name, others)) return null;
  const t = SAY();
  const n = name.trim();
  if (!n) return t.noName;
  if (n.length > NAME_MAX) return t.longName(NAME_MAX);
  return /\p{Cc}|\//u.test(n) ? t.badName : t.takenName(n);
}

/**
 * Why presets can't be applied: the server says whether (`why`), the policy's fields say which, in presets.api.ts' order. The
 * presets' `can_apply` is false for every reason; only the policy's means the installed binary, and a run from source says
 * nothing. `setUp` marks the reasons that setting claude-manager up solves.
 */
export function whyNot(why: PresetsResponse["why"], { can_apply, config }: Pick<PolicyResponse, "can_apply" | "config">): { text: string; setUp: boolean } | null {
  if (!why || !can_apply) return null;
  const t = SAY();
  if (config?.scope === "project") return { text: t.oneProject, setUp: true };
  return config ? { text: why, setUp: false } : { text: t.notSetUp, setUp: true };
}

/** The label of the mode in effect; unset is said in words, a set one is Claude Code's own name. */
export const currentMode = (current: PresetsResponse["current"]): string => (current.mode === null ? SAY().claudeDefault : current.label);
