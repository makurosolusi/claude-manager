// The call "hai manager" known by its sound (T-2781): the recogniser hears it but writes it in any spelling ("Hai Menejah", "mana jer").
// Every pattern and list here was counted on recordings (test/fixtures/wake.heard.json); change them only against those.

export interface Word {
  /** Without accents and case. */
  plain: string;
  end: number;
  /** A sentence ended (. ? ! …) between the word before and this one. */
  opens: boolean;
  /** A pause of any kind stood between the word before and this one. */
  paused: boolean;
}

/** A pause stands here: punctuation, a dash, or a hyphen with a space after it. */
const PAUSE = /[,:!.?;…–—]|-(?=\s)/;

/** The words of `text`; noise tags like "[music]" are blanked first. Letters joined by a hyphen are one word ("Mana-jer"). */
export function wordsIn(text: string): Word[] {
  const shown = text.replace(/\*[^*]*\*|\[[^\]]*\]|\([^)]*\)/g, (tag) => " ".repeat(tag.length));
  let last: number | null = null;
  return [...shown.matchAll(/[\p{L}\p{N}\p{M}'’]+(?:(?<=[\p{L}\p{M}'’])-(?=\p{L})[\p{L}\p{N}\p{M}'’]+)*/gu)].map((m) => {
    const gap = last === null ? "" : shown.slice(last, m.index);
    last = m.index + m[0].length;
    return { plain: m[0].normalize("NFD").replace(/[\p{M}'’-]/gu, "").toLowerCase(), end: last, opens: /[.?!…]/.test(gap), paused: PAUSE.test(gap) };
  });
}

/** hai hay hei hey hi heei haei hkei, halo hello hallo. Not "he" or "ha": "he managed it" is a story. */
export const HAIL = /^(?!h[ea]$)(h+k?[aeiy]+|h[ae]l+o+)$/;
/** ok oke okay okey ukei ukai. Also an everyday word ("sudah oke"), so it greets only where his speech or a sentence opens. */
export const OKAY = /^[ou]k+[aeiy]*$/;
/** What a greeting becomes when its h is lost, and the sounds people begin with. */
export const LEAD: ReadonlySet<string> = new Set(["a", "ah", "ai", "ay", "e", "eh", "ei", "ey", "i", "oh", "o", "uh", "ya", "yah", "ye", "yeay", "kiai", "kyai", "h", "nah", "iya"]);
/** "manager" alone, without a greeting: only what nobody writes for another word. */
const STRICT = /^m[ae](n|nn)[aei]{1,2}(j|g|gg|dj)[ae]r$/;
/** After a greeting. */
const LOOSE_J = /^(h?i)?m[aeiy]+h?[aeiy]*n+[aeiouy]*(j|g|gg|dj)[aeiouy]*[aeiy](r|rs|k|h|t|d|s)?$/;
const LOOSE_Y = /^(h?i)?m[aeiy]+h?[aeiy]*n+[aeiouy]*(y|ch|c|dr?|h)[aeiouy]*[aeiy]rs?$/;
const N_FIRST = /^i?n[aeiy]+n[aeiouy]+(j|g|c|ch|y)[aeiy]+r?$/;
const TWO_A = /^(h?i)?m[aeiy]+n+y?[aeiou]*$/;
/** "jar", "gear", "gir", "iga" and "agar" are words of their own ("mana jar kacanya", "mana iga bakarnya"). */
const TWO_B = /^(?!(jar|gear|gir|iga|agar)$)((i|a)?(j|g|y|n[iy]g)[aeiy]+r|(i[jg]|j)[aei])$/;
/** No word this long is the name; the patterns are never run on it (they take seconds on a run of thousands of letters). */
const NAME_MAX = 16;
/** Real words that sound like it. */
const REAL: ReadonlySet<string> = new Set("mandar mandir mandiri manja mangga manggis mangkir menjaga menuju menagih mengejar mengajar mengait mengais mengayak menggaet menggait menggaya menguar menguat menjak menegas menegah meniga menaga menyadar menyiar menyigi menyihir mencair minder minggat minggir meander mender manage managed manages manga manjat menjet mengi mengek mencar".split(" "));
/** Only words that ask may follow "manager" alone without a pause: a bare verb after "manajer" is just as often a story about somebody. */
export const ASK: ReadonlySet<string> = new Set(["tolong", "coba", "mohon", "bantu", "bisakah", "please"]);

/** How many words from `i` sound like "manager" (0 = none). `loose`: something before it already says it is a call. */
export function nameLen(w: readonly Pick<Word, "plain">[], i: number, loose: boolean): number {
  const a = w[i]?.plain, second = w[i + 1]?.plain;
  if (!a || a.length > NAME_MAX) return 0;
  const b = second && second.length <= NAME_MAX ? second : undefined;
  if (STRICT.test(a)) return 1;
  if (!loose || (REAL.has(a) && !(b && TWO_A.test(a) && TWO_B.test(b)))) return 0;
  if (LOOSE_J.test(a) || LOOSE_Y.test(a) || N_FIRST.test(a)) return 1;
  return b && TWO_A.test(a) && TWO_B.test(b) ? 2 : 0;
}

/** What ends before word `j` stands apart: nothing, a pause or a request follows. */
export const standsApart = (w: readonly Word[], j: number): boolean => !w[j] || w[j].paused || ASK.has(w[j].plain);

/** Where a "manager" without a greeting ends in the text of `w`, if one begins at word `at`: after at most two LEAD sounds, and
 *  standing apart. Else null. */
export function aloneEnd(w: readonly Word[], at: number): number | null {
  let i = at;
  while (i < at + 2 && LEAD.has(w[i]?.plain ?? "")) i++;
  const n = nameLen(w, i, i > at);
  if (!n) return null;
  // "A manager, for example, ..." is English.
  if (i > at && w[i - 1]!.plain === "a" && /^managers?$/.test(w[i]!.plain)) return null;
  return standsApart(w, i + n) ? w[i + n - 1]!.end : null;
}

/** A call name as it sounds: spellings that are said alike become one. */
export const fold = (plain: string): string =>
  plain.replace(/ph|v/g, "f").replace(/z/g, "s").replace(/ck|c|q/g, "k").replace(/y/g, "i").replace(/(\p{L})\1+/gu, "$1").replace(/h$/, "");
