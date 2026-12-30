// The least of a DOM that react-dom/client can draw into, for tests that must see a second render (a static render draws once).
// No layout, no events, no selectors: rows, attributes and text only.

type Props = Record<string, unknown>;

class TinyNode {
  childNodes: TinyNode[] = [];
  parentNode: TinyNode | null = null;
  // On the base class: a test that puts its own focus or cursor move on the element prototype and deletes it falls back to these.
  focus(): void {}
  setSelectionRange(): void {}
  constructor(readonly nodeType: number, readonly nodeName: string, public nodeValue: string | null = null) {}
  get ownerDocument(): unknown { return doc; }
  get firstChild(): TinyNode | null { return this.childNodes[0] ?? null; }
  get lastChild(): TinyNode | null { return this.childNodes.at(-1) ?? null; }
  get nextSibling(): TinyNode | null { const all = this.parentNode?.childNodes ?? []; return all[all.indexOf(this) + 1] ?? null; }
  get textContent(): string { return this.nodeValue ?? this.childNodes.map((c) => c.textContent).join(""); }
  set textContent(v: string) { if (this.nodeType === 3) this.nodeValue = v; else { this.childNodes = []; if (v) this.appendChild(new TinyNode(3, "#text", v)); } }
  appendChild(n: TinyNode): TinyNode { return this.insertBefore(n, null); }
  append(n: TinyNode): void { this.appendChild(n); }
  insertBefore(n: TinyNode, before: TinyNode | null): TinyNode {
    n.parentNode?.removeChild(n);
    this.childNodes.splice(before ? this.childNodes.indexOf(before) : this.childNodes.length, 0, n);
    n.parentNode = this;
    return n;
  }
  removeChild(n: TinyNode): TinyNode { this.childNodes = this.childNodes.filter((c) => c !== n); n.parentNode = null; return n; }
  contains(n: TinyNode | null): boolean { for (let x = n; x; x = x.parentNode) if (x === this) return true; return false; }
  addEventListener(): void {}
  removeEventListener(): void {}
}

/** How wide every element is; a test may put its own functions here, and must put these back. */
export const layout = { scrollWidth: () => 0, clientWidth: () => 0 };

class TinyElement extends TinyNode {
  readonly attributes = new Map<string, string>();
  readonly style: Props = { setProperty(k: string, v: string) { this[k] = v; } };
  get scrollWidth(): number { return layout.scrollWidth(); }
  get clientWidth(): number { return layout.clientWidth(); }
  scrollHeight = 0; clientHeight = 0; scrollTop = 0; scrollLeft = 0;
  constructor(name: string, readonly namespaceURI: string) { super(1, name.toUpperCase()); }
  get tagName(): string { return this.nodeName; }
  /** React reads these when it draws a `<select>`. */
  get options(): TinyNode[] { return this.childNodes; }
  setAttribute(k: string, v: unknown): void { this.attributes.set(k, String(v)); }
  removeAttribute(k: string): void { this.attributes.delete(k); }
  getAttribute(k: string): string | null { return this.attributes.get(k) ?? null; }
  hasAttribute(k: string): boolean { return this.attributes.has(k); }
  querySelector(): null { return null; }
  querySelectorAll(): [] { return []; }
  closest(): null { return null; }
  scrollTo(): void {}
  getBoundingClientRect() { return { top: 0, left: 0, right: 0, bottom: 0, width: 0, height: 0 }; }
}

const HTML = "http://www.w3.org/1999/xhtml";
const doc = {
  nodeType: 9, nodeName: "#document", visibilityState: "visible", activeElement: null, parentNode: null, get ownerDocument() { return null; },
  createElement: (name: string) => new TinyElement(name, HTML), createElementNS: (ns: string, name: string) => new TinyElement(name, ns),
  createTextNode: (v: string) => new TinyNode(3, "#text", v), createComment: (v: string) => new TinyNode(8, "#comment", v),
  addEventListener() {}, removeEventListener() {}, getElementById: () => null, querySelector: () => null, querySelectorAll: () => [],
};
const root = new TinyElement("html", HTML);
Object.assign(doc, { documentElement: root, body: root });
class Never {}
class Observer { observe() {} unobserve() {} disconnect() {} }
const win: Props = {
  document: doc, addEventListener() {}, removeEventListener() {}, dispatchEvent: () => true, HTMLIFrameElement: Never, HTMLElement: TinyElement, ResizeObserver: Observer, location: { protocol: "http:", host: "localhost", hash: "" },
  matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }), requestAnimationFrame: (fn: () => void) => setTimeout(fn, 16), cancelAnimationFrame: (id: number) => clearTimeout(id),
};
Object.assign(doc, { defaultView: win });

/** Puts the tiny page in place; returns what puts the old globals back (call it in `afterAll`: other test files share this process). */
export function installTinyDom(): () => void {
  const g = globalThis as unknown as Props;
  const names = ["window", ...Object.keys(win)];
  const old = names.map((k) => [k, Object.getOwnPropertyDescriptor(g, k)] as const);
  for (const k of names) Object.defineProperty(g, k, { value: k === "window" ? win : win[k], configurable: true, writable: true });
  return () => { for (const [k, d] of old) { if (d) Object.defineProperty(g, k, d); else delete g[k]; } };
}

/** An empty box to draw into. */
export const tinyBox = () => new TinyElement("div", HTML) as unknown as HTMLElement;

/** Presses the first element in the box whose text or `aria-label` is `text` and that has an `onClick`, through the props React keeps on its element. */
export function press(box: HTMLElement, text: string): void {
  const find = (n: TinyNode): (() => void) | null => {
    const props = Object.entries(n).find(([k]) => k.startsWith("__reactProps$"))?.[1] as { onClick?: (e: object) => void } | undefined;
    if (props?.onClick && (n.textContent === text || (n instanceof TinyElement && n.getAttribute("aria-label") === text))) return () => props.onClick!({ stopPropagation() {}, currentTarget: { closest: () => null } });
    for (const c of n.childNodes) { const hit = find(c); if (hit) return hit; }
    return null;
  };
  const go = find(box as unknown as TinyNode);
  if (!go) throw new Error(`nothing to press says "${text}"`);
  go();
}

/** Presses the button that opens a window and whose text holds `name`. */
export function pressOpener(box: HTMLElement, name: string): void {
  const find = (n: TinyNode): boolean => {
    if (n instanceof TinyElement && n.getAttribute("aria-haspopup") === "dialog" && n.textContent.includes(name)) {
      const props = Object.entries(n).find(([k]) => k.startsWith("__reactProps$"))![1] as { onClick: () => void };
      props.onClick();
      return true;
    }
    return n.childNodes.some(find);
  };
  if (!find(box as unknown as TinyNode)) throw new Error(`nothing opens a window for "${name}"`);
}

/** Gives the tiny page's `<dialog>` its two methods; returns what takes them away again. */
export function stubDialog(): () => void {
  const proto = Object.getPrototypeOf(tinyBox()) as { showModal?: () => void; close?: () => void };
  proto.showModal = function (this: { open?: boolean }) { this.open = true; };
  proto.close = function (this: { open?: boolean }) { this.open = false; };
  return () => { delete proto.showModal; delete proto.close; };
}

/** What stands in the box, as text to compare; the numbers React gives its own ids are left out. */
export function markupOf(box: HTMLElement): string {
  const write = (n: TinyNode): string => {
    if (!(n instanceof TinyElement)) return n.nodeValue ?? "";
    const attrs = [...n.attributes].sort(([a], [b]) => a.localeCompare(b)).map(([k, v]) => ` ${k}="${v.replace(/_r_[0-9a-z]+_/g, "#")}"`).join("");
    return `<${n.tagName}${attrs}>${n.childNodes.map(write).join("")}</>`;
  };
  return (box as unknown as TinyElement).childNodes.map(write).join("\n");
}
