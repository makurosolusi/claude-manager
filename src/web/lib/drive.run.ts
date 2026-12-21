import { DRIVE_OPS, DRIVE_SCROLL, DRIVE_TAB_TIMEOUT_MS, DRIVE_UNDO_DEPTH, type DriveArgs, type DriveError, type DriveResult } from "../../host/drive.types.ts";
import { offerOf, type ShowOffer } from "./show.client.ts";
import { SPOT_WAIT_MS } from "./spotlight.ts";
import { checked, type DocLike, findRef, isOpen, nameOf, parseRef, refusalFor, roleOf, snapshot } from "./drive.target.ts";

// T-838: runs one drive op in this tab and keeps its undo stack (docs/plans/manager-drives-dashboard-t838.md, Ops and Undo).
// Everything that touches the page or the browser comes in through DriveDeps, so tests run it on fake elements.

export interface DriveDeps {
  doc: DocLike;
  /** Current hash address, with its leading "#". */
  hash(): string;
  navigate(hash: string): void;
  back(): void;
  scrollY(): number;
  scrollTo(y: number): void;
  viewportH(): number;
  pageH(): number;
  /** Moves the manager cursor to `el` and rings it. */
  point(el: HTMLElement): Promise<void>;
  /** Escape to the page, which closes an open menu (undo of `open` on a menu). */
  escape(): void;
  /** The owner's "Manager can drive this dashboard" choice. */
  prefOn(): boolean;
  /** The existing Show me offer, used for go and point while driving is off. */
  offer(o: ShowOffer): void;
  /** Lets the page render after a change. */
  settle(): Promise<void>;
  sleep(ms: number): Promise<void>;
}

export type Driver = { run(args: DriveArgs, by?: string): Promise<DriveResult>; cancel(): void; undoDepth(): number };

const WAIT_STEP_MS = 100;
/** Share of the viewport one scroll up or down moves. */
const SCROLL_PAGE = 0.8;
const ON = new Set([true, "true", "on"]);
const OFF = new Set([false, "false", "off"]);

class Stop extends Error {
  constructor(readonly error: DriveError, detail: string) { super(detail); }
}

const routeOf = (hash: string): string => hash.replace(/^#/, "").split("?")[0] || "/";

export function createDriver(d: DriveDeps): Driver {
  const stack: { label: string; undo: () => void }[] = [];
  let busy = false;
  let cancelled = false;

  const push = (label: string, undo: () => void) => {
    stack.push({ label, undo });
    if (stack.length > DRIVE_UNDO_DEPTH) stack.shift();
  };
  const check = () => { if (cancelled) throw new Stop("refused", "cancelled: the owner pressed Esc"); };

  /** The element for `ref`, waiting up to SPOT_WAIT_MS for it to render. */
  async function target(ref: string | undefined): Promise<HTMLElement> {
    if (!ref) throw new Stop("bad-args", "target is required");
    for (let waited = 0; ; waited += WAIT_STEP_MS) {
      check();
      const el = findRef(ref, d.doc);
      if (el) return el;
      if (waited >= SPOT_WAIT_MS) throw new Stop("not-found", `no ${ref} on ${routeOf(d.hash())}`);
      await d.sleep(WAIT_STEP_MS);
    }
  }

  /** Selects a tab; undo selects the tab that was selected before (a sibling in the same tablist). */
  function selectTab(el: HTMLElement, label: string): boolean {
    if (el.getAttribute("aria-selected") === "true") return false;
    const siblings = Array.from(el.parentElement?.children ?? []) as HTMLElement[];
    const prev = siblings.find((s) => s !== el && s.getAttribute("role") === "tab" && s.getAttribute("aria-selected") === "true");
    el.click();
    if (prev) push(label, () => prev.click());
    return Boolean(prev);
  }

  async function open(el: HTMLElement, label: string): Promise<boolean> {
    const role = roleOf(el);
    if (role === "tab") return selectTab(el, label);
    if (role !== "fold" && role !== "menu") throw new Stop("unsupported", `${nameOf(el, d.doc) || "it"} does not open`);
    if (isOpen(el)) return false;
    el.click();
    push(label, role === "menu" ? d.escape : () => { if (isOpen(el)) el.click(); });
    return true;
  }

  function set(el: HTMLElement, value: DriveArgs["value"], label: string): boolean {
    if (value === undefined) throw new Stop("bad-args", "value is required");
    if (el.tagName === "SELECT") {
      const sel = el as HTMLSelectElement;
      const opt = Array.from(sel.options ?? []).find((o) => o.value === String(value) || nameOf(o) === String(value));
      if (!opt) throw new Stop("not-found", `no option ${String(value)}`);
      const prev = sel.value;
      if (prev === opt.value) return false;
      setSelect(sel, opt.value);
      push(label, () => setSelect(sel, prev));
      return true;
    }
    if (roleOf(el) !== "switch") throw new Stop("unsupported", "set works on a checkbox, switch, radio or select only");
    const want = ON.has(value) ? true : OFF.has(value) ? false : null;
    if (want === null) throw new Stop("bad-args", "value must be on or off");
    if (checked(el) === want) return false;
    const radio = el.tagName === "INPUT" && el.getAttribute("type") === "radio";
    if (radio) {
      if (!want) throw new Stop("unsupported", "a radio is turned off by choosing another one");
      const name = el.getAttribute("name");
      const group = name ? Array.from(d.doc.querySelectorAll<HTMLInputElement>(`input[type=radio][name="${name.replace(/["\\]/g, "\\$&")}"]`)) : [];
      const prev = group.find((r) => r !== el && r.checked);
      el.click();
      if (prev) push(label, () => prev.click());
      return Boolean(prev);
    }
    el.click();
    push(label, () => el.click());
    return true;
  }

  /** Runs the op; returns what was done and whether it went on the undo stack. */
  async function exec(a: DriveArgs, label: string): Promise<{ done: string; undoable: boolean; error?: DriveError; detail?: string }> {
    const route = routeOf(d.hash());
    // The manager's label is the whole phrase ("opened Settings > Voice"); without one, the verb and what was touched.
    const say = (fallback: string) => a.label || fallback;
    switch (a.op) {
      case "look": return { done: "looked", undoable: false };
      case "go": {
        // The path is checked like a Show me offer's; go's focus travels in `target` (DriveArgs has no focus field) and is pointed at.
        const o = offerOf({ type: "show", id: "drive", path: a.path, label, by: "", at: 0 });
        if (!o) throw new Stop("bad-args", "path must be a dashboard route like /settings/voice");
        const prev = d.hash();
        d.navigate(`#${o.path}`);
        const done = say(`opened ${label}`);
        push(done, () => d.navigate(prev));
        await d.settle();
        if (a.target) await d.point(await target(a.target));
        return { done, undoable: true };
      }
      case "point": {
        await d.point(await target(a.target));
        return { done: say(`pointed at ${label}`), undoable: false };
      }
      case "scroll": {
        if (!a.dir || !DRIVE_SCROLL.includes(a.dir)) throw new Stop("bad-args", `dir must be ${DRIVE_SCROLL.join(", ")}`);
        const y = d.scrollY();
        const step = d.viewportH() * SCROLL_PAGE;
        d.scrollTo({ up: Math.max(0, y - step), down: y + step, top: 0, bottom: d.pageH() }[a.dir]);
        const done = say(`scrolled ${a.dir}`);
        push(done, () => d.scrollTo(y));
        return { done, undoable: true };
      }
      case "open": {
        const el = await target(a.target);
        await d.point(el);
        const done = say(`opened ${label}`);
        return { done, undoable: await open(el, done) };
      }
      case "click":
      case "set": {
        const el = await target(a.target);
        const why = refusalFor(el, route, d.doc);
        await d.point(el);
        if (why) return { done: "", undoable: false, error: "refused", detail: `needs the owner's click: ${why}` };
        check();
        const done = say(`${a.op === "set" ? "set" : "clicked"} ${label}`);
        if (a.op === "set") return { done, undoable: set(el, a.value, done) };
        const role = roleOf(el);
        if (role === "tab") return { done, undoable: selectTab(el, done) };
        el.click();
        if (role === "switch" && el.getAttribute("type") !== "radio") { push(done, () => el.click()); return { done, undoable: true }; }
        return { done, undoable: false };
      }
      case "back": {
        const prev = d.hash();
        d.back();
        const done = say("went back");
        push(done, () => d.navigate(prev));
        return { done, undoable: true };
      }
      case "undo": {
        const last = stack.pop();
        if (!last) throw new Stop("not-found", "nothing to undo");
        last.undo();
        return { done: `undid: ${last.label}`, undoable: false };
      }
    }
  }

  /** Show me instead of driving: only for go and point, and only to a spot the offer can name. */
  function offerInstead(a: DriveArgs, label: string, by: string): DriveResult {
    const path = a.op === "go" ? a.path : routeOf(d.hash());
    const focus = a.target && !parseRef(a.target) ? a.target : undefined;
    const o = offerOf({ type: "show", id: `drive-${Date.now()}`, path, focus, label, by, at: Date.now() });
    if (!o) return { ok: false, error: "off", detail: "the owner turned driving off in this browser" };
    d.offer(o);
    return { ok: false, error: "off", detail: "the owner turned driving off in this browser; offered Show me instead" };
  }

  async function run(a: DriveArgs, by = "Manager"): Promise<DriveResult> {
    if (!a || !DRIVE_OPS.includes(a.op)) return { ok: false, error: "bad-args", detail: `op must be one of ${DRIVE_OPS.join(", ")}` };
    const label = a.label || a.target || a.path || a.op;
    if (!d.prefOn()) return a.op === "go" || a.op === "point" ? offerInstead(a, label, by) : { ok: false, error: "off", detail: "the owner turned driving off in this browser" };
    if (busy) return { ok: false, error: "busy", detail: "another op is running in this tab" };
    busy = true;
    cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<never>((_, reject) => { timer = setTimeout(() => { cancelled = true; reject(new Stop("timeout", `${a.op} took over ${DRIVE_TAB_TIMEOUT_MS} ms`)); }, DRIVE_TAB_TIMEOUT_MS); });
    try {
      const r = await Promise.race([exec(a, label), late]);
      if (r.error !== "refused") await d.settle();
      const snap = snapshot(d.doc, routeOf(d.hash()), d.viewportH());
      return r.error ? { ok: false, error: r.error, detail: r.detail, snapshot: snap } : { ok: true, done: r.done, undoable: r.undoable, snapshot: snap };
    } catch (err) {
      const snap = snapshot(d.doc, routeOf(d.hash()), d.viewportH());
      if (err instanceof Stop) return { ok: false, error: err.error, detail: err.message, snapshot: snap };
      return { ok: false, error: "unsupported", detail: `${a.op} ${a.target ?? a.path ?? ""} failed: ${(err as Error).message}`.slice(0, 200), snapshot: snap };
    } finally {
      clearTimeout(timer);
      busy = false;
    }
  }

  return { run, cancel: () => { if (busy) cancelled = true; }, undoDepth: () => stack.length };
}

/** Sets a select's value so React sees it: the prototype's setter skips React's value tracker, then a bubbling change event. */
function setSelect(el: HTMLSelectElement, value: string): void {
  const setter = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), "value")?.set;
  if (setter) setter.call(el, value);
  else el.value = value;
  el.dispatchEvent(new Event("change", { bubbles: true }));
}
