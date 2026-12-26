// "Not now": a suggestion stays away for a day on this device. Shared by every page with suggestions; `key` names the page's own list.

const HIDDEN_MS = 86_400_000;

/** id to the time it may come back; expired and malformed entries are dropped. */
function load(key: string, now: number): Record<string, number> {
  try {
    const raw: unknown = JSON.parse(localStorage.getItem(key) ?? "{}");
    return Object.fromEntries(Object.entries(raw ?? {}).filter((e): e is [string, number] => typeof e[1] === "number" && e[1] > now));
  } catch (e) {
    console.warn(`could not read the dismissed suggestions "${key}"`, e);
    return {};
  }
}

export const readDismissed = (key: string, now: number): ReadonlySet<string> => new Set(Object.keys(load(key, now)));

export function dismiss(key: string, id: string, now: number): void {
  try {
    localStorage.setItem(key, JSON.stringify({ ...load(key, now), [id]: now + HIDDEN_MS }));
  } catch (e) {
    console.warn(`could not keep "${id}" dismissed in "${key}"`, e);
  }
}
