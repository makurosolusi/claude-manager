import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { HelperError } from "../src/desktop/desktop.client.ts";
import { OLD_HELPER, withNeeds } from "../src/desktop/desktop.controls.ts";
import { askKey, badSteps, BEHIND_ONLY, detailOf, judge } from "../src/desktop/desktop.gate.ts";
import { parseSteps } from "../src/desktop/desktop.steps.ts";
import type { Act, Front, Middle, Named, On, Place, Probe, RunView, Step, Target } from "../src/desktop/desktop.types.ts";
import { A, makeRig, probeOf, target, why } from "./desktop.rig.ts";
import { useTempHome } from "./test.home.ts";
import { DESKTOP_NAME } from "../src/desktop/desktop.name.ts";

// A drag from one window into another. The numbers are the cases of the brief (task #402).

useTempHome();
const saved = { error: console.error, warn: console.warn };
let logged: string[] = [];
beforeEach(() => {
  logged = [];
  console.error = console.warn = (...a: unknown[]) => void logged.push(a.join(" "));
});
afterEach(() => void Object.assign(console, saved));

const parse = (text: string, behind?: string, snap?: string) => parseSteps(text, { behind, snap, readSvg: () => "" });
function steps(text: string): Step[] {
  const got = parse(text);
  if (!got.ok) throw new Error(`line ${got.line}: ${got.error}`);
  return got.steps;
}
const errorOf = (text: string, behind?: string, snap?: string): string => {
  const got = parse(text, behind, snap);
  if (got.ok) throw new Error(`accepted: ${text}`);
  return got.error;
};

const win = (pid: number, app: string, bundleId: string, title: string, windowId = pid * 10): Front => ({ pid, app, bundleId, title, windowId });
const LETTER = win(3, "TextEdit", "com.apple.TextEdit", "Letter.rtf"), PICTURES = win(53, "Finder", "com.apple.finder", "Pictures", 531), PAPERS = win(53, "Finder", "com.apple.finder", "Papers", 532);
const CHROME = win(7, "Google Chrome", "com.google.Chrome", "Upload"), SAFARI = win(8, "Safari", "com.apple.Safari", "Forum"), TERMINAL = win(9, "Terminal", "com.apple.Terminal", "Shell");
const ZONES: Record<string, Front> = { desktop: win(53, "Finder", "com.apple.finder", "", 0), dock: win(50, "Dock", "com.apple.dock", "", 0) };

/** A Mac whose helper answers a drag with two places as the engine will: the second node and `end` are those of `toOn`. */
function mac(...windows: Front[]) {
  const r = makeRig();
  const m = { r, front: windows[0]!, to: {} as Partial<Target>, over: {} as Partial<Probe>, dropped: [] as string[], missing: false };
  let ends: { on?: On; toOn?: On; from: string; to: string } = { from: "", to: "" };
  const at = (on: On): Front => (on.at === "window" ? windows.find((w) => w.windowId === on.windowId)! : ZONES[on.at]!);
  r.rig.on = {
    hello: () => ({ version: "1", grants: { ax: true, screen: true }, speaks: 2 }),
    front: async () => ({ front: { ...m.front } }),
    see: () => ({ snap: { ...m.front, id: `snap-${r.rig.count("see")}`, display: {}, nodes: [], image: "cGlj" } }),
    place: async ({ place, raise }) => {
      const p = place as Place;
      if (p.at !== "window") return { on: { at: p.at, pid: ZONES[p.at]!.pid, windowId: 0 }, front: m.front };
      const it = windows.find((w) => w.title === p.title);
      if (!it) throw new HelperError("not-found", "none");
      if (raise) m.front = it;
      return { on: { at: "window", pid: it.pid, windowId: it.windowId }, front: it };
    },
    find: async ({ named, to, toOn, on, pid }) => {
      if (m.missing) throw new HelperError("not-found", "No such thing.");
      if (!on && pid !== undefined && pid !== m.front.pid) throw new HelperError("changed", "Another program is in front.");
      ends = { on: on as On, toOn: toOn as On, from: (named as Named).name, to: !to ? "" : "middle" in (to as object) ? "" : (to as Named).name };
      const nodes = [ends.from, ...(to ? [ends.to] : [])].map((name, i) => ({ ref: i + 1, role: "AXImage", name, frame: { x: 0, y: 0, w: 40, h: 20 }, secure: false }));
      return { snap: { id: `find-${r.rig.count("find")}`, nodes }, bundleId: on ? "" : m.front.bundleId };
    },
    probe: async ({ act }) => {
      const start = ends.on ? at(ends.on) : m.front;
      const { pid, app, bundleId, title } = start, drag = (act as Act).verb === "drag";
      const own = { windowId: ends.on ? 0 : m.front.windowId, pid };
      const end = ends.toOn && at(ends.toOn);
      const across = drag && end && (end.pid !== own.pid || end.windowId !== own.windowId);
      return { probe: probeOf(`${ends.from}>${ends.to}`, { pid, app, bundleId, title, target: target(ends.from, { role: "AXImage" }), ...(drag ? { to: target(ends.to, { role: "AXGroup", ...m.to }) } : {}), ...(across ? { end } : {}), ...m.over }) };
    },
    act: async () => {
      m.dropped.push(`${ends.from}>${ends.to}`);
      return {};
    },
  };
  return m;
}
type Mac = ReturnType<typeof mac>;

async function work({ r }: Mac, text: string): Promise<RunView> {
  const list = withNeeds(steps(text));
  expect(list[0]).toMatchObject({ do: "needs", v: 2 });
  expect(badSteps(list)).toBeNull();
  const going = r.broker.agent({ agent: A, do: "run", steps: list });
  await r.rig.advance(12_000);
  const got = await going;
  if (!got.ok || !got.run) throw new Error(`no list: ${JSON.stringify(got)}`);
  return got.run;
}
const reason = (v: RunView) => (v.stop ? why(v.stop.why) : "ok");
const heldIn = (v: RunView) => (v.stop && "held" in v.stop.why ? v.stop.why.held : null);
/** The requests that move or press something, in their order. */
const sent = ({ r }: Mac) => r.rig.calls.filter((c) => ["place", "find", "probe", "act"].includes(c.m)).map((c) => (c.m === "place" ? `place ${(c.fields.place as { title?: string; at: string }).title ?? (c.fields.place as Place).at} ${c.fields.raise}` : c.m));

const drag = { verb: "drag", snap: "s", at: { ref: 1 }, to: { ref: 2 } } as const satisfies Act;
/** What the rules say of `foto.png` dropped there. */
const drop = (end: Front, over: Partial<Probe> = {}): Probe => probeOf("foto.png", { pid: 53, app: "Finder", bundleId: "com.apple.finder", title: "", target: target("foto.png", { role: "AXImage" }), to: target("Notes", { role: "AXTextArea" }), end, ...over });
const verdict = (p: Probe) => judge(drag, p, new Set(), A);

describe("the line", () => {
  test("1: both ends have their place; to window and to desktop drop in the middle", () => {
    expect(steps(`drag "foto.png" in desktop to "Notes" in "Letter.rtf" --hold alt --pause 1s`)).toEqual([expect.objectContaining({
      do: "act", place: { at: "desktop" }, end: { at: "window", title: "Letter.rtf" }, act: { verb: "drag", at: { name: "foto.png" }, to: { name: "Notes" }, pauseMs: 1000, hold: ["alt"] } })]);
    expect(steps(`drag "a" in "X" to window "Bud…" #2`)[0]).toMatchObject({ end: { at: "window", title: "Bud", starts: true, nth: 2 }, act: { to: { middle: true } } });
    expect(steps(`drag "a" in "X" to desktop`)[0]).toMatchObject({ end: { at: "desktop" }, act: { to: { middle: true } } });
  });

  test("2: a drag inside one window reads as before", () => {
    const [one] = steps(`drag "a" to "b" in "X"`);
    expect(one).toEqual({ line: 1, text: `drag "a" to "b" in "X"`, do: "act", act: { verb: "drag", at: { name: "a" }, to: { name: "b" } }, place: { at: "window", title: "X" } });
    // The same place twice is that same drag.
    expect(steps(`drag "a" in "X" to "b" in "X"`)[0]).toEqual({ ...one!, text: `drag "a" in "X" to "b" in "X"` });
    expect(steps(`drag "a" to desktop`)[0]).toMatchObject({ act: { to: { name: "desktop" } } });
  });

  test("3: a place for the start alone is refused with the way to say it", () => {
    expect(errorOf(`drag "a" in "X" to "b"`)).toBe(`Say where the drag ends too: … to "b" in "Letter".`);
  });

  test("names only, front only, and nothing left over", () => {
    expect(errorOf(`drag 3 in "X" to "b" in "Y"`, undefined, "s")).toContain("go by name");
    expect(errorOf(`drag "a" in "X" to 4,5 in "Y"`, undefined, "s")).toContain("go by name");
    expect(errorOf(`drag "a" in "X" to window Letter`)).toContain("title in quotes");
    expect(errorOf(`drag "a" in "X" to window "Y" in "Z"`)).toContain("Too much");
    expect(errorOf(`drag "a" in "X" to "b" in "Y"`, "TextEdit")).toBe(BEHIND_ONLY);
  });

  test("a list made by hand is checked the same", () => {
    const base = { line: 1, text: "", do: "act", place: { at: "desktop" }, end: { at: "window", title: "X" } };
    const act = { verb: "drag", at: { name: "a" }, to: { middle: true } };
    expect(badSteps([{ ...base, act }])).toBeNull();
    for (const bad of [{ ...base, act, place: undefined }, { ...base, act, end: undefined }, { ...base, act, end: { at: "window", title: "" } }, { ...base, act, end: { at: "cellar" } },
      { ...base, act: { ...act, to: { middle: true, name: "b" }, at: { ref: 1 } } }, { ...base, act: { ...act, to: { middle: false } } }, { ...base, act: { verb: "click", at: { name: "a" } } }])
      expect(badSteps([bad], "s")).not.toBeNull();
  });
});

describe("the order and where the list goes on", () => {
  test("1: the end comes first, then the start; the list goes on in the window it ended in", async () => {
    const m = mac(PICTURES, LETTER);
    expect(reason(await work(m, `drag "foto.png" in desktop to "Notes" in "Letter.rtf"\nclick "Bold"`))).toBe("ok");
    expect(sent(m)).toEqual(["place Letter.rtf true", "place desktop false", "find", "probe", "act", "find", "probe", "act"]);
    expect(m.r.rig.calls.find((c) => c.m === "find")!.fields).toMatchObject({ named: { name: "foto.png" }, to: { name: "Notes" }, toOn: { at: "window", pid: 3, windowId: 30 }, on: { at: "desktop" } });
    expect(m.r.rig.last("find")).toMatchObject({ pid: 3 });
    expect(m.r.rig.last("find")).not.toHaveProperty("toOn");
  });

  test("1: from a window, the start lies over the end, which comes to the front for the next step", async () => {
    const m = mac(PICTURES, LETTER);
    m.to = { role: "AXTextArea" };
    expect(reason(await work(m, `drag "foto.png" in "Pictures" to window "Letter.rtf"\nclick "Bold"`))).toBe("ok");
    expect(sent(m)).toEqual(["place Letter.rtf true", "place Pictures true", "find", "probe", "act", "place Letter.rtf true", "find", "probe", "act"]);
    expect(m.r.rig.calls.find((c) => c.m === "find")!.fields.to).toEqual({ middle: true } satisfies Middle);
    expect(m.front).toBe(LETTER);
  });

  test("1: to the desktop the list stays in the window it began in", async () => {
    const m = mac(LETTER, PICTURES);
    m.to = { role: "AXScrollArea" };
    expect(reason(await work(m, `drag "foto.png" in "Pictures" to desktop\nclick "Name"`))).toBe("ok");
    expect(sent(m)).toEqual(["place desktop false", "place Pictures true", "find", "probe", "act", "find", "probe", "act"]);
    expect(m.front).toBe(PICTURES);
  });

  test("an end nobody can name goes back to the agent; with its word the owner is asked, as no picture shows both windows", async () => {
    const m = mac(PICTURES, LETTER), line = `drag "foto.png" in "Pictures" to window "Letter.rtf"`;
    expect(reason(await work(m, line))).toBe("bad-input");
    expect(reason(await work(m, `${line} as "none: puts the picture there"`))).toBe("held");
    expect([m.dropped, m.r.rig.second.asked]).toEqual([[], []]);
  });

  test("2: in one window there is one place and none of the new fields", async () => {
    const m = mac(PICTURES, LETTER);
    expect(reason(await work(m, `drag "a" to "b" in "Letter.rtf"`))).toBe("ok");
    expect(sent(m)).toEqual(["place Letter.rtf true", "find", "probe", "act"]);
    expect(Object.keys(m.r.rig.last("find")!).sort()).toEqual(["named", "pid", "scroll", "to", "wait"]);
  });

  test("an end that is missing is told as that, and nothing is sent", async () => {
    const m = mac(PICTURES, LETTER);
    m.missing = true;
    const got = await work(m, `drag "foto.png" in desktop to "Notes" in "Letter.rtf"`);
    expect(got.stop?.why).toMatchObject({ refused: "not-found", message: expect.stringContaining("One of the two ends") });
    expect(reason(await work(m, `drag "foto.png" in desktop to "Notes" in "Nowhere"`))).toBe("not-found");
    expect(m.dropped).toEqual([]);
  });

  test("a helper that says no end, or another one, gets nothing", async () => {
    const m = mac(PICTURES, LETTER, CHROME);
    m.over = { end: undefined };
    expect(reason(await work(m, `drag "foto.png" in desktop to "Notes" in "Letter.rtf"`))).toBe("helper");
    m.over = { end: CHROME };
    expect(reason(await work(m, `drag "foto.png" in desktop to "Notes" in "Letter.rtf"`))).toBe("changed");
    expect(m.dropped).toEqual([]);
  });
});

describe("what is asked", () => {
  test("4: into Chrome it asks, a yes does it once, and Safari asks anew", async () => {
    const m = mac(PICTURES, CHROME, SAFARI);
    const line = `drag "foto.png" in desktop to "Notes" in "Upload"`;
    const ask = heldIn(await work(m, line))!;
    expect(ask).toMatchObject({ verb: "drag", risk: "send", name: "foto.png", app: "Finder" });
    expect(m.r.broker.view().ask?.detail).toEqual({ kind: "to", text: "Notes · Google Chrome" });
    expect(m.dropped).toEqual([]);
    expect(m.r.broker.answer(ask.id, true)).toBe(true);
    expect(reason(await work(m, line))).toBe("ok");
    expect(m.dropped).toHaveLength(1);
    expect(heldIn(await work(m, line))).not.toBeNull(); // the yes is spent
    const other = mac(PICTURES, CHROME, SAFARI);
    const first = heldIn(await work(other, line))!;
    other.r.broker.answer(first.id, true);
    expect(heldIn(await work(other, `drag "foto.png" in desktop to "Notes" in "Forum"`))).toMatchObject({ risk: "send" });
    expect(other.r.broker.view().ask?.detail?.text).toBe("Notes · Safari");
    expect(other.dropped).toEqual([]);
    expect(JSON.stringify([m.r.rig.audits, m.r.broker.view(), logged])).not.toContain("Upload");
  });

  test("4: a yes covers one program, window and element only, and a drag in one window keeps its key", () => {
    const p = drop(CHROME), key = askKey(A, drag, p);
    for (const other of [drop(SAFARI), drop({ ...CHROME, windowId: 71 }), drop({ ...CHROME, title: "Forum" }), drop(CHROME, { target: target("tax.pdf", { role: "AXImage" }) }),
      drop(CHROME, { to: target("Chat", { role: "AXTextArea" }) }), drop(CHROME, { spot: "elsewhere" }), { ...p, end: undefined }]) {
      expect(askKey(A, drag, other)).not.toBe(key);
      expect(judge(drag, other, new Set([key]), A)).not.toEqual(other.end ? { go: true } : { ask: "send", name: "foto.png" });
    }
    expect(judge(drag, p, new Set([key]), A)).toEqual({ go: true });
  });

  test("5: into TextEdit and between Finder windows it goes; the Trash asks as a delete", async () => {
    const m = mac(PICTURES, PAPERS, LETTER);
    expect(reason(await work(m, `drag "foto.png" in "Pictures" to "Notes" in "Letter.rtf"\ndrag "foto.png" in "Pictures" to "2026" in "Papers"`))).toBe("ok");
    expect(m.dropped).toEqual(["foto.png>Notes", "foto.png>2026"]);
    m.to = { trash: true };
    expect(heldIn(await work(m, `drag "foto.png" in desktop to "Trash" in dock`))).toMatchObject({ risk: "delete", name: "foto.png" });
  });

  test("6: a password field and a program agents never touch are refused at either end", async () => {
    const m = mac(PICTURES, LETTER, win(6, "SecurityAgent", "com.apple.SecurityAgent", "Logins"));
    m.to = { secure: true };
    expect(reason(await work(m, `drag "foto.png" in desktop to "Password" in "Letter.rtf"`))).toBe("secure");
    m.to = {};
    expect(reason(await work(m, `drag "foto.png" in desktop to "Name" in "Logins"`))).toBe("not-found"); // not even that it is there
    expect(m.dropped).toEqual([]);
    expect(verdict(drop(win(6, "SecurityAgent", "com.apple.SecurityAgent", "")))).toEqual({ refuse: "never" });
    expect(verdict(drop(win(7, "Google Chrome", "com.google.Chrome", `${DESKTOP_NAME} (mouse & keyboard) · claude-manager`)))).toEqual({ refuse: "never" });
  });

  test("6: a program where all is asked asks at the end too", () => {
    expect(verdict(drop(TERMINAL))).toEqual({ ask: "protected-app", name: "foto.png" });
  });

  test("7: the category decides for a program nobody knows; without one it asks", () => {
    const some = win(12, "Some", "org.some.app", "Main");
    for (const category of ["public.app-category.social-networking", undefined, ""]) expect(verdict(drop(some, { category }))).toEqual({ ask: "send", name: "foto.png" });
    expect(verdict(drop(some, { category: "public.app-category.productivity" }))).toEqual({ go: true });
    expect(verdict(drop(LETTER))).toEqual({ go: true });
  });

  test("known mail, chat and web programs ask whatever they say they are; so do the Dock and AirDrop", () => {
    const category = "public.app-category.productivity";
    for (const id of ["com.apple.mail", "com.apple.MobileSMS", "com.tinyspeck.slackmacgap", "com.microsoft.Outlook", "com.google.Chrome.app.abc", "com.apple.Safari.WebApp.1"])
      expect(verdict(drop(win(12, "Some", id, ""), { category }))).toEqual({ ask: "send", name: "foto.png" });
    expect(verdict(drop(win(12, "Some", "com.apple.mailbox", "")))).toEqual({ go: true });
    expect(verdict(drop(ZONES.dock!, { to: target("Preview", { role: "AXDockItem" }) }))).toMatchObject({ ask: "send" });
    expect(verdict(drop({ ...PAPERS, title: "AirDrop" }))).toMatchObject({ ask: "send" });
  });

  test("an end the rules cannot read is refused", () => {
    for (const over of [{ end: { ...CHROME, bundleId: 4 } }, { end: null }, { category: 4 }]) expect(verdict(drop(CHROME, over as unknown as Partial<Probe>))).toEqual({ refuse: "helper" });
  });

  test("the question names the program alone when the end has no name or is a window's title", () => {
    for (const to of [target("", { role: "AXGroup" }), target("Upload", { role: "AXWebArea" })]) expect(detailOf(drag, drop(CHROME, { to }))).toEqual({ kind: "to", text: "Google Chrome" });
    expect(detailOf({ ...drag, hold: ["cmd"] }, drop(CHROME))).toEqual({ kind: "to", text: "Notes · Google Chrome · cmd+drag" });
  });
});

test("11: an older helper is told as that, and gets nothing", async () => {
  const m = mac(PICTURES, LETTER);
  m.r.rig.on.hello = () => ({ version: "1", grants: { ax: true, screen: true } });
  const going = m.r.broker.agent({ agent: A, do: "run", steps: withNeeds(steps(`drag "a" in desktop to "b" in "Letter.rtf"`)) });
  await m.r.rig.advance(12_000);
  expect(JSON.stringify(await going)).toContain(OLD_HELPER);
  expect(sent(m)).toEqual([]);
});
