// Fake elements and document for the drive tests (the repo has no DOM library): just what drive.target.ts and drive.run.ts use.
import { PRIVATE_SELECTOR } from "../src/web/lib/drive.guard.ts";

export class FakeEl extends EventTarget {
  attrs = new Map<string, string>();
  children: FakeEl[] = [];
  parentElement: FakeEl | null = null;
  clicks = 0;
  checked?: boolean;
  value = "";
  options: FakeEl[] = [];
  rect = { top: 10, bottom: 30, left: 0, width: 100, height: 20 };
  onClick: ((el: FakeEl) => void) | null = null;
  constructor(public tagName: string, attrs: Record<string, string> = {}, public text = "") {
    super();
    for (const [k, v] of Object.entries(attrs)) this.attrs.set(k, v);
  }
  get textContent(): string { return this.text + this.children.map((c) => c.textContent).join(" "); }
  set textContent(v: string) { this.text = v; this.children = []; }
  getAttribute(k: string): string | null { return this.attrs.get(k) ?? null; }
  setAttribute(k: string, v: string) { this.attrs.set(k, v); }
  removeAttribute(k: string) { this.attrs.delete(k); }
  getBoundingClientRect() { return this.rect; }
  readonly nodeType = 1;
  get childNodes(): unknown[] { return [{ nodeType: 3, textContent: this.text }, ...this.children]; }
  /** Knows one selector, the private regions' one; null for any other. */
  querySelector(sel = ""): FakeEl | null {
    if (sel !== PRIVATE_SELECTOR) return null;
    for (const c of this.children) {
      const hit = c.getAttribute("data-drive") === "private" ? c : c.querySelector(sel);
      if (hit) return hit;
    }
    return null;
  }
  /** Toggles what a browser click toggles (checkbox, summary of a <details>, aria-expanded), then runs onClick. */
  click() {
    this.clicks++;
    if (this.tagName === "INPUT" && this.getAttribute("type") === "checkbox") this.checked = !this.checked;
    if (this.tagName === "INPUT" && this.getAttribute("type") === "radio") this.checked = true;
    if (this.tagName === "SUMMARY" && this.parentElement) {
      const p = this.parentElement;
      if (p.getAttribute("open") === null) p.setAttribute("open", ""); else p.removeAttribute("open");
    }
    const exp = this.getAttribute("aria-expanded");
    if (exp !== null) this.setAttribute("aria-expanded", exp === "true" ? "false" : "true");
    this.onClick?.(this);
  }
  add(...kids: FakeEl[]): this {
    for (const k of kids) { k.parentElement = this; this.children.push(k); }
    return this;
  }
}

/** A document over a tree: querySelectorAll walks it in document order (the selector only picks dialogs or a radio group). */
export class FakeDoc {
  title = "Dashboard";
  constructor(public root: FakeEl) {}
  all(): FakeEl[] {
    const out: FakeEl[] = [];
    const walk = (e: FakeEl) => { out.push(e); e.children.forEach(walk); };
    walk(this.root);
    return out;
  }
  querySelectorAll(sel: string): FakeEl[] {
    if (sel.startsWith("dialog")) return this.all().filter((e) => e.tagName === "DIALOG" || /dialog/.test(e.getAttribute("role") ?? ""));
    const radio = /^input\[type=radio\]\[name="(.*)"\]$/.exec(sel);
    if (radio) return this.all().filter((e) => e.tagName === "INPUT" && e.getAttribute("type") === "radio" && e.getAttribute("name") === radio[1]);
    return this.all();
  }
  querySelector(sel: string): FakeEl | null {
    const spot = /data-spot="(.*)"/.exec(sel)?.[1];
    return this.all().find((e) => spot !== undefined && e.getAttribute("data-spot") === spot) ?? null;
  }
  getElementById(id: string): FakeEl | null { return this.all().find((e) => e.getAttribute("id") === id) ?? null; }
}

export const el = (tag: string, attrs: Record<string, string> = {}, text = "") => new FakeEl(tag, attrs, text);
