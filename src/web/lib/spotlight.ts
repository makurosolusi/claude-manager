import { useEffect } from "react";
import { parseHash } from "./hash.route.ts";
import { REFOCUS_EVENT } from "./settings.routes.ts";

/** How long a target is looked for: it may render only after its data loads. */
export const SPOT_WAIT_MS = 3000;
const SPOT_POLL_MS = 100;
/** How long the highlight ring stays (and pulses, unless the owner prefers reduced motion). */
export const SPOT_SHOW_MS = 3000;
/** Bubbles up from a target before it is shown: a fold component that is not a `<details>` listens for it and opens itself. */
export const SPOT_REVEAL_EVENT = "spotlight:reveal";
/** The ring; `motion-safe:` keeps it still under prefers-reduced-motion. */
const RING = ["ring-2", "ring-ring", "ring-offset-2", "ring-offset-background", "motion-safe:animate-pulse"];

/** The element for a focus id: `data-spot="<id>"`, else a settings entry's `setting-<id>`, else a plain element id. */
const findSpot = (id: string): HTMLElement | null =>
  document.querySelector<HTMLElement>(`[data-spot="${id.replace(/["\\]/g, "\\$&")}"]`) ?? document.getElementById(`setting-${id}`) ?? document.getElementById(id);

let run = 0;
let hideLast: (() => void) | null = null;

function show(el: HTMLElement): void {
  hideLast?.();
  el.dispatchEvent(new CustomEvent(SPOT_REVEAL_EVENT, { bubbles: true }));
  for (let p: HTMLElement | null = el; p; p = p.parentElement) if (p.tagName === "DETAILS") p.setAttribute("open", "");
  const reduce = typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;
  el.scrollIntoView?.({ block: "center", behavior: reduce ? "auto" : "smooth" });
  if (el.tabIndex < 0 && !el.hasAttribute?.("tabindex")) el.tabIndex = -1; // a plain row can take focus
  el.focus?.({ preventScroll: true }); // keyboard users continue from the target
  el.classList.add(...RING);
  el.dataset.flash = ""; // settings rows also tint their background (data-[flash])
  const hide = () => { clearTimeout(timer); el.classList.remove(...RING); delete el.dataset.flash; if (hideLast === hide) hideLast = null; };
  const timer = setTimeout(hide, SPOT_SHOW_MS);
  hideLast = hide;
}

/**
 * Shows the control for `id` (see findSpot): waits up to SPOT_WAIT_MS for it, opens every closed `<details>` around it
 * (and fires SPOT_REVEAL_EVENT for other folds), scrolls it to the center and rings it for SPOT_SHOW_MS.
 * Resolves true once shown, false when it never appeared or a newer call took over.
 */
export function spotlight(id: string): Promise<boolean> {
  const mine = ++run;
  const until = Date.now() + SPOT_WAIT_MS;
  return new Promise((resolve) => {
    const look = () => {
      if (mine !== run || !id) return resolve(false);
      const el = findSpot(id);
      if (el) { show(el); return resolve(true); }
      if (Date.now() >= until) return resolve(false);
      setTimeout(look, SPOT_POLL_MS);
    };
    look();
  });
}

/** Spotlights the `?focus=<id>` of a hash address (the current one by default); false when it has none. */
export function focusFromUrl(hash: string = location.hash): Promise<boolean> {
  const id = parseHash(hash).params.get("focus");
  return id ? spotlight(id) : Promise.resolve(false);
}

/** Runs focusFromUrl on load, when the page or its `?focus=` changes, and on REFOCUS_EVENT (the same address picked again). Mount once, app-wide. */
export function useFocusFromUrl(): void {
  useEffect(() => {
    let last = "";
    const target = () => { const r = parseHash(location.hash); return `${r.path}?${r.params.get("focus") ?? ""}`; };
    const onHash = () => { if (target() !== last) { last = target(); void focusFromUrl(); } };
    const again = () => { last = target(); void focusFromUrl(); };
    onHash();
    addEventListener("hashchange", onHash);
    addEventListener(REFOCUS_EVENT, again);
    return () => { removeEventListener("hashchange", onHash); removeEventListener(REFOCUS_EVENT, again); };
  }, []);
}
