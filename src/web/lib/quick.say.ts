import { words } from "../../lang/lang.ts";
import type { QuickHalt, QuickWhy } from "../../voice/quick.types.ts";
import type { QUICK_STEPS } from "../../voice/quick.words.ts";
import { DESKTOP_NAME } from "../../desktop/desktop.name.ts";

// A spoken order's steps and reasons as the owner reads them (T-2373). Pure. Text that is typed is never part of the result.

type Verb = (typeof QUICK_STEPS)[number];
type WindowOp = "left" | "right" | "fill" | "min" | "full" | "close" | "front" | "move" | "size";

// Keys with the modifiers in MODS order.
const ANY_APP = ["cmd+c", "cmd+x", "cmd+v", "cmd+z", "cmd+shift+z", "cmd+a", "cmd+s", "cmd+f", "cmd+p", "cmd+n", "cmd+q"] as const;
const IN_BROWSER = ["cmd+t", "cmd+w", "cmd+shift+t", "cmd+r", "cmd+l"] as const;
type Shortcut = (typeof ANY_APP)[number] | (typeof IN_BROWSER)[number];
// A regex, not a list: these are app names, not words to translate.
const BROWSER = /^(safari|(google )?chrome|firefox|brave( browser)?|(microsoft )?edge|arc|opera|vivaldi)$/i;

const q = (name: string) => `"${name}"`;

const STEP = words(
  {
    one: "One step",
    verb: {
      app: (n: string) => `Open ${n}`, click: (n: string) => `Click ${q(n)}`, double: (n: string) => `Double-click ${q(n)}`,
      right: (n: string) => `Right-click ${q(n)}`, hover: (n: string) => `Point at ${q(n)}`, fill: (n: string) => `Fill in ${q(n)}`,
      type: () => "Type text", key: (keys: string) => `Press ${keys}`, check: (n: string) => `Turn on ${q(n)}`, uncheck: (n: string) => `Turn off ${q(n)}`,
      scroll: (n: string) => `Scroll ${q(n)}`, wait: (n: string) => `Wait for ${q(n)}`, set: (n: string, to: string) => `Set ${q(n)} to ${to}`,
      menu: (path: string) => `Choose ${path}`,
      window: {
        left: "Move the window to the left", right: "Move the window to the right", fill: "Make the window fill the screen",
        min: "Minimise the window", full: "Make the window full screen", close: "Close the window", front: "Bring the window to the front",
        move: "Move the window", size: "Resize the window",
      } satisfies Record<WindowOp, string>,
      clear: () => "Clear all notifications",
    } satisfies Record<Verb, unknown>,
    shortcut: {
      "cmd+c": "Copy", "cmd+x": "Cut", "cmd+v": "Paste", "cmd+z": "Undo", "cmd+shift+z": "Redo", "cmd+a": "Select all",
      "cmd+s": "Save", "cmd+f": "Find", "cmd+p": "Print", "cmd+n": "New", "cmd+q": "Quit the app",
      "cmd+t": "Open a new tab", "cmd+w": "Close the tab", "cmd+shift+t": "Reopen the closed tab", "cmd+r": "Reload the page",
      "cmd+l": "Go to the address box",
    } satisfies Record<Shortcut, string>,
    pause: "Wait a moment",
    gone: (n: string) => `Wait until ${q(n)} is gone`,
  },
  {
    one: "Satu langkah",
    verb: {
      app: (n) => `Buka ${n}`, click: (n) => `Klik ${q(n)}`, double: (n) => `Klik dua kali ${q(n)}`,
      right: (n) => `Klik kanan ${q(n)}`, hover: (n) => `Arahkan ke ${q(n)}`, fill: (n) => `Isi ${q(n)}`,
      type: () => "Ketik teks", key: (keys) => `Tekan ${keys}`, check: (n) => `Nyalakan ${q(n)}`, uncheck: (n) => `Matikan ${q(n)}`,
      scroll: (n) => `Gulir ${q(n)}`, wait: (n) => `Tunggu ${q(n)}`, set: (n, to) => `Atur ${q(n)} ke ${to}`,
      menu: (path) => `Pilih ${path}`,
      window: {
        left: "Pindahkan jendela ke kiri", right: "Pindahkan jendela ke kanan", fill: "Penuhi layar dengan jendela",
        min: "Ciutkan jendela", full: "Jadikan jendela layar penuh", close: "Tutup jendela", front: "Bawa jendela ke depan",
        move: "Pindahkan jendela", size: "Ubah ukuran jendela",
      },
      clear: () => "Tutup semua notifikasi",
    },
    shortcut: {
      "cmd+c": "Salin", "cmd+x": "Potong", "cmd+v": "Tempel", "cmd+z": "Batalkan", "cmd+shift+z": "Ulangi", "cmd+a": "Pilih semua",
      "cmd+s": "Simpan", "cmd+f": "Cari", "cmd+p": "Cetak", "cmd+n": "Buat baru", "cmd+q": "Tutup aplikasi",
      "cmd+t": "Buka tab baru", "cmd+w": "Tutup tab", "cmd+shift+t": "Buka lagi tab yang ditutup", "cmd+r": "Muat ulang halaman",
      "cmd+l": "Ke kotak alamat",
    },
    pause: "Tunggu sebentar",
    gone: (n) => `Tunggu sampai ${q(n)} hilang`,
  },
);

// Words and quotes as desktop.steps.ts reads them.
const WORD = /\s*(?:((?:"(?:\\.|[^"\\])*"|'[^']*'|[^\s"'])+)|(["']))/y;
const PART = /"((?:\\.|[^"\\])*)"|'([^']*)'|([^"']+)/g;
const KINDS = new Set(["button", "link", "field", "checkbox", "radio", "menu", "tab", "row", "image", "text"]);
const FLAGS = new Set(["--hold", "--for", "--pause"]);
const OPS = new Set<string>(["left", "right", "fill", "min", "full", "close", "front", "move", "size"] satisfies WindowOp[]);
const MODS: Record<string, string> = { cmd: "⌘", shift: "⇧", alt: "⌥", ctrl: "⌃" };
const NAMED_KEYS: Record<string, string> = { up: "↑", down: "↓", left: "←", right: "→", return: "Enter", escape: "Esc" };

interface Word { v: string; quoted: boolean }

/** null when a quote is left open. */
function split(line: string): Word[] | null {
  const found: Word[] = [];
  WORD.lastIndex = 0;
  for (let m = WORD.exec(line); m; m = WORD.exec(line)) {
    if (m[2]) return null;
    let v = "", quoted = false;
    for (const [, double, single, bare] of m[1]!.matchAll(PART)) {
      quoted ||= bare === undefined;
      v += bare ?? single ?? double!.replace(/\\(["\\nt])/g, (_, c: string) => (c === "n" || c === "t" ? " " : c));
    }
    found.push({ v, quoted });
  }
  return found;
}

const keyName = (key: string): string => {
  const low = key.toLowerCase();
  return MODS[low] ?? NAMED_KEYS[low] ?? low.charAt(0).toUpperCase() + low.slice(1);
};
/** ⌘T, ⌘⇧Enter. A last "+" is the plus key. */
const keysSay = (combo: string): string => combo.split(/\+(?!$)/).map(keyName).join("");

/** The name a step is about: past a kind word and #n. A bare number is no name. */
function target(rest: Word[]): { name: string; after: Word[] } | null {
  let i = 0;
  while (rest[i] && !rest[i]!.quoted && (KINDS.has(rest[i]!.v) || /^#\d+$/.test(rest[i]!.v))) i++;
  const word = rest[i];
  if (!word?.v || (!word.quoted && /^\d+(,\d+)?$/.test(word.v))) return null;
  return { name: word.v, after: rest.slice(i + 1).filter((w) => w.quoted || !/^#\d+$/.test(w.v)) };
}

/** The app the last `app` line of `lines` opened. */
function appIn(lines: string[]): string | undefined {
  for (let i = lines.length - 1; i >= 0; i--) {
    const [head, name] = split(lines[i]!) ?? [];
    if (head?.v === "app" && name?.v) return name.v;
  }
}

/** The shortcut in words; null when it has none where it is pressed. */
function shortcutSay(combo: string, before: string[]): string | null {
  const parts = combo.toLowerCase().split(/\+(?!$)/);
  const key = parts.pop()!;
  if (parts.some((p) => !(p in MODS))) return null;
  const is = [...Object.keys(MODS).filter((m) => parts.includes(m)), key].join("+");
  const known = (list: readonly string[]) => list.includes(is);
  if (!known(ANY_APP) && !(known(IN_BROWSER) && BROWSER.test(appIn(before) ?? ""))) return null;
  return STEP().shortcut[is as Shortcut];
}

/** A line's verb and its words without the flags; null when it cannot be read. */
function parts(line: string): { verb: Verb; rest: Word[] } | null {
  const all = split(line);
  if (!all?.length) return null;
  const [head, ...tail] = all as [Word, ...Word[]];
  const rest = tail.filter((w, i) => !(!w.quoted && FLAGS.has(w.v)) && !(tail[i - 1] && !tail[i - 1]!.quoted && FLAGS.has(tail[i - 1]!.v)));
  return { verb: head.v as Verb, rest };
}

/** The thing on the screen a line is after; null when it has no name that may be shown. */
function thing(line: string): string | null {
  const got = parts(line);
  if (!got) return null;
  const { verb, rest } = got;
  switch (verb) {
    case "app": case "menu": return rest[0]?.v || null;
    case "click": case "double": case "right": case "hover": case "check": case "uncheck": case "scroll": return target(rest)?.name ?? null;
    case "wait": return target(rest[0]?.v === "gone" && !rest[0].quoted ? rest.slice(1) : rest)?.name ?? null;
    // Without a second word the first may be the text itself.
    case "fill": case "set": {
      const at = target(rest);
      return at?.after.length ? at.name : null;
    }
    case "type": case "key": case "window": case "clear": return null;
    default:
      verb satisfies never;
      return null;
  }
}

function read(line: string, before: string[]): string | null {
  const got = parts(line);
  if (!got) return null;
  const { verb, rest } = got;
  const t = STEP();
  switch (verb) {
    case "type": return rest.length ? t.verb.type() : null;
    case "clear": return rest[0]?.v === "notifications" ? t.verb.clear() : null;
    case "key": return rest[0]?.v ? (shortcutSay(rest[0].v, before) ?? t.verb.key(keysSay(rest[0].v))) : null;
    case "app": case "menu": return rest[0]?.v ? t.verb[verb](rest[0].v) : null;
    case "window": {
      const op = rest.find((w) => !w.quoted && OPS.has(w.v));
      return op ? t.verb.window[op.v as WindowOp] : null;
    }
    case "wait": {
      const gone = rest[0]?.v === "gone" && !rest[0].quoted;
      if (rest[0] && !rest[0].quoted && /^[\d.]+(ms|s)$/.test(rest[0].v)) return t.pause;
      const at = target(gone ? rest.slice(1) : rest);
      return at && (gone ? t.gone(at.name) : t.verb.wait(at.name));
    }
    case "set": {
      const at = target(rest);
      return at?.after[0] ? t.verb.set(at.name, at.after[0].v) : null;
    }
    case "fill": {
      // Without a second word the first may be the text itself.
      const at = target(rest);
      return at?.after.length ? t.verb.fill(at.name) : null;
    }
    case "click": case "double": case "right": case "hover": case "check": case "uncheck": case "scroll": {
      const at = target(rest);
      return at && t.verb[verb](at.name);
    }
    default:
      verb satisfies never;
      return null;
  }
}

/** A step line in words, `before` being the lines ahead of it; one that cannot be read is never shown as written. */
export const stepSay = (line: string, before: string[] = []): string => read(line, before) ?? STEP().one;

const WHY = words(
  {
    off: `${DESKTOP_NAME} is off`, unsupported: "this Mac cannot do that", permission: "macOS has not allowed it yet",
    locked: "the Mac is locked", busy: (who: string) => `${who || "another agent"} is using the Mac`, paused: "you have the mouse",
    asking: "a question is waiting for your answer", stopped: "Stop was pressed", "see-first": "", changed: "the screen changed",
    secure: "that is a password box", never: "that window may not be touched", denied: "you said no", helper: "", "bad-input": "",
    "not-found": "what was asked for is not in that window", ambiguous: "more than one thing has that name", covered: "something lies over what was asked for",
    disabled: "what was asked for is switched off", "not-as-typed": "it shows something else than was asked", "other-app": "another app came to the front",
    away: "its window is out of sight", cancelled: "it was cancelled", "bad-line": "", manager: "", "broke-off": "",
    "too-long": "it took too long", "no-screen": "the screen could not be seen", unsaid: "", closing: "the dashboard was closed", error: "",
  } satisfies Record<Exclude<QuickWhy | QuickHalt, "busy">, string> & { busy: (who: string) => string },
  {
    off: `${DESKTOP_NAME} mati`, unsupported: "Mac ini belum bisa melakukannya", permission: "macOS belum mengizinkannya",
    locked: "Mac terkunci", busy: (who) => `${who || "agent lain"} sedang memakai Mac`, paused: "mouse sedang Anda pakai",
    asking: "ada pertanyaan yang menunggu jawaban Anda", stopped: "Hentikan sudah ditekan", "see-first": "", changed: "layarnya berubah",
    secure: "itu kotak password", never: "jendela itu tidak boleh disentuh", denied: "Anda menjawab tidak", helper: "", "bad-input": "",
    "not-found": "yang dicari tidak ada di jendela itu", ambiguous: "ada lebih dari satu dengan nama itu", covered: "yang dicari tertutup sesuatu",
    disabled: "yang dicari sedang tidak bisa dipakai", "not-as-typed": "isinya tidak sama dengan yang diminta", "other-app": "aplikasi lain muncul di depan",
    away: "jendelanya tidak terlihat", cancelled: "dibatalkan", "bad-line": "", manager: "", "broke-off": "",
    "too-long": "terlalu lama", "no-screen": "layarnya tidak bisa dilihat", unsaid: "", closing: "dashboard ditutup", error: "",
  },
);

type Named = "not-found" | "ambiguous" | "covered" | "disabled";
const WHY_NAMED = words(
  {
    "not-found": (n: string) => `${q(n)} is not in that window`, ambiguous: (n: string) => `there is more than one ${q(n)}`,
    covered: (n: string) => `something lies over ${q(n)}`, disabled: (n: string) => `${q(n)} is switched off`,
  } satisfies Record<Named, unknown>,
  {
    "not-found": (n) => `${q(n)} tidak ada di jendela itu`, ambiguous: (n) => `ada lebih dari satu ${q(n)}`,
    covered: (n) => `${q(n)} tertutup sesuatu`, disabled: (n) => `${q(n)} sedang tidak bisa dipakai`,
  },
);

/** Why an order was not carried out whole, in a few plain words; "" when there is nothing worth saying.
 *  `about`: the failed step's line, whose thing is then named. */
export function whySay(why: QuickWhy | QuickHalt | undefined, who?: string, about?: string): string {
  if (!why) return "";
  const t = WHY();
  const named = WHY_NAMED();
  const name = about && why in named ? thing(about) : null;
  if (name) return named[why as Named](name);
  return why === "busy" ? t.busy(who ?? "") : (t[why] ?? "");
}
