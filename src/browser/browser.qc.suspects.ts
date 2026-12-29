// Which elements of a page axe-core should look at for `browser qc`. Over a whole page axe takes 3 to 4 s in each theme; most
// of that goes to texts anyone can see are fine. `qcSuspects` finds the ones that may not be, in the page itself (it is sent
// there as source text, so it uses nothing from outside); axe alone says what is a fault.

import type { PageOver } from "./browser.qc.dialog.ts";
import type { PictureText } from "./browser.qc.pixels.ts";

/** An element to ask axe about. */
export interface Suspect {
  /** The same at every size and theme where it stands in the same place and looks the same. */
  key: string;
  /** A selector that finds only it. */
  path: string;
  name: string;
  text: string;
  /** The start of its words without the spaces, as axe's piece of HTML has them. */
  start: string;
  /** It was on the first screen of a view; null when nobody knows. */
  top: boolean | null;
}

export interface Suspects {
  /** Texts whose contrast to ask axe about. */
  texts: Suspect[];
  /** Controls and pictures whose name to ask axe about. */
  names: Suspect[];
  /** Texts over a picture or gradient on the screen as it stands: axe cannot tell, the view's picture can. */
  onPicture: PictureText[];
  /** Width of the screen they were seen on. */
  width: number;
  /** Texts over a picture that are not on the screen, or that the picture cannot tell either. */
  offPicture: number;
  /** Other texts nobody is asked about: more than there is time for. */
  unasked: number;
  /** The first of those two. */
  first: { name: string; text: string } | null;
  /** Controls and pictures that may have no name, beyond the ones asked about. */
  unnamed: number;
}

/** `over`: what lies over the whole page; the contrast of a text behind it is not looked at. */
export function qcSuspects(names: boolean, over: PageOver | null, onTop: (el: Element) => boolean | null): Suspects {
  /** The window's size counts a scroll bar too, and on a phone all of a page that is wider than the screen: then far more than is seen. */
  const BAR_MAX = 20;
  const seenOf = (inner: number, visual: number) => (inner - visual > BAR_MAX ? Math.round(visual) : inner);
  const [wide, high] = [seenOf(innerWidth, visualViewport!.width), seenOf(innerHeight, visualViewport!.height)];
  const START_MAX = 60;
  const TEXTS_MAX = 400;
  const PICTURE_TEXTS_MAX = 40;
  const TEXT_MAX = 2000; // PAGE_TEXT_MAX of browser.qc.text.ts
  const NAMES_MAX = 200;
  /** So many boxes are read, over all texts placed freely, to tell what lies under them. */
  let boxesLeft = 20_000;
  /** Rounded colours may differ a little from axe's. */
  const SLACK = 0.01;
  type Rgba = readonly [number, number, number, number];
  const pen = new OffscreenCanvas(1, 1).getContext("2d", { willReadFrequently: true })!;
  const read = new Map<string, Rgba>();
  const rgba = (color: string): Rgba => {
    let c = read.get(color);
    if (!c) {
      pen.clearRect(0, 0, 1, 1);
      pen.fillStyle = color;
      pen.fillRect(0, 0, 1, 1);
      const [r, g, b, a] = pen.getImageData(0, 0, 1, 1).data;
      read.set(color, (c = [r!, g!, b!, a! / 255]));
    }
    return c;
  };
  const light = ([r, g, b]: Rgba) => {
    const [x, y, z] = [r, g, b].map((v) => (v / 255 <= 0.03928 ? v / 255 / 12.92 : ((v / 255 + 0.055) / 1.055) ** 2.4));
    return 0.2126 * x! + 0.7152 * y! + 0.0722 * z!;
  };

  const mixed = (top: Rgba, under: Rgba): Rgba => {
    const mix = (i: 0 | 1 | 2) => top[i] * top[3] + under[i] * (1 - top[3]);
    return [mix(0), mix(1), mix(2), 1];
  };

  /** The colour behind an element's own content; "ask" when axe may know better, "picture" when nobody can tell. */
  type Back = Rgba | "ask" | "picture";
  const scheme = getComputedStyle(document.documentElement).colorScheme;
  const isDark = scheme.includes("dark") && (!scheme.includes("light") || matchMedia("(prefers-color-scheme: dark)").matches);
  const behind = new Map<Element | null, Back>([[null, rgba(isDark ? "#121212" : "white")]]); // Chrome's own paper
  /** What it is drawn in: shadow roots and their slots included. */
  const parentOf = (el: Element): Element | null => {
    if (el.assignedSlot ?? el.parentElement) return el.assignedSlot ?? el.parentElement;
    const root = el.getRootNode();
    return root instanceof ShadowRoot ? root.host : null;
  };
  const backOf = (el: Element | null): Back => {
    const known = behind.get(el);
    if (known) return known;
    const s = getComputedStyle(el!);
    const own = rgba(s.backgroundColor);
    let back: Back;
    if (s.backgroundImage !== "none") back = "picture";
    else if (Number(s.opacity) < 1 || s.filter !== "none" || s.mixBlendMode !== "normal") back = "ask";
    else if (own[3] === 1) back = own;
    else {
      const under = s.position === "absolute" || s.position === "fixed" ? "ask" : backOf(parentOf(el!));
      back = typeof under === "string" ? under : mixed(own, under);
    }
    behind.set(el, back);
    return back;
  };
  const isSolid = (s: CSSStyleDeclaration) => rgba(s.backgroundColor)[3] === 1 && s.opacity === "1";
  /** What is painted under something placed freely, down to the solid parent that holds all of it; the width where that is too much to tell. */
  const underOf = (el: Element): string => {
    const at = el.getBoundingClientRect();
    const holds = (r: DOMRect) => r.left <= at.left && r.top <= at.top && r.right >= at.right && r.bottom >= at.bottom;
    let base = parentOf(el);
    while (base && !(isSolid(getComputedStyle(base)) && holds(base.getBoundingClientRect()))) base = parentOf(base);
    base ??= document.documentElement;
    const all = [base, ...base.querySelectorAll("*")];
    if ((boxesLeft -= all.length) < 0) return `@${innerWidth}`;
    return all.map((e, i) => {
      const r = e.getBoundingClientRect();
      if (el.contains(e) || r.left >= at.right || r.top >= at.bottom || r.right <= at.left || r.bottom <= at.top) return "";
      if (e.shadowRoot) return `@${innerWidth}`;
      const s = getComputedStyle(e);
      const picture = s.backgroundImage !== "none" || e.matches("img,video,canvas,svg");
      return (picture || rgba(s.backgroundColor)[3] > 0) && seen(e) ? `${i}${picture}${s.backgroundColor}${s.opacity}${s.zIndex}` : "";
    }).join("");
  };
  /** All that decides the colour behind it where `backOf` cannot tell. */
  const grounds = new Map<Element | null, string>([[null, ""]]);
  const groundOf = (el: Element | null): string => {
    let ground = grounds.get(el);
    if (ground === undefined) {
      const s = getComputedStyle(el!);
      const free = s.position === "absolute" || s.position === "fixed" ? underOf(el!) : "";
      ground = `${s.backgroundColor}${s.opacity}${s.filter}${s.mixBlendMode}${free};${isSolid(s) ? "" : groundOf(parentOf(el!))}`;
      grounds.set(el, ground);
    }
    return ground;
  };
  /** Two texts with the same look have the same contrast. */
  const lookOf = (el: Element, verdict: "bad" | "ask") => {
    const s = getComputedStyle(el);
    const back = backOf(el);
    return [verdict, s.color, s.textShadow, needOf(s), typeof back === "string" ? groundOf(el) : back].join("|");
  };
  const needOf = (s: CSSStyleDeclaration) => {
    const size = Number.parseFloat(s.fontSize);
    return size >= 24 || (size >= 18.66 && Number(s.fontWeight) >= 700) ? 3 : 4.5;
  };
  const judge = (el: Element): "fine" | "bad" | "ask" | "picture" => {
    const s = getComputedStyle(el);
    const back = backOf(el);
    if (back === "picture") return isOff(el) ? "fine" : back;
    if (back === "ask") return liesOnPicture(el) && !isOff(el) ? "picture" : back;
    if (s.textShadow !== "none") return "ask";
    const [a, b] = [light(mixed(rgba(s.color), back)), light(back)];
    return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05) < needOf(s) + SLACK && !isOff(el) ? "bad" : "fine";
  };
  /** The biggest line of its text that is wholly on the screen, with nothing in front of its middle. */
  const lineOf = (el: Element): DOMRect | null => {
    const node = [...el.childNodes].find((n) => n.nodeType === Node.TEXT_NODE && n.nodeValue?.trim());
    if (!node) return null;
    const range = document.createRange();
    range.selectNodeContents(node);
    const line = [...range.getClientRects()].filter((r) => r.width > 4 && r.height > 4 && r.left >= 0 && r.top >= 0 && r.right <= wide && r.bottom <= high).sort((a, b) => b.width * b.height - a.width * a.height)[0];
    const at = line && document.elementFromPoint(line.left + line.width / 2, line.top + line.height / 2);
    return at && (el.contains(at) || at.contains(el)) ? line : null;
  };
  /** Placed over a picture that is not one of its parents: the first thing behind it that is not see-through is one. */
  const liesOnPicture = (el: Element): boolean => {
    const line = lineOf(el);
    if (!line) return false;
    for (const b of document.elementsFromPoint(line.left + line.width / 2, line.top + line.height / 2)) {
      if (el.contains(b)) continue;
      const s = getComputedStyle(b);
      if (b.matches("img,video,canvas") || s.backgroundImage !== "none") return true;
      if (rgba(s.backgroundColor)[3] === 1) return false;
    }
    return false;
  };
  const named = (el: Element) => {
    const plain = /^[A-Za-z][\w-]*$/;
    const cls = [...el.classList].find((c) => plain.test(c));
    const text = el.matches("input,textarea,select") ? (el.getAttribute("aria-label") ?? el.getAttribute("placeholder") ?? "") : (el as HTMLElement).innerText || "";
    return { name: el.tagName.toLowerCase() + (plain.test(el.id) ? `#${el.id}` : cls ? `.${cls}` : ""), text: text.replace(/\s+/g, " ").trim().slice(0, TEXT_MAX) };
  };
  /** What the view's picture needs to tell its contrast; null when the letters do not stand there in one plain colour. */
  const forPicture = (el: Element): PictureText | null => {
    const s = getComputedStyle(el);
    const [r, g, b, a] = rgba(s.webkitTextFillColor);
    const line = a === 1 && Number.parseFloat(s.webkitTextStrokeWidth) === 0 ? lineOf(el) : null;
    return line && { id: pathOf(el), ...named(el), box: [line.x, line.y, line.width, line.height], ink: [r, g, b], need: needOf(s), shadow: s.textShadow !== "none" };
  };
  /** Part of a control that is switched off: its text may be pale. */
  const isOff = (el: Element | null): boolean => !!el && (el.matches(":disabled,[aria-disabled=true]") || isOff(parentOf(el)));

  const pathOf = (el: Element): string => {
    const steps: string[] = [];
    for (let p: Element | null = el; p; p = p.parentElement) {
      if (p.id && document.querySelectorAll(`#${CSS.escape(p.id)}`).length === 1) return [`#${CSS.escape(p.id)}`, ...steps].join(" > ");
      steps.unshift(p.parentElement ? `:nth-child(${[...p.parentElement.children].indexOf(p) + 1})` : ":root");
    }
    return steps.join(" > ");
  };
  const seen = (el: Element) => el.checkVisibility({ checkVisibilityCSS: true, checkOpacity: true });

  /** Every element with the one to ask axe about: a selector does not reach into a shadow root, so there it is the host. */
  const everything = function* (root: ParentNode, host: Element | null): Generator<readonly [Element, Element]> {
    for (const el of root.querySelectorAll("*")) {
      yield [el, host ?? el];
      if (el.shadowRoot) yield* everything(el.shadowRoot, host ?? el);
    }
  };

  /** Words put into it from outside its shadow root. */
  const slotted = (el: Element) => [...el.querySelectorAll("slot")].some((s) => s.assignedNodes({ flatten: true }).some((n) => n.textContent?.trim() && !(n instanceof Element && n.closest("[aria-hidden=true]"))));
  /** No words of its own, or some that a screen reader does not get. */
  const nameless = (el: Element) => !el.getAttribute("title")?.trim() && !slotted(el) && (
    el.matches("img,input[type=image]") ? !el.hasAttribute("alt")
    : el.matches("input:not([type=submit],[type=reset],[type=button]),select,textarea") ? !(el as HTMLInputElement).labels?.length && !el.getAttribute("aria-label")
    : !el.getAttribute("aria-label") && (!(el as HTMLElement).innerText?.trim() || !!el.querySelector("[aria-hidden=true]")));
  /** Text of its own that is seen; what an element with a shadow root holds is drawn where the slot is. */
  const showsText = (el: Element) => {
    if (el.shadowRoot || el.matches("script,style,noscript,template,option")) return false;
    const parts = el instanceof HTMLSlotElement ? el.assignedNodes() : [...el.childNodes];
    const field = el.matches("select") || (el.matches("input:not([type=checkbox],[type=radio],[type=range],[type=color],[type=image]),textarea") && !!((el as HTMLInputElement).value || (el as HTMLInputElement).placeholder));
    return (field || parts.some((c) => c.nodeType === Node.TEXT_NODE && c.nodeValue?.trim())) && seen(el instanceof HTMLSlotElement ? (parentOf(el) ?? el) : el);
  };

  const [bad, unsure, unnamed] = [new Map<Element, string>(), new Map<Element, string>(), new Map<Element, string>()];
  const note = (to: Map<Element, string>, el: Element, look: string) => void to.set(el, `${to.get(el) ?? ""}${look}`);
  const onPicture: PictureText[] = [];
  let [offPicture, unasked, first] = [0, 0, null as Suspects["first"]];
  for (const [el, ask] of everything(document.body, null)) {
    const verdict = showsText(el) && (!over || over.panel?.contains(ask)) ? judge(el) : "fine";
    const seenOn = verdict === "picture" && ask === el && onPicture.length < PICTURE_TEXTS_MAX ? forPicture(el) : null;
    if (seenOn) onPicture.push(seenOn);
    else if (verdict === "picture") (offPicture++, (first ??= named(el)));
    else if (verdict === "ask" && ask !== el) (unasked++, (first ??= named(el))); // for one text in a shadow root axe would go through all of it
    else if (verdict === "bad") note(bad, ask, lookOf(el, verdict));
    else if (verdict === "ask") note(unsure, ask, lookOf(el, verdict));
    if (names && el.matches("a[href],button,[role=button],[role=link],input:not([type=hidden]),select,textarea,img") && seen(el) && nameless(el)) note(unnamed, ask, "name");
  }
  const texts = [...new Set([...bad.keys(), ...unsure.keys()])];
  const asked = (el: Element, look: string): Suspect => {
    const [path, start] = [pathOf(el), (el.textContent ?? "").replace(/\s+/g, "").slice(0, START_MAX)];
    const own = named(el);
    return { key: [path, own.name, start, look].join("\n"), path, ...own, start, top: onTop(el) };
  };
  return {
    texts: texts.slice(0, TEXTS_MAX).map((el) => asked(el, `${bad.get(el) ?? ""}${unsure.get(el) ?? ""}`)),
    names: [...unnamed].slice(0, NAMES_MAX).map(([el, look]) => asked(el, look)),
    onPicture,
    width: wide,
    offPicture,
    unasked: unasked + Math.max(0, texts.length - TEXTS_MAX),
    first: first ?? (texts.length > TEXTS_MAX ? named(texts[TEXTS_MAX]!) : null),
    unnamed: Math.max(0, unnamed.size - NAMES_MAX),
  };
}
