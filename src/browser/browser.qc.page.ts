import { qcChecks, type QcChecks } from "./browser.qc.checks.ts";
import { qcDialog } from "./browser.qc.dialog.ts";
import { qcSuspects } from "./browser.qc.suspects.ts";
import type { ViewFacts } from "./browser.qc.types.ts";

// The side of `browser qc` that runs in the page: it remembers how the page stood, switches the page's own theme mark when
// it does not follow the system setting, waits until a view stands still, and puts everything back. It lives under one hidden
// key of `window` between the steps of a batch and is gone after `end`.

export type Theme = "light" | "dark";

/** What the page is, before anything was changed. */
export interface PageStart {
  href: string;
  title: string;
  /** The document's type: a PDF or a picture is no page to check. */
  type: string;
  /** When this page began to load (epoch ms), to tell its requests from an earlier page's. */
  began: number;
  /** Nothing on it to see or use. */
  empty: boolean;
  /** It was still changing when the wait ended. */
  restless: boolean;
  /** Seconds since it began when it had still not finished loading after the wait; 0 for a page that had. */
  loading: number;
}

export interface PageLook {
  /** The themes looked at so far show the same colours. */
  same: boolean;
}

export interface PageEnd {
  /** The theme marks that had to be switched, as the page does not follow the system by itself. */
  marks: string[];
  /** This is not the page the check began on: it went elsewhere meanwhile. */
  moved?: boolean;
}

interface QcPage {
  begin(): Promise<PageStart>;
  /** Run once in light and once in dark before any view: finds out whether there are two themes and how to switch them. */
  look(theme: Theme): Promise<PageLook>;
  view(theme: Theme, phone: boolean): Promise<ViewFacts>;
  onTop: QcChecks["onTop"];
  /** Resolves once the page stands still, after its size was changed. */
  still(): Promise<void>;
  end(): Promise<PageEnd>;
}

function qcPage(key: symbol, checks: QcChecks): QcPage {
  const ATTRS = ["data-theme", "data-mantine-color-scheme", "data-bs-theme"];
  /** An empty page may still be about to draw itself. */
  const EMPTY_MS = 2000;
  const SETTLE_MS = 1000;
  const QUIET_MS = 120;
  /** Comes after every timer of the page that is due by now, also a "0 ms" one, which the browser holds back for up to 4 ms. */
  const TURN_MS = 5;
  /** Less than this share of changed colours is an advert or a counter, not a theme. */
  const THEME_SHARE = 0.02;
  const root = document.documentElement;
  const holders = [root, document.body].filter(Boolean);
  const NAMES = [...ATTRS, "class"];
  const marksBefore = holders.map((el) => NAMES.map((n) => el.getAttribute(n)));
  const scrolled = [...document.querySelectorAll("*")].filter((el) => el.scrollTop || el.scrollLeft).map((el) => [el, el.scrollLeft, el.scrollTop] as const);
  const [x, y, focused] = [scrollX, scrollY, document.activeElement];
  const marks = new Set<string>();
  let firstColours: WeakMap<Element, string> | null = null;
  let same = false;
  /** The classes `dark` and `light` an element was seen to use. */
  const themeWords = new Map<Element, Set<Theme>>();

  const pause = (ms: number) => new Promise<void>((done) => setTimeout(done, ms));
  const frames = () => Promise.race([new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done()))), pause(200)]);

  /** Waits for fonts, two frames and running transitions, 1 s at most. A transition is ended at once: its colours are not the page's. */
  async function settle(): Promise<void> {
    const end = performance.now() + SETTLE_MS;
    await Promise.race([document.fonts.ready, pause(SETTLE_MS)]);
    for (;;) {
      await frames();
      const running = document.getAnimations().filter((a) => a.playState === "running" && Number.isFinite(Number(a.effect?.getComputedTiming().endTime)));
      if (!running.length || performance.now() > end) return;
      for (const a of running) if (a instanceof CSSTransition) a.finish();
      const others = running.filter((a) => !(a instanceof CSSTransition)).map((a) => a.finished.catch(() => null)); // cancelled is over too
      if (others.length) await Promise.race([Promise.all(others), pause(Math.max(0, end - performance.now()))]);
    }
  }
  const isEmpty = () => !document.body?.innerText.trim() && !document.querySelector("img,svg,canvas,video,iframe,object,embed,input,button,select,textarea");
  /** Resolves true when the page stopped changing, false when the time is over. */
  async function quiet(): Promise<boolean> {
    let changed = performance.now();
    const watch = new MutationObserver(() => void (changed = performance.now()));
    watch.observe(document, { subtree: true, childList: true, characterData: true, attributes: true });
    const start = performance.now();
    const calm = () => performance.now() - changed >= QUIET_MS;
    try {
      for (;;) {
        await pause(20);
        const over = performance.now() - start >= (isEmpty() ? EMPTY_MS : SETTLE_MS);
        const pictures = [...document.images].every((i) => i.complete || i.loading === "lazy");
        if (calm() && (over || (document.readyState === "complete" && pictures && !isEmpty()))) {
          // While the thread is blocked the time passes too, and this look may run before what the page has waiting.
          await pause(TURN_MS);
          if (calm()) return true;
        }
        if (over) return false;
      }
    } finally {
      watch.disconnect();
    }
  }

  /** The colours of the first elements, to tell whether two themes differ at all. */
  function readColours(): WeakMap<Element, string> {
    const map = new WeakMap<Element, string>();
    for (const el of sample()) {
      const s = getComputedStyle(el);
      map.set(el, [s.color, s.backgroundColor, s.borderTopColor, s.backgroundImage].join());
    }
    return map;
  }
  const sample = () => [...holders, ...[...document.body.querySelectorAll("*")].slice(0, 800)];
  function differs(before: WeakMap<Element, string>): boolean {
    const now = readColours();
    const both = sample().filter((el) => before.has(el));
    const changed = both.filter((el) => before.get(el) !== now.get(el));
    return changed.length > both.length * THEME_SHARE || holders.some((el) => changed.includes(el));
  }

  /** Turns marks that say the other theme; true when there were any. */
  function turnMarks(theme: Theme): boolean {
    const other = theme === "dark" ? "light" : "dark";
    let turned = false;
    for (const el of holders) {
      for (const a of ATTRS) {
        if (el.getAttribute(a) !== other) continue;
        el.setAttribute(a, theme);
        marks.add(a);
        turned = true;
      }
      const words = themeWords.get(el) ?? new Set<Theme>();
      if (el.classList.contains("dark")) words.add("dark"); // light is then most often just its absence
      if (el.classList.contains("light")) words.add("light").add("dark");
      themeWords.set(el, words);
      for (const word of words) {
        if (el.classList.contains(word) === (word === theme)) continue;
        el.classList.toggle(word, word === theme);
        marks.add(`class ${word}`);
        turned = true;
      }
    }
    return turned;
  }
  /** A page often carries no mark until its theme is picked: tries each known one and keeps the first that changes the colours. */
  async function tryMarks(before: WeakMap<Element, string>): Promise<boolean> {
    /** Sets these marks; keeps them when the colours change, else takes them off again. */
    const works = async (names: string[], theme: Theme) => {
      const old = names.map((n) => root.getAttribute(n));
      const undo = () => names.forEach((n, i) => (old[i] === null ? root.removeAttribute(n) : root.setAttribute(n, old[i]!)));
      for (const n of names) root.setAttribute(n, n === "class" ? `${root.className} ${theme}` : theme);
      await settle();
      if (differs(before)) return names.length > 1 ? (undo(), await settle(), true) : true;
      undo();
      return false;
    };
    const all = ["class", ...ATTRS];
    for (const theme of ["dark", "light"] as const) {
      if (!(await works(all, theme))) continue; // all at once first: most pages without a second theme are done with two tries
      for (const name of all) {
        if (!(await works([name], theme))) continue;
        marks.add(name === "class" ? `class ${theme}` : name);
        return true;
      }
    }
    await settle();
    return false;
  }
  async function dress(theme: Theme): Promise<void> {
    await settle();
    if (!same && turnMarks(theme)) await settle();
  }

  /** Puts a mark back; a class list keeps what the page itself changed meanwhile. */
  function restoreMark(el: Element, name: string, before: string | null): void {
    const now = el.getAttribute(name);
    if (now === before) return;
    const plain = (v: string | null) => (v ?? "").split(/\s+/).filter((c) => c && c !== "dark" && c !== "light").sort().join(" ");
    if (name !== "class" || plain(now) === plain(before)) return before === null ? el.removeAttribute(name) : el.setAttribute(name, before);
    for (const c of ["dark", "light"]) el.classList.toggle(c, !!before?.split(/\s+/).includes(c));
  }

  return {
    onTop: checks.onTop,
    still: settle,
    async begin() {
      const still = await quiet();
      await settle();
      return { href: location.href, title: document.title, type: document.contentType, began: performance.timeOrigin, empty: isEmpty(), restless: !still, loading: document.readyState === "complete" ? 0 : performance.now() / 1000 };
    },
    async look(theme) {
      await dress(theme);
      if (firstColours) same = !differs(firstColours) && !(await tryMarks(firstColours));
      else firstColours = readColours();
      return { same };
    },
    async view(theme, phone) {
      await dress(theme);
      return checks.run(phone);
    },
    async end() {
      await settle();
      holders.forEach((el, i) => NAMES.forEach((n, j) => restoreMark(el, n, marksBefore[i]![j]!)));
      for (const [el, left, top] of scrolled) el.scrollTo({ left, top, behavior: "instant" });
      scrollTo({ left: x, top: y, behavior: "instant" });
      if (focused instanceof HTMLElement && focused !== document.body && document.activeElement !== focused) focused.focus({ preventScroll: true });
      delete (window as unknown as Record<symbol, unknown>)[key];
      return { marks: [...marks] };
    },
  };
}

const KEY = `Symbol.for("claude-manager.qc")`;
/** In the error of every step that found another page in place of the one the check began on. */
export const MOVED = "the page went elsewhere";

/** A page still being read gets this long; `open` has waited for it before. */
const PARSE_MS = 5000;

/**
 * Puts the page side in place and says what the page is. An older one that a stopped run left is closed first. A PDF or a
 * picture gets none: only what it is.
 */
export const beginScript = (): string =>
  `(async()=>{const k=${KEY},t=Date.now();while(document.readyState==="loading"&&Date.now()-t<${PARSE_MS})await new Promise(r=>setTimeout(r,20));` +
  `if(!/html/.test(document.contentType)||!document.body)return JSON.stringify({href:location.href,title:document.title,type:document.contentType,began:performance.timeOrigin,empty:false,restless:false,loading:0});` +
  `if(window[k])await window[k].end();const page=(${qcPage.toString()})(k,(${qcChecks.toString()})(${qcDialog.toString()}));Object.defineProperty(window,k,{value:page,configurable:true});return JSON.stringify(await page.begin())})()`;
/** Runs only on the page the check began on; one that came in its place has no page side. */
const onPage = (call: string): string => `(async()=>{if(!window[${KEY}])throw new Error("${MOVED}");return JSON.stringify(await ${call})})()`;
export const lookScript = (theme: Theme): string => onPage(`window[${KEY}].look("${theme}")`);
export const viewScript = (theme: Theme, phone: boolean): string => onPage(`window[${KEY}].view("${theme}",${phone})`);
/** What axe should look at in the theme shown now; `names`: also controls and pictures that may have none. */
export const suspectsScript = (names: boolean): string => onPage(`(${qcSuspects.toString()})(${names},(${qcDialog.toString()})(),window[${KEY}].onTop)`);
/** For each list how many of its selectors find nothing at the size shown now, once the page stands still. */
export const stillThereScript = (lists: string[][]): string => onPage(`(async()=>{await window[${KEY}].still();return ${JSON.stringify(lists)}.map((l)=>l.filter((s)=>!document.querySelector(s)).length)})()`);
/** Harmless when there is nothing to put back. */
export const endScript = (): string => `(async()=>JSON.stringify(window[${KEY}]?await window[${KEY}].end():{marks:[],moved:true}))()`;
/** How the window stands, asked before anything is changed. */
export const STANCE_SCRIPT = `JSON.stringify({began:performance.timeOrigin,width:innerWidth,height:innerHeight,scale:devicePixelRatio,dark:matchMedia("(prefers-color-scheme: dark)").matches,calm:matchMedia("(prefers-reduced-motion: reduce)").matches})`;
