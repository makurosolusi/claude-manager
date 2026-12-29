import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { type DesktopIo, runDesktop } from "../src/commands/desktop.command.ts";
import { HelperError } from "../src/desktop/desktop.client.ts";
import { OLD_DASHBOARD, OLD_HELPER, withNeeds } from "../src/desktop/desktop.controls.ts";
import { askKey, badInput, badSteps, BEHIND_ONLY, detailOf, judge } from "../src/desktop/desktop.gate.ts";
import { parseSteps } from "../src/desktop/desktop.steps.ts";
import type { Act, ActResult, AgentCall, Front, Probe, RunView, Step } from "../src/desktop/desktop.types.ts";
import { A, act, B, makeRig, probeOf, see, target, why } from "./desktop.rig.ts";
import { useTempHome } from "./test.home.ts";

// `file "/path"` in an Open or Save window, and a file dropped on a program's icon. The numbers are the cases of the brief (task #402).

useTempHome();
const saved = { error: console.error, warn: console.warn };
let logged: string[] = [];
beforeEach(() => {
  logged = [];
  console.error = console.warn = (...a: unknown[]) => void logged.push(a.join(" "));
});
afterEach(() => void Object.assign(console, saved));

const parse = (text: string, behind?: string) => parseSteps(text, { behind, readSvg: () => "" });
function steps(text: string): Step[] {
  const got = parse(text);
  if (!got.ok) throw new Error(`line ${got.line}: ${got.error}`);
  return got.steps;
}

type Program = Pick<Front, "pid" | "app" | "bundleId" | "title"> & { category?: string };
const CHROME: Program = { pid: 7, app: "Google Chrome", bundleId: "com.google.Chrome", title: "Upload", category: "public.app-category.productivity" };
const SAFARI: Program = { pid: 8, app: "Safari", bundleId: "com.apple.Safari", title: "Forum" };
const PREVIEW: Program = { pid: 9, app: "Preview", bundleId: "com.apple.Preview", title: "Pictures" };
const OPEN = { kind: "open", button: "Open" } as const, SAVE = { kind: "save", button: "Save" } as const;
const PHOTO = "/tmp/geheim/foto.png", BAD_FILE = 'file takes a whole path, from / or ~/: file "~/Pictures/a.png"';

/** What the helper finds for `file` in the Open or Save window of a program. */
const inPanel = (p: Program, panel: Probe["panel"] | null = OPEN, over: Partial<Probe> = {}): Probe =>
  probeOf("panel", { ...p, target: target("", { role: "AXSheet" }), spot: `s-${p.app}`, ...(panel ? { panel } : {}), ...over });

function mac(program: Program, panel: Probe["panel"] | null = OPEN) {
  const r = makeRig();
  const m = { r, program, panel, answer: async (_: Act): Promise<Record<string, unknown>> => ({}) };
  const front = () => ({ pid: m.program.pid, app: m.program.app, bundleId: m.program.bundleId, title: m.program.title, windowId: 1 });
  r.rig.on = {
    hello: () => ({ version: "1", grants: { ax: true, screen: true }, speaks: 2 }),
    front: () => ({ front: front() }),
    find: ({ named }) => ({ snap: { id: `find-${r.rig.count("find")}`, nodes: [{ ref: 1, role: "AXButton", name: (named as { name: string }).name, frame: { x: 0, y: 0, w: 40, h: 20 }, secure: false }] }, bundleId: m.program.bundleId }),
    probe: ({ act }) => ({ probe: (act as Act).verb === "file" ? inPanel(m.program, m.panel) : probeOf("Reload", m.program) }),
    act: ({ act }) => m.answer(act as Act),
  };
  return m;
}
type Mac = ReturnType<typeof mac>;

async function work({ r }: Mac, text: string): Promise<RunView> {
  const going = r.broker.agent({ agent: A, do: "run", steps: withNeeds(steps(text)) });
  await r.rig.advance(12_000);
  const got = await going;
  if (!got.ok || !got.run) throw new Error(`no list: ${JSON.stringify(got)}`);
  return got.run;
}
const reason = (v: RunView) => (v.stop ? why(v.stop.why) : "ok");
const heldIn = (v: RunView) => (v.stop && "held" in v.stop.why ? v.stop.why.held : null);
const files = ({ r }: Mac) => r.rig.calls.filter((c) => c.m === "act").map((c) => c.fields.act as Act).flatMap((a) => (a.verb === "file" ? [a.path] : []));
/** All that is kept or shown besides the question and the agent's own answer. */
const kept = ({ r }: Mac) => JSON.stringify([r.rig.audits, r.broker.view(), r.rig.note, logged]);

const file = (path = PHOTO): Act => ({ verb: "file", snap: "s", path });
const verdict = (p: Probe, path?: string) => judge(file(path), p, new Set(), A);

describe("the line and what goes out", () => {
  test("1: a file for a program that sends nothing goes at once, once, as written", async () => {
    const m = mac(PREVIEW);
    expect(await work(m, `file "${PHOTO}"`)).toMatchObject({ done: [{ line: 1 }], left: [] });
    expect(m.r.rig.calls.filter((c) => c.m === "act").map((c) => c.fields.act)).toEqual([{ verb: "file", snap: expect.any(String), path: PHOTO }]);
    expect(m.r.rig.audits.find((a) => a.verb === "file")).toMatchObject({ app: "Preview" });
    expect(kept(m)).not.toMatch(/foto|geheim/);
    expect(steps(`file "~/a b.png" in "Letter"`)[0]).toMatchObject({ do: "act", act: { verb: "file", path: "~/a b.png" }, place: { at: "window", title: "Letter" } });
  });

  test.each(["foto.png", "/", "~/", "//", "~/ ", "~", "~ana/a.png", "/a\\nb", `/${"a".repeat(1_024)}`])("5: %j is refused before anything is sent, and not quoted", (path) => {
    expect(parse(`file "${path}"`)).toEqual({ ok: false, line: 1, error: BAD_FILE });
  });

  test("5: the server checks the same, and the longest path is taken", async () => {
    for (const path of [undefined, 5, "", "foto.png", "/", "~/", "/a\nb", "/a b", "/a\u0000b", `/${"a".repeat(1_024)}`]) expect([path, badInput({ verb: "file", snap: "s", path })]).toEqual([path, BAD_FILE]);
    for (const path of ["/a", "~/a", "/a/", "/Müller 日本/ä.png", `/${"a".repeat(1_023)}`]) expect([path, badInput({ verb: "file", snap: "s", path })]).toEqual([path, null]);
    expect(parse("file")).toMatchObject({ ok: false, error: `file needs more: file "~/Pictures/a.png"` });
    const two = parse("file /geheim a.png");
    expect(two).toMatchObject({ ok: false, error: expect.stringContaining("file takes one path") });
    expect(JSON.stringify(two)).not.toContain("geheim");
  });

  test("9: it needs the front", () => {
    expect(parse(`file "/a/b"`, "X")).toEqual({ ok: false, line: 1, error: BEHIND_ONLY });
    expect(badSteps(withNeeds(steps(`file "/a/b"`)), undefined, "X")).toMatchObject({ what: BEHIND_ONLY });
  });

  test("10: an older helper or dashboard is told as that, and does nothing", async () => {
    const list = withNeeds(steps(`file "/a/b"`));
    expect(list[0]).toMatchObject({ do: "needs", v: 2 });
    const r = makeRig();
    for (const call of [{ do: "run", steps: list }, { do: "act", act: file() }] as const) expect(await r.broker.agent({ agent: A, ...call })).toMatchObject({ refused: "helper", message: OLD_HELPER });
    expect([r.rig.count("probe"), r.rig.count("act")]).toEqual([0, 0]);
    expect(await cli(["do", `file "/a/b"`], { ok: false, refused: "bad-input", message: "Line 1: Unknown step." })).toMatchObject({ code: 1, err: [OLD_DASHBOARD] });
    expect(await cli(["file", "/a/b", "--snap", "s"], { ok: false, refused: "bad-input", message: "Unknown action: use click, drag or window." })).toMatchObject({ code: 1, err: [OLD_DASHBOARD] });
  });
});

/** The command with a dashboard that answers this. */
async function cli(args: string[], reply: ActResult) {
  const sent: AgentCall[] = [], out: string[] = [], err: string[] = [];
  const io: DesktopIo = {
    api: () => async (_method, _path, body) => (sent.push(body as AgentCall), { status: 200, body: reply }),
    caller: { agent: true, id: "abcdef123456", by: "manager:abcdef123456" }, out: (s) => out.push(s), err: (s) => err.push(s),
    sleep: async () => {}, now: () => 0, stdin: async () => "", readSvg: () => "",
  };
  return { code: await runDesktop(args, io), sent, out, err };
}

test("the single command sends the act and says what the window asks", async () => {
  const got = await cli(["file", PHOTO, "--snap", "s"], { ok: true, asks: 'it asks "Replace it?", with the buttons "Cancel", "Replace"' });
  expect(got.sent).toEqual([{ agent: expect.anything(), do: "act", act: file() }]);
  expect(got.out).toEqual(['Sent; it asks "Replace it?", with the buttons "Cancel", "Replace".']);
  expect((await cli(["file", PHOTO, "--snap", "s"], { ok: true })).out).toEqual(["Done."]);
  await expect(cli(["file", "geheim.png", "--snap", "s"], { ok: true })).rejects.toThrow(BAD_FILE);

  const m = mac(PREVIEW, SAVE);
  m.answer = async () => ({ asks: { text: "Replace it?", buttons: ["Cancel", "Replace"] } });
  expect(await act(m.r, { ...file(), snap: await see(m.r) } as Act)).toMatchObject({ ok: true, asks: 'it asks "Replace it?", with the buttons "Cancel", "Replace"' });
});

describe("what is asked", () => {
  test("2: a file for a browser is asked with its path, and one yes covers only that", async () => {
    const m = mac(CHROME);
    const ask = heldIn(await work(m, `file "${PHOTO}"`))!;
    expect(ask).toMatchObject({ verb: "file", risk: "send", app: "Google Chrome" });
    expect(m.r.broker.view().ask).toMatchObject({ id: ask.id, detail: { kind: "text", text: PHOTO } });
    expect(files(m)).toEqual([]);
    expect(m.r.rig.note).toMatchObject({ verb: "file", app: "Google Chrome" });
    // The page shows the question itself; nothing else holds the path.
    const { ask: _ask, ...page } = m.r.broker.view();
    expect(JSON.stringify([m.r.rig.audits, page, m.r.rig.note, logged])).not.toMatch(/foto|geheim/);
    expect(m.r.broker.answer(ask.id, true)).toBe(true);
    expect(reason(await work(m, `file "${PHOTO}"`))).toBe("ok");
    expect(files(m)).toEqual([PHOTO]);
    expect(reason(await work(m, `file "${PHOTO}"`))).toBe("held"); // the yes is used up

    for (const other of ["path", "program"] as const) {
      const n = mac(CHROME);
      n.r.broker.answer(heldIn(await work(n, `file "${PHOTO}"`))!.id, true);
      if (other === "program") n.program = SAFARI;
      expect([other, reason(await work(n, `file "${other === "path" ? "/tmp/b.png" : PHOTO}"`)), files(n)]).toEqual([other, "held", []]);
    }
  });

  test("2: path, program, window, kind of window and agent are each part of what a yes covers", () => {
    const base = inPanel(CHROME), key = askKey(A, file(), base);
    expect(judge(file(), base, new Set([key]), A)).toEqual({ go: true });
    expect(askKey(A, { ...file(), snap: "later" } as Act, base)).toBe(key);
    const others = [askKey(A, file(`${PHOTO}x`), base), askKey(A, file(), inPanel({ ...CHROME, title: "Other" })), askKey(A, file(), inPanel({ ...CHROME, bundleId: "com.brave.Browser" })),
      askKey(A, file(), inPanel(CHROME, OPEN, { spot: "other" })), askKey(A, file(), inPanel(CHROME, SAVE)), askKey(B, file(), base)];
    expect(new Set([key, ...others]).size).toBe(7);
  });

  test("3: saving goes, whatever the program", async () => {
    const m = mac(CHROME, SAVE);
    expect(reason(await work(m, `file "${PHOTO}"`))).toBe("ok");
    expect(files(m)).toEqual([PHOTO]);
  });

  test("4: a program that does not say what it is asks; one that does goes", () => {
    const unknown = { pid: 4, app: "Foo", bundleId: "org.foo", title: "" };
    expect(verdict(inPanel(unknown))).toEqual({ ask: "send", name: "Foo" });
    expect(verdict(inPanel({ ...unknown, category: "public.app-category.productivity" }))).toEqual({ go: true });
    expect(verdict(inPanel({ ...unknown, category: "public.app-category.social-networking" }))).toEqual({ ask: "send", name: "Foo" });
    // Its panel over a program that sends nothing.
    expect(verdict(inPanel(PREVIEW, OPEN, { owner: { pid: 7, app: CHROME.app, bundleId: CHROME.bundleId } }))).toMatchObject({ ask: "send" });
  });

  test("the program's own rules come first, and no word in the path asks", () => {
    const terminal = { pid: 5, app: "Terminal", bundleId: "com.apple.Terminal", title: "" };
    for (const panel of [OPEN, SAVE]) expect(verdict(inPanel(terminal, panel, { target: target("foto.png") }))).toEqual({ ask: "protected-app", name: "Terminal" });
    expect(verdict(inPanel({ ...terminal, app: "x", bundleId: "com.apple.SecurityAgent" }))).toEqual({ refuse: "never" });
    expect(verdict(inPanel(PREVIEW), "/tmp/delete/send/pay password.txt")).toEqual({ go: true });
    for (const panel of [{ kind: "other", button: "" }, { kind: "open" }, "open", null]) expect([panel, verdict(inPanel(PREVIEW, OPEN, { panel } as never))]).toEqual([panel, { refuse: "helper" }]);
  });

  test("a long path is cut in its middle, so the end of the name stays", () => {
    const long = `/${"ä".repeat(900)}/end.png`;
    const text = detailOf(file(long), inPanel(CHROME))!.text;
    expect(Array.from(text).length).toBe(500);
    expect(text).toMatch(/^\/ä+…ä+\/end\.png$/);
    expect(verdict(inPanel(CHROME), long)).toMatchObject({ ask: "send" });
    expect(detailOf(file(`/${"a".repeat(499)}`), inPanel(CHROME))!.text).toBe(`/${"a".repeat(499)}`);
  });
});

describe("the window that a click opens comes a little later", () => {
  const changed = (began = false) => new HelperError("changed", "The screen changed.", undefined, { answered: true, ...(began ? { began } : {}) });
  /** The window is there so many ms after the click; until then the helper finds none. */
  function late(m: Mac, ms: number) {
    const panel = m.panel, there = m.r.rig.now() + ms;
    m.r.rig.on.probe = ({ act }) => ({ probe: (act as Act).verb === "file" ? inPanel(m.program, m.r.rig.now() >= there ? panel : null) : probeOf("Reload", m.program) });
    return there;
  }
  /** When the file went out. */
  function sentAt(m: Mac) {
    const at: number[] = [], answer = m.answer;
    m.answer = async (a) => (a.verb === "file" && at.push(m.r.rig.now()), answer(a));
    return at;
  }

  test("1.2 s later the step goes on, soon after it stands still", async () => {
    const m = mac(PREVIEW), there = late(m, 1_200), at = sentAt(m);
    expect(await work(m, `click "Reload"\nfile "${PHOTO}"`)).toMatchObject({ done: [{ line: 1 }, { line: 2 }], left: [] });
    expect(files(m)).toEqual([PHOTO]);
    expect(at[0]! - there).toBeGreaterThanOrEqual(100);
    expect(at[0]! - there).toBeLessThanOrEqual(300);
    expect(kept(m)).not.toMatch(/foto|geheim/);
  });

  test("the rules judge the window that came: a browser's asks, a Save window does not", async () => {
    for (const [panel, end] of [[OPEN, "held"], [SAVE, "ok"]] as const) {
      const m = mac(CHROME, panel);
      late(m, 1_200);
      expect(reason(await work(m, `file "${PHOTO}"`))).toBe(end);
      expect(files(m)).toEqual(end === "ok" ? [PHOTO] : []);
    }
  });

  test("without one the answer comes after 3 s, and nothing went out", async () => {
    const m = mac(PREVIEW, null), start = m.r.rig.now();
    let last = 0;
    m.r.rig.on.probe = () => ((last = m.r.rig.now()), { probe: inPanel(PREVIEW, null) });
    expect((await work(m, `file "${PHOTO}"`)).stop!.why).toMatchObject({ refused: "bad-input", message: expect.stringContaining("No Open or Save window is in front.") });
    expect(last - start).toBeGreaterThanOrEqual(3_000);
    expect(last - start).toBeLessThanOrEqual(3_200);
    expect(files(m)).toEqual([]);
  });

  test("one that still moves is waited for", async () => {
    const m = mac(PREVIEW), rests = m.r.rig.now() + 700, at = sentAt(m);
    const seen = new Set<unknown>();
    // The second look at the same picture finds it elsewhere.
    m.r.rig.on.probe = ({ act }) => {
      const { snap } = act as Act;
      if (m.r.rig.now() < rests && seen.has(snap)) return Promise.reject(changed());
      seen.add(snap);
      return { probe: inPanel(PREVIEW) };
    };
    expect(reason(await work(m, `file "${PHOTO}"`))).toBe("ok");
    expect(at).toHaveLength(1);
    expect(at[0]!).toBeGreaterThanOrEqual(rests);
  });

  test("another program that comes in front ends the wait", async () => {
    const m = mac(PREVIEW, null), start = m.r.rig.now();
    let last = 0;
    m.r.rig.on.probe = () => ((last = m.r.rig.now()), { probe: inPanel(CHROME) });
    expect(reason(await work(m, `file "${PHOTO}"`))).toBe("other-app");
    expect([last - start, files(m)]).toEqual([0, []]);
  });

  test("Stop ends the wait", async () => {
    const m = mac(PREVIEW, null);
    const going = m.r.broker.agent({ agent: A, do: "run", steps: withNeeds(steps(`file "${PHOTO}"`)) });
    await m.r.rig.advance(1_000);
    m.panel = OPEN;
    m.r.broker.stop();
    await m.r.rig.advance(5_000);
    expect(await going).toMatchObject({ ok: true, run: { stop: { why: { refused: "stopped" } } } });
    expect(files(m)).toEqual([]);
  });

  test("changed before anything was sent is tried once more, and never after", async () => {
    for (const [began, times, end] of [[false, 2, "ok"], [true, 1, "changed"]] as const) {
      const m = mac(PREVIEW);
      // The window has moved for good, so the picture from before stays wrong.
      let old: unknown;
      m.answer = async (a) => (old ? {} : ((old = a.snap), Promise.reject(changed(began))));
      m.r.rig.on.probe = ({ act }) => ((act as Act).snap === old ? Promise.reject(changed()) : { probe: inPanel(PREVIEW) });
      expect([began, reason(await work(m, `file "${PHOTO}"`)), files(m).length]).toEqual([began, end, times]);
    }
  });
});

describe("what comes back", () => {
  test("6: without such a window nothing is sent", async () => {
    const m = mac(CHROME, null);
    const got = await work(m, `file "${PHOTO}"`);
    expect(got.stop!.why).toMatchObject({ refused: "bad-input", message: expect.stringContaining("No Open or Save window is in front.") });
    expect(files(m)).toEqual([]);
  });

  test("7: what the window asks is the note, and the next step runs", async () => {
    const m = mac(CHROME, SAVE);
    m.answer = async (a) => (a.verb === "file" ? { asks: { text: "“foto.png” already exists. Replace it?", buttons: ["Cancel", "Replace"] } } : {});
    const got = await work(m, `file "${PHOTO}"\nclick "Reload"`);
    expect(got.done).toEqual([expect.objectContaining({ line: 1, note: 'sent; it asks "“foto.png” already exists. Replace it?", with the buttons "Cancel", "Replace"' }), expect.objectContaining({ line: 2 })]);
    expect(kept(m)).not.toMatch(/foto|geheim/);
  });

  test.each(["helper", "bad-input", "not-found"] as const)("8: a text of the helper that holds the path is told to nobody: %s", async (code) => {
    for (const text of [`No file at ${PHOTO}.`, "“FOTO.png” is not there.", "The folder geheim is locked.", "Not in /Users/ana."]) {
      for (const at of ["act", "probe"] as const) {
        logged = [];
        const m = mac(PREVIEW), fails = async () => Promise.reject(new HelperError(code, text, undefined, { answered: true, near: [{ kind: "row", name: "foto.png" }] }));
        if (at === "act") m.answer = fails;
        else m.r.rig.on.probe = fails;
        const got = await work(m, `file "${PHOTO}"`);
        expect(why(got.stop!.why)).toBe(code);
        expect(JSON.stringify(got.stop)).not.toMatch(/foto|geheim|ana/i);
        expect(kept(m)).not.toMatch(/foto|geheim|ana/i);
        if (code === "helper") expect(logged).toEqual([`desktop: ${at}: helper`]);
      }
    }
  });

  test("8: a sentence without the path still reaches the agent", async () => {
    const m = mac(PREVIEW);
    m.answer = async () => Promise.reject(new HelperError("bad-input", "This window takes no file of that kind.", undefined, { answered: true }));
    expect((await work(m, `file "${PHOTO}"`)).stop!.why).toMatchObject({ message: expect.stringContaining("This window takes no file of that kind.") });
  });
});

describe("11: a file dropped on a program's icon", () => {
  const drag = { verb: "drag", snap: "s", at: { ref: 1 }, to: { ref: 2 } } as const satisfies Act;
  const finder = { pid: 53, app: "Finder", bundleId: "com.apple.finder", title: "Applications" };
  const onto = (name: string, opens: Probe["opens"], over: Partial<Probe> = {}) => probeOf("foto.png", { ...finder, target: target("foto.png", { role: "AXImage" }), to: target(name, { role: "AXImage" }), ...(opens ? { opens } : {}), ...over });
  const drop = (p: Probe) => judge(drag, p, new Set(), A);
  const end: Front = { ...finder, windowId: 532 };

  test("the program is judged, inside one window and from another", () => {
    for (const over of [{}, { end }]) {
      expect(drop(onto("Google Chrome", { kind: "program", app: "Google Chrome", bundleId: "com.google.Chrome" }, over))).toEqual({ ask: "send", name: "foto.png" });
      expect(drop(onto("Foo", { kind: "program", app: "Foo", bundleId: "org.foo" }, over))).toMatchObject({ ask: "send" });
      expect(drop(onto("Foo", { kind: "program", app: "Foo" }, over))).toMatchObject({ ask: "send" });
      expect(drop(onto("Terminal", { kind: "program", app: "Terminal", bundleId: "com.apple.Terminal" }, over))).toEqual({ ask: "protected-app", name: "foto.png" });
      expect(drop(onto("x", { kind: "program", app: "x", bundleId: "com.apple.SecurityAgent" }, over))).toEqual({ refuse: "never" });
      expect(drop(onto("Preview", { kind: "program", app: "Preview", bundleId: "com.apple.Preview" }, over))).toEqual({ go: true });
      expect(drop(onto("Papers", { kind: "folder" }, over))).toEqual({ go: true });
      expect(drop(onto("Papers", undefined, over))).toEqual({ go: true });
    }
    expect(detailOf(drag, onto("Google Chrome", { kind: "program", bundleId: "com.google.Chrome" }))).toEqual({ kind: "to", text: "Google Chrome" });
  });

  test("the category of the window it ends in does not speak for the icon", () => {
    expect(drop(onto("Foo", { kind: "program", bundleId: "org.foo" }, { end, category: "public.app-category.productivity" }))).toMatchObject({ ask: "send" });
  });
});
