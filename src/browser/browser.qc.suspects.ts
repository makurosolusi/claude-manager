// Which elements of a page axe-core should look at for `browser qc`. Over a whole page axe takes 3 to 4 s in each theme; most
// of that goes to texts anyone can see are fine. `qcSuspects` finds the ones that may not be, in the page itself (it is sent
// there as source text, so it uses nothing from outside); axe alone says what is a fault.

export interface Suspects {
  /** A selector for each text whose contrast to ask axe about. */
  texts: string[];
  /** A selector for each control or picture whose name to ask axe about. */
  names: string[];
  /** Texts nobody was asked about: on a picture, where axe cannot tell either, or more than there is time for. */
  unasked: number;
  /** Controls and pictures that may have no name, beyond the ones asked about. */
  unnamed: number;
}

export function qcSuspects(names: boolean): Suspects {
  const TEXTS_MAX = 400;
  const NAMES_MAX = 200;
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

  const over = (top: Rgba, under: Rgba): Rgba => {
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
      back = typeof under === "string" ? under : over(own, under);
    }
    behind.set(el, back);
    return back;
  };
  const judge = (el: Element): "fine" | "bad" | "ask" | "picture" => {
    const s = getComputedStyle(el);
    const back = backOf(el);
    if (typeof back === "string") return back;
    if (s.textShadow !== "none") return "ask";
    const [a, b] = [light(over(rgba(s.color), back)), light(back)];
    const size = Number.parseFloat(s.fontSize);
    const need = size >= 24 || (size >= 18.66 && Number(s.fontWeight) >= 700) ? 3 : 4.5;
    return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05) < need + SLACK && !isOff(el) ? "bad" : "fine";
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
    return (el.matches("input,textarea,select") || parts.some((c) => c.nodeType === Node.TEXT_NODE && c.nodeValue?.trim())) && seen(el instanceof HTMLSlotElement ? (parentOf(el) ?? el) : el);
  };

  const [bad, unsure, unnamed] = [new Set<Element>(), new Set<Element>(), new Set<Element>()];
  let unasked = 0;
  for (const [el, ask] of everything(document.body, null)) {
    const verdict = showsText(el) ? judge(el) : "fine";
    if (verdict === "bad") bad.add(ask);
    else if (verdict === "picture" || (verdict === "ask" && ask !== el)) unasked++; // for one text in a shadow root axe would go through all of it
    else if (verdict === "ask") unsure.add(ask);
    if (names && el.matches("a[href],button,[role=button],[role=link],input:not([type=hidden]),select,textarea,img") && seen(el) && nameless(el)) unnamed.add(ask);
  }
  const texts = [...new Set([...bad, ...unsure])];
  return {
    texts: texts.slice(0, TEXTS_MAX).map(pathOf),
    names: [...unnamed].slice(0, NAMES_MAX).map(pathOf),
    unasked: unasked + Math.max(0, texts.length - TEXTS_MAX),
    unnamed: Math.max(0, unnamed.size - NAMES_MAX),
  };
}
