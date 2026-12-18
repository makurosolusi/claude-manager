// Terminal names: Indonesian fruit names as defaults, and the rules for a name the owner types. Pure (the server imports it too).

/** Default names, handed out in this order. */
export const FRUIT_NAMES = [
  "mangga", "rambutan", "salak", "durian", "manggis", "jeruk", "pisang", "nangka", "pepaya", "sirsak",
  "duku", "langsat", "kelengkeng", "belimbing", "jambu", "sawo", "markisa", "alpukat", "semangka", "melon",
  "nanas", "kedondong", "sukun", "cempedak", "matoa", "bengkoang", "ceri", "delima", "anggur", "apel",
  "pir", "terong-belanda", "gandaria", "kesemek", "srikaya",
] as const;

export const NAME_MAX = 40;

const key = (name: string) => name.toLocaleLowerCase();

/** The first fruit no terminal uses; once all are used, "<fruit>-2", then "-3" and so on. */
export function pickName(used: Iterable<string>): string {
  const taken = new Set([...used].map(key));
  for (let round = 1; ; round++) {
    for (const fruit of FRUIT_NAMES) {
      const name = round === 1 ? fruit : `${fruit}-${round}`;
      if (!taken.has(key(name))) return name;
    }
  }
}

/** A typed name checked: trimmed, 1 to 40 characters, and not used (any letter case) by another terminal of the project. */
export function checkName(raw: string, others: Iterable<string>): { ok: true; name: string } | { ok: false; error: string } {
  const name = raw.trim();
  if (!name) return { ok: false, error: "Give the terminal a name." };
  if ([...name].length > NAME_MAX) return { ok: false, error: `A name is at most ${NAME_MAX} characters.` };
  if ([...others].some((o) => key(o) === key(name))) return { ok: false, error: `Another terminal is already called "${name}".` };
  return { ok: true, name };
}
