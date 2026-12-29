// What `browser qc` measures in one view of a page. `qcChecks` is sent to the page as source text (browser.qc.page.ts), so
// it uses nothing from outside itself. A finding must be certain: whatever the page cannot tell is left out or only counted.
import type { PageOver } from "./browser.qc.dialog.ts";
import type { Hit, HitKind, ViewFacts } from "./browser.qc.types.ts";

export interface QcChecks {
  run(phone: boolean): Promise<ViewFacts>;
  /** Whether it was on the first screen in one of the views so far; null when not every element was looked at. */
  onTop(el: Element): boolean | null;
  /** How the pictures stand at the end of the check. */
  pictures(): Promise<PicturesEnd>;
}

/** `loading`: how many are still on their way; `broken`: those that some view was still waiting for. */
export interface PicturesEnd { loading: number; broken: Hit[] }

export function qcChecks(findOver: () => PageOver | null): QcChecks {
  const CONTROLS = "a[href],button,input:not([type=hidden]),select,textarea,summary,[role=button],[role=link],[role=checkbox],[role=radio],[role=switch],[role=tab],[role=menuitem]";
  const BUDGET_MS = 500;
  /** A chart that follows the window with a delay gets this long before "sideways" is believed. */
  const LATE_RESIZE_MS = 250;
  const TEXT_MAX = 2000; // PAGE_TEXT_MAX of browser.qc.text.ts
  const TAP = 24;
  const TRIES_MAX = 12;
  const ids = new WeakMap<Element, number>();
  let last = 0;
  let deadline = 0;
  let onTop: WeakSet<Element> | null = new WeakSet();
  const late = () => performance.now() > deadline;
  const frame = () => new Promise<void>((done) => (requestAnimationFrame(() => done()), setTimeout(done, 100)));

  const css = (el: Element) => getComputedStyle(el);
  const clips = (v: string) => v === "hidden" || v === "clip";
  const isPassword = (el: Element) => el instanceof HTMLInputElement && el.type === "password";
  const idOf = (el: Element) => {
    if (!ids.has(el)) ids.set(el, ++last);
    return ids.get(el)!;
  };
  const isBelow = (el: Element) => el.getBoundingClientRect().top >= visualViewport!.height;
  const hit = (kind: HitKind, el: Element, detail = "", src?: string): Hit => {
    const plain = /^[A-Za-z][\w-]*$/;
    const cls = [...el.classList].find((c) => plain.test(c));
    const name = el.tagName.toLowerCase() + (plain.test(el.id) ? `#${el.id}` : cls ? `.${cls}` : "");
    const said = isPassword(el) ? "" : el.getAttribute("aria-label") || (el as HTMLElement).innerText || el.getAttribute("alt") || el.getAttribute("placeholder") || el.getAttribute("title") || "";
    return { kind, id: idOf(el), name, text: said.replace(/\s+/g, " ").trim().slice(0, TEXT_MAX), detail, src, below: isBelow(el) };
  };

  /** The part of the element its clipping ancestors leave; null when a person cannot see it at all. */
  function shown(el: Element, box = el.getBoundingClientRect()): DOMRect | null {
    if (!el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true, contentVisibilityAuto: true })) return null;
    let { left, top, right, bottom } = box;
    let fixed = false;
    for (let p: Element | null = el; p && p !== document.body && p !== document.documentElement && !fixed; p = p.parentElement) {
      const s = css(p);
      if (s.clipPath.startsWith("inset(") && /inset\((?:50|100)%/.test(s.clipPath)) return null;
      if (s.position === "absolute" && /^rect\((?:0|1)px/.test(s.clip)) return null;
      if (p !== el && (clips(s.overflowX) || clips(s.overflowY))) {
        const r = p.getBoundingClientRect();
        if (clips(s.overflowX)) [left, right] = [Math.max(left, r.left), Math.min(right, r.right)];
        if (clips(s.overflowY)) [top, bottom] = [Math.max(top, r.top), Math.min(bottom, r.bottom)];
      }
      fixed = s.position === "fixed";
    }
    return right - left > 2 && bottom - top > 2 ? new DOMRect(left, top, right - left, bottom - top) : null;
  }
  const inert = (el: Element) => !!el.closest("[inert],[aria-hidden=true],[disabled],[aria-disabled=true]");

  // ---- sideways: the page itself scrolls to the side ----
  function sideways(): Hit[] {
    const root = document.documentElement;
    const [wide, screen] = [root.scrollWidth, root.clientWidth];
    const own = css(root).overflowX;
    if (wide <= screen + 1 || clips(own === "visible" ? css(document.body).overflowX : own)) return [];
    const found: { el: Element; right: number }[] = [];
    const walk = (el: Element): void => {
      const s = css(el);
      if (s.display === "none" || s.position === "fixed") return;
      const r = el.getBoundingClientRect();
      if (r.width && r.right + scrollX > screen + 1) return void found.push({ el, right: r.right + scrollX });
      if (s.overflowX !== "visible" && el !== document.body) return;
      const before = found.length;
      for (const c of el.children) walk(c);
      const inside = r.left + scrollX + el.scrollWidth;
      if (found.length === before && el.scrollWidth > el.clientWidth + 1 && inside > screen + 1) found.push({ el, right: inside }); // a long word
    };
    walk(document.body);
    const widest = found.sort((a, b) => b.right - a.right)[0];
    return [hit("sideways", widest?.el ?? document.body, `${wide} px on a ${screen} px screen`)];
  }

  // ---- cut text: a box that hides the end of its own text without saying so ----
  function ownLines(box: Element): DOMRect[] {
    const lines: DOMRect[] = [];
    const walker = document.createTreeWalker(box, NodeFilter.SHOW_TEXT);
    for (let n = walker.nextNode(), seen = 0; n && seen < 50; n = walker.nextNode(), seen++) {
      if (!n.nodeValue?.trim()) continue;
      let p = n.parentElement!;
      while (p !== box && css(p).display === "inline") p = p.parentElement!;
      if (p !== box) continue; // text of a block inside: a slide or a tab may be hidden on purpose
      const range = document.createRange();
      range.selectNodeContents(n);
      lines.push(...[...range.getClientRects()].filter((r) => r.width > 0 && r.height > 0));
    }
    return lines;
  }
  function cutText(boxes: Element[]): { hits: Hit[]; ellipsis: number } {
    const hits: Hit[] = [];
    let ellipsis = 0;
    for (const box of boxes) {
      if (late()) break;
      const s = css(box);
      if (box.matches("input,textarea,select,[contenteditable]") || !shown(box)) continue;
      const r = box.getBoundingClientRect();
      const [left, top] = [r.left + box.clientLeft, r.top + box.clientTop];
      const [right, bottom] = [left + box.clientWidth, top + box.clientHeight];
      const slack = Math.max(3, Number.parseFloat(s.fontSize) / 4);
      const lines = ownLines(box).filter((l) => l.left < right && l.right > left && l.top >= top - l.height / 2);
      if (!lines.some((l) => l.top + l.height / 2 < bottom)) continue; // nothing of it shows: put away, not cut
      const wide = clips(s.overflowX) && lines.some((l) => (s.direction === "rtl" ? l.right <= right + 1 && l.left < left - slack : l.left >= left - 1 && l.right > right + slack));
      const tall = clips(s.overflowY) && lines.some((l) => l.bottom > bottom + l.height * 0.35);
      if (!wide && !tall) continue;
      const fade = ["::after", "::before"].some((p) => /gradient/.test(getComputedStyle(box, p).backgroundImage)) || s.maskImage !== "none";
      const more = !!box.parentElement?.querySelector("[aria-expanded],summary") || !!(box.id && document.querySelector(`[aria-controls="${CSS.escape(box.id)}"]`));
      const moving = box.getAnimations({ subtree: true }).length > 0;
      if ((wide && !tall && s.textOverflow !== "clip") || s.webkitLineClamp !== "none" || fade || more) ellipsis++;
      else if (!moving) hits.push(hit("cut", box, wide ? "to the side" : "at the bottom"));
    }
    return { hits, ellipsis };
  }

  // ---- covered: another element lies over it and no scrolling frees it ----
  const alpha = (color: string) => (color === "transparent" ? 0 : Number(/(?:rgba\(.*,|\/)\s*([\d.]+)\)$/.exec(color)?.[1] ?? 1));
  const common = (a: Element, b: Element) => {
    let p: Element | null = a;
    while (p && !p.contains(b)) p = p.parentElement;
    return p;
  };
  function branch(over: Element, el: Element) {
    const top = common(over, el);
    let [opaque, pinned, outer] = [false, null as Element | null, over];
    for (let p: Element | null = over; p && p !== top; p = p.parentElement) {
      const s = css(p);
      opaque ||= alpha(s.backgroundColor) >= 0.9 || s.backgroundImage !== "none" || p.matches("img,video,canvas");
      if (s.position === "fixed" || s.position === "sticky") pinned = p;
      outer = p;
    }
    return { opaque, pinned, outer };
  }
  /** What lies over the middle and most of `r`, when that is certainly a fault while the page stands as it does now. */
  function coverOf(el: Element, r: DOMRect, control: boolean): Element | null {
    const at = ([x, y]: number[]) => {
      const o = document.elementFromPoint(r.left + r.width * x!, r.top + r.height * y!);
      return o && !el.contains(o) && !o.contains(el) ? o : null;
    };
    const over = at([0.5, 0.5]);
    if (!over) return null;
    const label = el.closest("label") ?? (el as HTMLInputElement).labels?.[0];
    if (label?.contains(over)) return null;
    const points = control ? [[0.2, 0.2], [0.8, 0.2], [0.2, 0.8], [0.8, 0.8]] : [[0.05, 0.5], [0.25, 0.5], [0.75, 0.5], [0.95, 0.5]];
    const others = points.filter((p) => at(p)).length;
    if (others < 2) return null;
    const { opaque, pinned, outer } = branch(over, el);
    if (!opaque && (!control || over.closest(CONTROLS))) return null; // seen through; or the click still lands on a control
    const o = (pinned ?? outer).getBoundingClientRect();
    if (o.width * o.height >= (innerWidth * innerHeight) / 2) return null; // an open window or menu over the page
    if (pinned && (pinned.matches("[role=dialog],[role=alertdialog],dialog") || /cookie|consent|gdpr/i.test(`${pinned.id} ${pinned.getAttribute("class")}`))) return null; // goes away once answered
    if (!pinned && opaque && others === points.length) return null; // wholly behind something: a slide or a tab that is not its turn
    return over;
  }
  /** The biggest line box of an element: a link that wraps has several. */
  const mainBox = (el: Element) => [...el.getClientRects()].sort((a, b) => b.width * b.height - a.width * a.height)[0] ?? el.getBoundingClientRect();
  const onScreen = (r: DOMRect) => {
    const [x, y] = [r.left + r.width / 2, r.top + r.height / 2];
    return x >= 0 && y >= 0 && x < document.documentElement.clientWidth && y < innerHeight;
  };
  /** Tries to scroll the element free, then puts every scroll place back. */
  function neverFree(el: Element, box: () => DOMRect, control: boolean): boolean {
    const places: [Element, number, number][] = [];
    for (let p: Element | null = el.parentElement; p; p = p.parentElement) places.push([p, p.scrollLeft, p.scrollTop]);
    const [x, y] = [scrollX, scrollY];
    const free = (["center", "end", "start"] as const).some((block) => {
      el.scrollIntoView({ block, inline: "nearest", behavior: "instant" });
      const r = box();
      return !onScreen(r) || !coverOf(el, r, control);
    });
    for (const [p, l, t] of places) if (p.scrollLeft !== l || p.scrollTop !== t) p.scrollTo({ left: l, top: t, behavior: "instant" });
    scrollTo({ left: x, top: y, behavior: "instant" });
    return !free;
  }
  function covered(controls: Element[], texts: Element[], pinned: Element[]): { hits: Hit[]; untried: boolean } {
    const hits: Hit[] = [];
    let untried = false;
    const bars = pinned.filter((p) => shown(p)).map((el) => ({ el, r: el.getBoundingClientRect() }));
    const toEnd = document.documentElement.scrollHeight - innerHeight - scrollY;
    let tries = 0;
    const look = (el: Element, box: () => DOMRect, control: boolean) => {
      if (late() || inert(el) || !shown(el)) return;
      const r = box();
      const y = r.top + r.height / 2 - toEnd;
      // Off the first screen only the end of the page matters: there a bar at the bottom can stay on top for good.
      const underBar = !onScreen(r) && r.top > innerHeight / 2 && bars.some((b) => !b.el.contains(el) && y >= b.r.top && y < b.r.bottom);
      if (!underBar && !(onScreen(r) && coverOf(el, r, control))) return;
      if (++tries > TRIES_MAX) return void (untried = true);
      if (!neverFree(el, box, control)) return;
      const over = underBar ? bars.find((b) => y >= b.r.top && y < b.r.bottom)!.el : coverOf(el, r, control)!;
      hits.push(hit("covered", el, `by ${hit("covered", over).name}`));
    };
    for (const el of controls) if (css(el).pointerEvents !== "none") look(el, () => mainBox(el), true);
    for (const el of texts) {
      const node = [...el.childNodes].find((n) => n.nodeType === Node.TEXT_NODE && n.nodeValue?.trim());
      if (!node || el.closest(CONTROLS)) continue;
      look(el, () => {
        const range = document.createRange();
        range.selectNodeContents(node);
        return range.getClientRects()[0] ?? el.getBoundingClientRect();
      }, false);
    }
    return { hits, untried };
  }

  // ---- too small to tap: WCAG 2.5.8, with its exceptions ----
  function tooSmall(controls: Element[]): Hit[] {
    const worded = new WeakMap<Element, boolean>();
    /** A link inside a sentence: the block around it has words of its own. */
    const inSentence = (el: Element) => {
      if (!css(el).display.startsWith("inline")) return false;
      let block = el.parentElement!;
      while (block !== document.body && css(block).display.startsWith("inline")) block = block.parentElement!;
      if (!worded.has(block)) {
        const walker = document.createTreeWalker(block, NodeFilter.SHOW_TEXT);
        let words = false;
        for (let n = walker.nextNode(); n && !words; n = walker.nextNode()) words = /[\p{L}\p{N}]/u.test(n.nodeValue ?? "") && !n.parentElement!.closest(CONTROLS);
        worded.set(block, words);
      }
      return worded.get(block)!;
    };
    const targets = controls.filter((el) => !inert(el) && shown(el)).map((el) => {
      const boxes = [el, ...el.querySelectorAll("img,svg,span,div"), ...((el as HTMLInputElement).labels ?? [])].map((e) => e.getBoundingClientRect()).filter((r) => r.width && r.height);
      const [l, t] = [Math.min(...boxes.map((r) => r.left)), Math.min(...boxes.map((r) => r.top))];
      const [r, b] = [Math.max(...boxes.map((q) => q.right)), Math.max(...boxes.map((q) => q.bottom))];
      return { el, l, t, r, b, x: (l + r) / 2, y: (t + b) / 2, tiny: r - l < TAP - 0.5 || b - t < TAP - 0.5 };
    }).filter((o) => o.r + scrollX > 0 && o.b + scrollY > 0);
    /** Drawn by the browser itself, so not the page's doing; text fields are wide enough to hit. */
    const native = (el: Element) => el instanceof HTMLInputElement && (!["checkbox", "radio", "range"].includes(el.type) ? !["button", "submit", "reset", "image"].includes(el.type) : css(el).appearance !== "none");
    /** A link of bare words, wide enough and only as low as its line: plain lists of links, which good pages have too. */
    const wordLink = ({ el, l, r }: (typeof targets)[number]) => {
      if (el.tagName !== "A" || r - l < TAP || !el.textContent?.trim() || el.querySelector("img,svg")) return false;
      const s = css(el);
      return s.backgroundImage === "none" && /^rgba\(.*, 0\)$/.test(s.backgroundColor) && !parseFloat(s.borderTopWidth) && !parseFloat(s.paddingTop);
    };
    return targets.filter((a) => {
      if (!a.tiny || late() || native(a.el) || inSentence(a.el) || wordLink(a)) return false;
      const href = a.el.getAttribute("href");
      return targets.some((o) => {
        if (o === a || Math.abs(o.y - a.y) > 2000 || a.el.contains(o.el) || o.el.contains(a.el) || (href && o.el.getAttribute("href") === href)) return false;
        const gap = o.tiny ? Math.hypot(o.x - a.x, o.y - a.y) - TAP / 2 : Math.hypot(Math.max(o.l - a.x, 0, a.x - o.r), Math.max(o.t - a.y, 0, a.y - o.b));
        return gap < TAP / 2 - 0.5;
      });
    }).map((a) => hit("small", a.el, `${Math.round(a.r - a.l)}x${Math.round(a.b - a.t)}`));
  }

  /** Pictures that some view saw while they were still loading. */
  const waited = new Set<HTMLImageElement>();
  /** Not a lazy one nobody scrolled to, nor a dot that counts visitors. */
  const isWaiting = (i: HTMLImageElement) => {
    const isDot = [i.getAttribute("width"), i.getAttribute("height")].some((n) => n !== null && Number.parseInt(n) <= 1);
    return !i.complete && i.loading !== "lazy" && !isDot && i.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true });
  };
  function waits(): Pick<Hit, "id" | "below">[] {
    const all = [...document.images].filter(isWaiting);
    for (const i of all) waited.add(i);
    return all.map((i) => ({ id: idOf(i), below: isBelow(i) }));
  }
  /** The window has its own size again, so one that a view saw may be hidden by now. */
  async function picturesEnd(): Promise<PicturesEnd> {
    const loading = [...document.images].filter((i) => isWaiting(i) || (waited.has(i) && !i.complete)).length;
    return { loading, broken: await broken([...waited].filter((i) => i.isConnected && (!i.checkVisibility() || shown(i)))) };
  }
  const pictures = () => broken([...document.images].filter((i) => shown(i)));

  async function broken(among: HTMLImageElement[]): Promise<Hit[]> {
    const dead = among.filter((i) => i.complete && i.currentSrc && !i.naturalWidth);
    const failed = await Promise.all(dead.slice(0, 50).map((i) => i.decode().then(() => false, () => true)));
    return dead.filter((_, n) => failed[n]).map((i) => hit("picture", i, "", i.currentSrc));
  }

  /** Without this setting a phone lays the page out about 980 px wide and shows all of it, small. */
  const zoomed = () => !document.querySelector<HTMLMetaElement>("meta[name=viewport i]")?.content.trim();

  return {
    onTop: (el) => onTop && onTop.has(el),
    pictures: picturesEnd,
    async run(phone) {
      scrollTo({ left: 0, top: 0, behavior: "instant" });
      deadline = performance.now() + BUDGET_MS;
      const [boxes, pinned, texts]: Element[][] = [[], [], []];
      let n = 0;
      for (const el of document.body.querySelectorAll("*")) {
        if (++n % 500 === 0 && late()) {
          onTop = null;
          break;
        }
        const [s, r] = [css(el), el.getBoundingClientRect()];
        if (r.width && r.bottom > 0 && r.top < visualViewport!.height) onTop?.add(el);
        if (s.position === "fixed" || s.position === "sticky") pinned!.push(el);
        if ((clips(s.overflowX) && el.scrollWidth > el.clientWidth + 1) || (clips(s.overflowY) && el.scrollHeight > el.clientHeight + 1)) boxes!.push(el);
        if (texts!.length < 200 && [...el.childNodes].some((c) => c.nodeType === Node.TEXT_NODE && c.nodeValue?.trim()) && onScreen(r)) texts!.push(el);
      }
      const controls = [...document.querySelectorAll(CONTROLS)];
      const cut = cutText(boxes!);
      const over = findOver();
      const infront = (els: Element[]) => (over ? els.filter((el) => over.panel?.contains(el)) : els);
      const under = covered(infront(controls), infront(texts!), pinned!);
      const tiny = phone && zoomed(); // then nothing has the size or width it was made for
      const hits = [...cut.hits, ...under.hits, ...(phone && !tiny ? tooSmall(controls) : [])];
      const partial = late();
      let wide: Hit[] = tiny ? [{ kind: "zoomed", id: 0, name: "", text: "", detail: "it has no viewport setting" }] : sideways();
      if (!tiny) for (const until = performance.now() + LATE_RESIZE_MS; wide.length && performance.now() < until; wide = sideways()) await frame();
      const waiting = waits(); // first: one that fails from here on is told at the end
      return { hits: [...wide, ...hits, ...(await pictures())], waits: waiting, ellipsis: cut.ellipsis, partial, untried: under.untried, over: over && { kind: over.kind, label: over.label } };
    },
  };
}
