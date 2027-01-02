import type { DesktopAudit } from "../src/desktop/desktop.audit.ts";
import { type Helper, HelperError, type HelperEvent, type HelperMethod } from "../src/desktop/desktop.client.ts";
import type { DisableResult, EnableResult } from "../src/desktop/desktop.install.ts";
import type { WindowId } from "../src/desktop/desktop.windows.ts";
import { type Act, type ActResult, type Agent, type Claim, type Consequence, type DesktopNote, type Grants, type Node, type Probe, type Reason, SPEAKS, type Target } from "../src/desktop/desktop.types.ts";
import type { DecisionInput } from "../src/policy/decisions.log.ts";
import type { FoundApp } from "../src/server/desktop.apps.ts";
import type { PastStep } from "../src/host/owner.steps.ts";
import type { OrderQuestion, OrderWord } from "../src/server/desktop.asked.ts";
import { createDesktopBroker } from "../src/server/desktop.broker.ts";
import type { BrokerDeps } from "../src/server/desktop.deps.ts";
import type { PressQuestion } from "../src/server/desktop.second.ts";
import type { Front } from "../src/server/desktop.step.ts";

// The broker with a fake helper, clock and Mac, for the tests of desktop.broker.ts and desktop.runs.ts.

export const A: Agent = { id: "agent-a", name: "Alpha" };
export const B: Agent = { id: "agent-b", name: "Beta" };
export const C: Agent = { id: "agent-c", name: "Gamma" };
export const NEVER = new Promise<never>(() => {});
export const MIN = 60_000;
/** The pictures of a probe with `view: true`. */
export const VIEW: NonNullable<Probe["view"]> = { image: "d2luZG93", size: [800, 600], px: [412, 96], crop: "YnV0dG9u" };
/** The agent's word that nothing comes of it. */
export const NONE: Claim = { leads: "none", what: "opens the panel" };

export const target = (name: string, over: Partial<Target> = {}): Target => ({ role: "AXButton", subrole: "", name, help: "", row: [], context: [], secure: false, trash: false, ...over });
export const probeOf = (name: string, over: Partial<Probe> = {}): Probe => ({ hash: `h-${name}`, around: `a-${name}`, spot: `s-${name}`, pid: 1, app: "Mail", bundleId: "com.apple.mail", title: "Inbox", target: target(name), crop: "Y3JvcA==", ...over });

/** The two hashes as the real helper makes them: the target itself, and the title and texts around it. */
const sealed = (p: Probe): Probe => {
  const { title, target, to, crop: _crop, hash: _hash, around: _around, ...own } = p;
  const bare = (t?: Target) => t && { ...t, context: [] };
  return { ...p, hash: JSON.stringify([own, bare(target), bare(to)]), around: JSON.stringify([title, target.context, to?.context]) };
};
/** A helper that compares as the real one does. The screen turns into the next of `turns` just before each press; what was pressed comes back. */
export function moving(r: Rig, first: Probe, turns: (Probe | HelperError)[] = []): Probe[] {
  const pressed: Probe[] = [];
  let screen = sealed(first);
  r.rig.on.probe = () => ({ probe: screen });
  r.rig.on.act = ({ expect, around }) => {
    const next = turns.shift();
    if (next instanceof HelperError) return Promise.reject(next);
    if (next) screen = sealed(next);
    if (screen.hash !== expect || (around !== undefined && screen.around !== around)) return Promise.reject(new HelperError("changed", "The screen changed."));
    pressed.push(screen);
    return {};
  };
  return pressed;
}

export type Reply = Record<string, unknown> | Promise<Record<string, unknown>>;
export const node = (ref: number): Node => ({ ref, role: "AXButton", name: `n${ref}`, frame: { x: 0, y: 0, w: 400, h: 200 }, secure: false });
interface Call { m: HelperMethod; fields: Record<string, unknown>; timeoutMs?: number }

/** Lets every promise that can settle do so; nothing in here waits for a timer. */
export const settle = async () => {
  for (let i = 0; i < 400; i++) await Promise.resolve();
};

export function makeRig(over: Partial<BrokerDeps> = {}) {
  let now = 1_000_000;
  let ticker: (() => void) | null = null;
  let snaps = 0;
  const timers = new Set<{ at: number; fn: () => void }>();
  /** Runs what is due until `to`, each at its own time. */
  const passTo = async (to: number) => {
    for (;;) {
      const next = [...timers].filter((t) => t.at <= to).sort((a, b) => a.at - b.at)[0];
      if (!next) break;
      timers.delete(next);
      now = Math.max(now, next.at);
      next.fn();
      await settle();
    }
    now = to;
  };
  const rig = {
    calls: [] as Call[],
    connects: 0,
    enables: 0,
    disables: 0,
    resets: [] as string[],
    panes: [] as string[],
    audits: [] as DesktopAudit[],
    note: null as DesktopNote | null,
    noteClears: 0,
    /** What the chats of the agents were told. */
    notes: [] as { id: string; text: string }[],
    stoppedFile: false,
    /** Pictures of `desktop see` on the disk. */
    pictures: true,
    /** How often they were deleted. */
    drops: 0,
    grants: { ax: true, screen: true } as Grants,
    helperVersion: "1",
    refuseConnect: false,
    config: { enabled: true, lang: "en" } as ReturnType<BrokerDeps["config"]>,
    /** The second look: its next answer, and what it was asked. `answer` replaces it. */
    second: { word: null as Consequence | null, asked: [] as PressQuestion[], signals: [] as AbortSignal[], warms: 0, rests: 0, answer: null as (() => Promise<Consequence | null>) | null },
    /** The order check, the same way. `said`: his messages by agent id. */
    asked: { word: null as OrderWord | null, said: {} as Record<string, { text: string; at: number }[]>, past: {} as Record<string, PastStep[]>, asked: [] as OrderQuestion[], signals: [] as AbortSignal[], warms: 0, rests: 0, answer: null as (() => Promise<OrderWord | null>) | null },
    configBroken: false,
    probe: probeOf("Reload"),
    disableResult: { ok: true } as DisableResult,
    enableResult: { ok: true } as EnableResult,
    oldRow: false as boolean | null,
    /** Replaces the helper's answer to one method. */
    on: {} as Partial<Record<HelperMethod, (fields: Record<string, unknown>) => Reply>>,
    emit: (_: HelperEvent) => {},
    /** The helper process ends: open calls fail, then the event. */
    die: () => {},
    count: (m: HelperMethod) => rig.calls.filter((c) => c.m === m).length,
    last: (m: HelperMethod) => rig.calls.findLast((c) => c.m === m)?.fields,
    async advance(ms: number, step = 1_000) {
      await settle(); // what was just asked for sets its timers first
      for (let left = ms; left > 0; left -= step) {
        await passTo(now + Math.min(step, left));
        ticker?.();
        await settle();
      }
    },
    /** Time passes and nothing runs, as while the Mac sleeps. */
    skip: (ms: number) => void (now += ms),
    ticking: () => ticker !== null,
    now: () => now,
    timers: () => timers.size,
    /** The program in front. */
    front: { pid: 1, app: "Mail", bundleId: "com.apple.mail", title: "Inbox", windowId: 1 } as Front,
    /** The apps on this Mac, and the paths that were opened. */
    apps: {} as Record<string, FoundApp>,
    opened: [] as string[],
    /** The windows macOS lists, front to back; null: the list cannot be read. */
    windows: [] as WindowId[] | null,
    /** The bundle ids of the running programs. */
    running: [] as string[],
    /** Who may answer for the owner: A and B are manager chats of this host. */
    manager: { allowed: true, policy: true, cwds: { "agent-a": "/work/a", "agent-b": "/work/b" } as Record<string, string>, decisions: [] as DecisionInput[] },
  };
  const defaults: Record<HelperMethod, (fields: Record<string, any>) => Reply> = {
    front: () => ({ front: { ...rig.front } }),
    find: () => ({ snap: { id: `find-${++snaps}`, nodes: [node(7), node(8)] }, bundleId: rig.front.bundleId }),
    place: () => Promise.reject(new HelperError("not-found", "No such place.")),
    screen: () => ({ displays: [], windows: [], leftOut: 0 }),
    settle: () => ({}), cancel: () => ({}),
    read: () => ({ text: "" }),
    release: () => ({}),
    badges: () => ({ apps: [], unread: [] }),
    hello: () => ({ version: rig.helperVersion, grants: { ...rig.grants } }),
    grants: () => ({ ...rig.grants }),
    see: () => ({ snap: { id: `snap-${++snaps}`, app: "Mail", bundleId: "com.apple.mail", windowId: 1, title: "Inbox", display: {}, nodes: [node(1), node(2)], view: { frame: { x: 0, y: 0, w: 1200, h: 800 }, px: [600, 400] }, image: "cGlj" } }),
    probe: ({ view }) => ({ probe: view ? { ...rig.probe, view: VIEW } : rig.probe }),
    act: () => ({}),
    frame: () => ({ data: "ZnJhbWU=", w: 10, h: 5 }),
    "ask-grant": () => ({}), card: () => ({}), "card-close": () => ({}), stop: () => ({}), resume: () => ({}), quit: () => ({}),
  };
  const deps: BrokerDeps = {
    now: () => now,
    every(_ms, fn) {
      ticker = fn;
      return () => (ticker = null);
    },
    after(ms, fn) {
      const timer = { at: now + ms, fn };
      timers.add(timer);
      return () => void timers.delete(timer);
    },
    findApp: async (name) => rig.apps[name] ?? { similar: [] },
    openApp: async (path) => void rig.opened.push(path),
    windows: () => rig.windows && [...rig.windows],
    isRunning: async (bundleId) => rig.running.includes(bundleId),
    supported: () => true,
    supervised: () => true,
    nameOf: (agent) => agent.name,
    config() {
      if (rig.configBroken) throw new Error("config.json: broken");
      return rig.config;
    },
    async connect(onEvent) {
      rig.connects++;
      if (rig.refuseConnect) throw new HelperError("helper", "cannot connect");
      let open = true;
      const pending = new Set<(e: Error) => void>();
      const helper: Helper = {
        call: <T>(m: HelperMethod, fields: Record<string, unknown> = {}, timeoutMs?: number) =>
          new Promise<T>((resolve, reject) => {
            if (!open) return reject(new HelperError("helper", "closed"));
            rig.calls.push({ m, fields, timeoutMs });
            pending.add(reject);
            // As the real client: the reply is dropped once the connection is gone.
            Promise.resolve().then(() => (rig.on[m] ?? defaults[m])(fields)).then((v) => resolve(v as T), reject).finally(() => pending.delete(reject));
          }),
        close() {
          open = false;
          for (const reject of pending) reject(new HelperError("helper", "closed"));
        },
      };
      rig.emit = (e) => open && onEvent(e);
      rig.die = () => {
        if (!open) return;
        helper.close();
        onEvent({ ev: "gone" });
      };
      return helper;
    },
    version: () => "1",
    async enable() {
      rig.enables++;
      if (rig.enableResult.ok) rig.config = { ...rig.config, enabled: true };
      return rig.enableResult;
    },
    async disable() {
      rig.disables++;
      rig.config = { ...rig.config, enabled: false };
      return rig.disableResult;
    },
    async resetGrant(which) {
      rig.resets.push(which);
      return true;
    },
    oldRowOn: () => rig.oldRow,
    async openPane(which) {
      rig.panes.push(which);
    },
    audit: (line) => void rig.audits.push(line),
    second: {
      ask(q, signal) {
        rig.second.asked.push(q);
        if (signal) rig.second.signals.push(signal);
        return rig.second.answer ? rig.second.answer() : Promise.resolve(rig.second.word);
      },
      warm: () => void rig.second.warms++,
      rest: async () => void rig.second.rests++,
    },
    asked: {
      said: (id) => rig.asked.said[id] ?? [],
      past: (id) => rig.asked.past[id] ?? [],
      keep: (id, step) => void (rig.asked.past[id] ??= []).push({ ...step, at: now }),
      ask(q, signal) {
        rig.asked.asked.push(q);
        if (signal) rig.asked.signals.push(signal);
        return rig.asked.answer ? rig.asked.answer() : Promise.resolve(rig.asked.word);
      },
      warm: () => void rig.asked.warms++,
      rest: async () => void rig.asked.rests++,
    },
    note: { write: (n) => void (rig.note = n), clear: () => ((rig.note = null), void rig.noteClears++) },
    stopped: { read: () => rig.stoppedFile, write: () => void (rig.stoppedFile = true), clear: () => void (rig.stoppedFile = false) },
    tell: (id, text) => void rig.notes.push({ id, text }),
    dropPictures: () => ((rig.pictures = false), void rig.drops++),
    resetLeft: () => false,
    manager: { allowed: () => rig.manager.allowed, cwdOf: (id) => rig.manager.cwds[id], hasPolicy: () => rig.manager.policy, record: (d) => void rig.manager.decisions.push(d) },
    ...over,
  };
  return { ...rig, rig, deps, broker: createDesktopBroker(deps) };
}

export type Rig = ReturnType<typeof makeRig>;

/** A window of the fake Mac below. `tabs`: a browser's, by title. `text`: what was typed and not saved. */
export interface Win { id: number; pid: number; title: string; tabs?: string[]; on?: number; text?: string }
const PROGRAMS: Record<number, { app: string; bundleId: string }> = {
  1: { app: "Mail", bundleId: "com.apple.mail" }, 10: { app: "TextEdit", bundleId: "com.apple.TextEdit" },
  20: { app: "Safari", bundleId: "com.apple.Safari" }, 30: { app: "Finder", bundleId: "com.apple.finder" },
};
/** The numbers of its windows that are no document: the question of a window, and those a program never shows. */
const SHEETS = 5_000, HELPERS = 9_000;
/**
 * Makes the rig a small Mac whose windows, front to back in `wins`, do what is sent to them. As on a real one, cmd+w and typing reach the
 * program's own main window: the frontmost of that program, whichever window was meant.
 */
export function desk(r: Rig, wins: Win[]) {
  const mac = {
    wins,
    /** What was sent, with the window it reached: "cmd+n 5". */
    sent: [] as string[],
    /** The window list cannot be read. */
    blind: false,
    /** Every window asks before it closes, typed in or not. */
    asks: false,
    /** The buttons of its question, the one that drops the text first, and those of the page or document below it. */
    buttons: ["Delete", "Cancel", "Save"],
    page: [] as string[],
    /** The windows a program makes when it starts. */
    starts: [] as Omit<Win, "id" | "pid">[],
    ids: () => mac.wins.map((w) => w.id),
    tabs: (id: number) => mac.wins.find((w) => w.id === id)?.tabs,
    raise: (id: number) => void (mac.wins = [...mac.wins.filter((w) => w.id === id), ...mac.wins.filter((w) => w.id !== id)]),
    open: (w: Omit<Win, "id">) => void mac.wins.unshift({ ...w, id: next++ }),
    /** The owner clicks this window. */
    ownerClicks(id: number) {
      mac.raise(id);
      r.rig.emit({ ev: "owner" });
    },
  };
  let next = 100, sheet: number | null = null, typed = "";
  const names: string[] = [];
  const drop = (id: number) => void (mac.wins = mac.wins.filter((w) => w.id !== id));
  const title = (w: Win) => (w.tabs ? w.tabs[w.on ?? 0]! : w.text ? `${w.title} — Edited` : w.title);
  const front = (w: Win): Front => ({ pid: w.pid, windowId: w.id, title: title(w), ...PROGRAMS[w.pid]! });
  const main = (pid: number) => mac.wins.find((w) => w.pid === pid)!;
  function pick({ behind }: Record<string, unknown>): Win {
    const { windowId } = (typeof behind === "object" ? behind : {}) as { windowId?: number };
    const w = behind === undefined ? mac.wins[0] : mac.wins.find((x) => (windowId === undefined ? PROGRAMS[x.pid]!.app === behind : x.id === windowId));
    if (w) return w;
    throw windowId === undefined ? new HelperError("bad-input", `"${behind}" has no window on the screen.`) : new HelperError("changed", "The window is gone.");
  }
  const shown = (w: Win, all: string[]) => ({ snap: { id: `look-${r.rig.calls.length}`, ...front(w), display: {}, nodes: all.map((name) => ({ ...node(names.push(name) - 1), name })) } });
  const buttonsOf = (w: Win) => [...(sheet === w.id ? mac.buttons : []), ...mac.page];
  function close(w: Win): Reply {
    if (!w.text && !mac.asks) return drop(w.id), {};
    sheet = w.id;
    return { asks: { text: "Do you want to keep this document?", buttons: mac.buttons } };
  }
  function press(keys: string, w: Win): Reply {
    if (keys === "cmd+n") mac.open({ pid: w.pid, title: w.pid === 30 ? "Recents" : w.tabs ? "" : "Untitled", ...(w.tabs ? { tabs: ["Start Page"] } : {}) });
    else if (keys === "cmd+t") w.on = w.tabs!.push("Start Page") - 1;
    else if (keys === "cmd+s") Object.assign(w, { title: "Report.txt", text: undefined });
    else if (keys === "esc") sheet = null;
    else if (keys === "enter" && w.tabs) w.tabs[w.on ?? 0] = typed === "youtube.com" ? "YouTube" : typed;
    else if (keys === "cmd+w") {
      if (!w.tabs) return close(w);
      w.tabs.splice(w.on ?? 0, 1);
      w.on = 0;
      if (!w.tabs.length) drop(w.id);
    }
    return {};
  }
  Object.assign(r.rig.on, {
    hello: () => ({ version: r.rig.helperVersion, grants: { ...r.rig.grants }, speaks: SPEAKS }),
    front: (f) => ({ front: front(pick(f)) }),
    see(f) {
      const w = pick(f);
      return shown(w, buttonsOf(w));
    },
    place({ place }) {
      const fits = mac.wins.filter((w) => title(w) === (place as { title: string }).title);
      if (fits.length !== 1) throw new HelperError(fits.length ? "ambiguous" : "not-found", "Not one window.");
      mac.raise(fits[0]!.id);
      return { on: { at: "window", pid: fits[0]!.pid, windowId: fits[0]!.id }, front: front(fits[0]!) };
    },
    find(f) {
      const w = pick(f), { name, kind } = f.named as { name: string; kind?: string };
      const fits = (kind === "tab" ? (w.tabs ?? []) : buttonsOf(w)).filter((n) => n.toLowerCase() === name.toLowerCase());
      if (fits.length !== 1) throw new HelperError(fits.length ? "ambiguous" : "not-found", "Not one of that name.");
      return shown(w, fits);
    },
    probe(f) {
      const w = pick(f), a = f.act as Act;
      const ref = "at" in a && a.at && "ref" in a.at ? names[a.at.ref]! : null;
      const field = w.tabs ? target("Address and search", { role: "AXTextField" }) : target("", { role: "AXTextArea" });
      const it = ref === null ? field : target(ref);
      const { app, bundleId } = PROGRAMS[w.pid]!;
      const effect = a.verb === "key" && a.keys.startsWith("cmd+") ? "Menu item" : null;
      return { probe: { ...probeOf(it.name), hash: `${w.id} ${it.name} ${title(w)}`, spot: `${w.id} ${it.name}`, pid: w.pid, app, bundleId, title: title(w), target: it, effect, ...(w.tabs ? { enterIn: { web: false, text: typed } } : {}) } };
    },
    act(f) {
      const w = pick(f), a = f.act as Act;
      const to = a.verb === "key" || a.verb === "type" ? main(w.pid) : w;
      mac.sent.push(`${a.verb === "key" ? a.keys : a.verb === "window" ? a.op : a.verb} ${to.id}`);
      if (a.verb === "key") return press(a.keys, to);
      if (a.verb === "window") return close(w);
      if (a.verb === "type") {
        if (to.tabs) typed = a.text;
        else to.text = a.text;
      }
      const name = a.verb === "click" && "ref" in a.at ? names[a.at.ref]! : "";
      if (w.tabs?.includes(name)) w.on = w.tabs.indexOf(name);
      if (name === mac.buttons[0] && sheet === w.id) drop(w.id);
      return {};
    },
  } satisfies Rig["rig"]["on"]);
  // As on a real one: each program holds windows that are never on the screen, also when its others are closed, and a question is a window.
  const helpers = new Map<number, WindowId[]>();
  r.deps.windows = (onScreen) => {
    if (mac.blind) return null;
    const shown = mac.wins.flatMap(({ id, pid }) => [...(sheet === id ? [{ id: SHEETS + id, pid }] : []), { id, pid }]);
    for (const { pid } of shown) if (!helpers.has(pid)) helpers.set(pid, Array.from({ length: 5 }, (_, i) => ({ id: HELPERS + pid * 10 + i, pid })));
    return onScreen ? shown : [...shown, ...[...helpers.values()].flat()];
  };
  r.deps.openApp = async (path) => {
    const pid = Number(Object.keys(PROGRAMS).find((p) => PROGRAMS[+p]!.app === path));
    if (!r.rig.running.includes(PROGRAMS[pid]!.bundleId)) mac.starts.forEach((w) => mac.open({ ...w, pid }));
    const w = main(pid);
    if (w) mac.raise(w.id);
  };
  for (const { app, bundleId } of Object.values(PROGRAMS)) r.rig.apps[app] = { name: app, path: app, bundleId };
  return mac;
}

export const why = (r: ActResult): Reason | "ok" | "held" => (r.ok ? "ok" : "held" in r ? "held" : r.refused);
export const click = (snap: string, ref = 1): Act => ({ verb: "click", snap, at: { ref } });
export const see = async (r: Rig, agent = A) => {
  const got = await r.broker.agent({ agent, do: "see", image: true });
  if (!got.ok || !got.snap) throw new Error(`see was refused: ${JSON.stringify(got)}`);
  return got.snap.id;
};
export const act = (r: Rig, a: Act, agent = A, claim?: Claim) => r.broker.agent({ agent, do: "act", act: a, ...(claim ? { claim } : {}) });
export const wait = (r: Rig, agent = A) => r.broker.agent({ agent, do: "wait" });
/** An open question for "Send". */
export async function ask(r: Rig, agent = A) {
  r.rig.probe = probeOf("Send");
  const got = await act(r, click(await see(r, agent)), agent);
  if (got.ok || !("held" in got)) throw new Error(`not asked: ${JSON.stringify(got)}`);
  return got.held;
}
