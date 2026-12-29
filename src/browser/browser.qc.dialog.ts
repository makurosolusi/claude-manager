// Is something open over the whole page, so that what is behind it cannot be judged? `qcDialog` is sent to the page as source
// text, so it uses nothing from outside itself.

export interface PageOver {
  /** The dialog itself, whose content can be judged; null for a bare layer. */
  panel: Element | null;
  kind: "dialog" | "layer";
  /** What it calls itself, else its tag with id or class. */
  label: string;
}

export function qcDialog(): PageOver | null {
  const DIALOGS = "dialog[open],[role=dialog],[role=alertdialog],[aria-modal=true]";
  const THINGS = "a[href],button,input,select,textarea,p,h1,h2,h3,h4,li,td,label,span";
  /** This share of the screen under it is "over the page"; a cookie bar covers far less. */
  const MOST = 0.8;
  const GRID = 5;
  const THINGS_MAX = 60;
  const LABEL_MAX = 2000; // PAGE_TEXT_MAX of browser.qc.text.ts
  const [w, h] = [document.documentElement.clientWidth, innerHeight];
  const words = (el: Element | null | undefined) => ((el as HTMLElement | null)?.innerText ?? "").replace(/\s+/g, " ").trim();
  const top = (x: number, y: number): Element | null => {
    let el = document.elementFromPoint(x, y);
    for (let inner = el?.shadowRoot?.elementFromPoint(x, y); inner && inner !== el; inner = inner.shadowRoot?.elementFromPoint(x, y)) el = inner;
    return el;
  };
  const up = (el: Element): Element | null => el.parentElement ?? (el.getRootNode() instanceof ShadowRoot ? (el.getRootNode() as ShadowRoot).host : null);
  const big = (el: Element) => {
    const r = el.getBoundingClientRect();
    return Math.max(0, Math.min(r.right, w) - Math.max(r.left, 0)) * Math.max(0, Math.min(r.bottom, h) - Math.max(r.top, 0)) >= w * h * MOST;
  };
  const named = (panel: Element) => {
    const by = panel.getAttribute("aria-labelledby")?.split(/\s+/).map((id) => words(document.getElementById(id))).join(" ").trim();
    return panel.getAttribute("aria-label")?.trim() || by || words(panel.querySelector("h1,h2,h3,h4,[role=heading]"));
  };
  const tagOf = (el: Element) => {
    const plain = /^[A-Za-z][\w-]*$/;
    const cls = [...el.classList].find((c) => plain.test(c));
    return el.tagName.toLowerCase() + (plain.test(el.id) ? `#${el.id}` : cls ? `.${cls}` : "");
  };
  const over = (panel: Element | null, layer: Element | null): PageOver => {
    const it = (panel ?? layer)!;
    return { panel: panel ?? (words(layer) ? layer : null), kind: panel ? "dialog" : "layer", label: ((panel && named(panel)) || tagOf(it)).slice(0, LABEL_MAX) };
  };

  const modal = [...document.querySelectorAll("dialog:modal")].at(-1);
  if (modal) return over(modal, null);

  const tops: Element[] = [];
  for (let i = 0; i < GRID; i++) for (let j = 0; j < GRID; j++) tops.push(top((w * (i + 0.5)) / GRID, (h * (j + 0.5)) / GRID) ?? document.documentElement);
  const roots = new Set<Document | ShadowRoot>([document, ...tops.map((el) => el.getRootNode() as Document | ShadowRoot)]);
  /** The dialog that lies on top at its own middle. */
  const panel = [...roots].flatMap((root) => [...root.querySelectorAll(DIALOGS)]).filter((el) => {
    const r = el.getBoundingClientRect();
    const at = r.width && r.height ? top(r.left + r.width / 2, r.top + r.height / 2) : null;
    return !!at && el.contains(at);
  }).at(-1) ?? null;
  /** A fixed box over most of the screen, or one placed there with nothing written on it but the dialog. */
  const isLayer = (el: Element) => {
    const { position } = getComputedStyle(el);
    return (position === "fixed" || (position === "absolute" && words(el) === (panel && el.contains(panel) ? words(panel) : ""))) && big(el);
  };
  const layers = new Map<Element, Element | null>();
  const layerOf = (el: Element): Element | null => {
    if (!layers.has(el)) {
      const parent = up(el);
      layers.set(el, isLayer(el) ? el : parent && layerOf(parent));
    }
    return layers.get(el)!;
  };
  const inPanel = (el: Element) => !!panel?.contains(el);
  const under = tops.filter((el) => inPanel(el) || layerOf(el));
  if (under.length < tops.length * MOST) return null;

  /** It lies over the page only when something of the page is really behind it: an app may live in such a box itself. */
  let looked = 0;
  for (const el of document.querySelectorAll(THINGS)) {
    if (looked >= THINGS_MAX) break;
    if (inPanel(el) || !el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })) continue;
    const r = el.getBoundingClientRect();
    const [x, y] = [r.left + r.width / 2, r.top + r.height / 2];
    if (!r.width || !r.height || x < 0 || y < 0 || x >= w || y >= h || !(words(el) || el.matches("button,input,select,textarea"))) continue;
    looked++;
    const at = top(x, y);
    if (!at) continue;
    const layer = layerOf(at);
    if ((layer && !layer.contains(el) && !el.contains(layer)) || (inPanel(at) && big(panel!))) return over(panel, layer);
  }
  return null;
}
