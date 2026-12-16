/** What a key does in the image viewer. */
export type LightboxAct = "close" | "prev" | "next" | "zoomIn" | "zoomOut" | "fit";

const KEYS: Record<string, LightboxAct> = { Escape: "close", ArrowLeft: "prev", ArrowRight: "next", "+": "zoomIn", "=": "zoomIn", "-": "zoomOut", "0": "fit" };

/** The viewer action of `key`, or null for a key it ignores. */
export const lightboxAct = (key: string): LightboxAct | null => KEYS[key] ?? null;

/** Index `d` steps from `i` in a list of `n`, wrapping at both ends. */
export const stepIndex = (i: number, d: number, n: number): number => (((i + d) % n) + n) % n;
