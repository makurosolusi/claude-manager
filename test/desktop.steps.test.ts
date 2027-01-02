import { describe, expect, test } from "bun:test";
import { HelperError } from "../src/desktop/desktop.client.ts";
import { withNeeds } from "../src/desktop/desktop.controls.ts";
import { CLAIMLESS } from "../src/desktop/desktop.gate.ts";
import { parseSteps } from "../src/desktop/desktop.steps.ts";
import { type Act, type ActResult, CLAIM_MAX, type Node, type Probe, type Step } from "../src/desktop/desktop.types.ts";
import { REFUSAL_TEXT, UNDER_OTHER_TEXT } from "../src/desktop/desktop.words.ts";
import { SCROLLS_ELSEWHERE } from "../src/server/desktop.step.ts";
import { A, makeRig, node, probeOf, type Rig, see, target, VIEW, why } from "./desktop.rig.ts";

const noFile = () => {
  throw new Error("no such file");
};
const parse = (text: string, snap?: string, readSvg: (path: string) => string = noFile) => parseSteps(text, { snap, readSvg });

function steps(text: string, snap?: string, readSvg?: (path: string) => string): Step[] {
  const got = parse(text, snap, readSvg);
  if (!got.ok) throw new Error(`line ${got.line}: ${got.error}`);
  return got.steps;
}
function fault(text: string, snap?: string, readSvg?: (path: string) => string) {
  const got = parse(text, snap, readSvg);
  if (got.ok) throw new Error(`accepted: ${text}`);
  return got;
}
const act = (text: string, snap?: string) => {
  const [step] = steps(text, snap);
  if (step?.do !== "act") throw new Error("not an act");
  return step.act;
};
const at = (text: string, snap?: string) => (act(text, snap) as { at: unknown }).at;

test("a step under another program's window says so and what to do; any other cover keeps the shared words", async () => {
  for (const [helper, told] of [[UNDER_OTHER_TEXT, UNDER_OTHER_TEXT], ["Something else covers it.", REFUSAL_TEXT.covered]] as const) {
    const r = makeRig();
    r.rig.on.find = async () => { throw new HelperError("covered", helper); };
    const going = r.broker.agent({ agent: A, do: "run", steps: steps('click "Memory"') });
    await r.rig.advance(12_000);
    expect(await going).toMatchObject({ run: { stop: { why: { refused: "covered", message: told.replace(/ Run `[^.]*\./, "") } } } });
    // By pixel it is the look at the point that fails.
    const snap = await see(r);
    r.rig.on.probe = async () => { throw new HelperError("covered", helper); };
    expect(await r.broker.agent({ agent: A, do: "act", act: { verb: "click", snap, at: { px: [30, 40] } } })).toMatchObject({ refused: "covered", message: told });
  }
});

test("the helper is told what a step does with what it names; a drag, draw and wait say nothing", async () => {
  const r = makeRig();
  r.rig.on.hello = () => ({ version: "1", grants: { ax: true, screen: true }, speaks: 2 });
  r.rig.on.front = async () => ({ front: { pid: 1, app: "Mail", bundleId: "com.apple.mail", title: "Inbox", windowId: 1 } });
  r.rig.on.find = async () => { throw new HelperError("not-found", "none"); };
  const lines = { 'click "A"': "press", 'right "A"': "press", 'check "A"': "press", 'hover "A"': "press", 'fill "A" "b"': "fill", 'set "A" 7': "set", 'pick "A" "b"': "pick", 'select "A" "b"': "text", 'caret "A" before "b"': "text",
    'drag "A" to "B"': undefined, 'draw "M0 0L9 9" in "A"': undefined, 'scroll "A" 0,30': "scroll", 'scroll "A" to bottom': "scroll", 'wait "A"': undefined };
  for (const [line, use] of Object.entries(lines)) {
    const before = r.rig.calls.length, going = r.broker.agent({ agent: A, do: "run", steps: withNeeds(steps(line)) });
    await r.rig.advance(12_000);
    await going;
    const asked = r.rig.calls.slice(before).filter((c) => c.m === "find").map((c) => c.fields);
    expect([line, asked.length > 0, asked.map((f) => f.for ?? null)]).toEqual([line, true, asked.map(() => use ?? null)]);
    if (!use) for (const fields of asked) expect(fields).not.toHaveProperty("for");
  }
});

/** The numbers are the cases of the brief (task #751): the search brings the look at the step, and nothing waits that need not. */
describe("one message for search and look", () => {
  const AREA = target("", { role: "AXTextArea" }), FIELD = target("", { role: "AXTextField" });
  /** A screen that shows every name. `over`: what is special about one. `speaks` 2 is the helper before this. */
  function rigOf(over: Record<string, Partial<Probe>> = {}, { speaks = 3, focus = AREA } = {}): Rig {
    const r = makeRig(), names: string[] = [];
    r.rig.on.hello = () => ({ version: "1", grants: { ax: true, screen: true }, speaks });
    const look = (name: string) => probeOf(name, over[name]);
    r.rig.on.find = ({ named, to, act }) => {
      const found = [named, to].flatMap((n) => (n ? [(n as { name: string }).name] : []));
      names.splice(0, 2, ...found);
      const probe = { ...look(found[0]!), ...(found[1] ? { to: target(found[1]) } : {}) };
      return { snap: { id: `find-${r.rig.count("find")}`, nodes: found.map((name, i): Node => ({ ...node(i), name })) }, bundleId: probe.bundleId, ...(act && speaks > 2 ? { probe } : {}) };
    };
    r.rig.on.probe = ({ act, view }) => ({ probe: { ...("at" in (act as Act) ? look(names[0]!) : probeOf("", { app: "TextEdit", bundleId: "com.apple.TextEdit", target: focus })), ...(view ? { view: VIEW } : {}) } });
    return r;
  }
  async function go(r: Rig, text: string): Promise<ActResult> {
    const going = r.broker.agent({ agent: A, do: "run", steps: steps(text) });
    await r.rig.advance(20_000);
    return going;
  }
  const end = (got: ActResult) => (got.ok && got.run ? got.run.stop?.why ?? "done" : got);
  const reason = (got: ActResult) => {
    const last = end(got);
    return typeof last === "string" ? last : why(last as ActResult);
  };
  /** The messages of the steps themselves, without the look at the end. */
  const sent = (r: Rig) => r.rig.calls.map((c) => c.m).filter((m) => !["hello", "cancel", "release", "card"].includes(m));
  const acts = (r: Rig) => r.rig.calls.filter((c) => c.m === "act").map((c) => c.fields);

  test("5: two presses are find, act, find, act, and each press stands on the look its own search brought", async () => {
    const r = rigOf();
    expect(reason(await go(r, 'click "7"\nclick "8"'))).toBe("done");
    expect(sent(r).slice(0, 5)).toEqual(["front", "find", "act", "find", "act"]);
    expect(acts(r)).toMatchObject([{ expect: "h-7", act: { at: { ref: 0 }, snap: "find-1" } }, { expect: "h-8", act: { at: { ref: 0 }, snap: "find-2" } }]);
    expect(r.rig.last("find")).toMatchObject({ act: { verb: "click", at: { ref: 0 } }, scroll: true, scrollIn: { windowId: 1, title: "Inbox" } });
    const drag = rigOf();
    expect(reason(await go(drag, 'drag "a" to "b"'))).toBe("done");
    expect(sent(drag).slice(0, 3)).toEqual(["front", "find", "act"]);
    expect(drag.rig.last("find")!.act).toMatchObject({ at: { ref: 0 }, to: { ref: 1 } });
  });

  test("5: an answer without the look, or from an older helper, is looked at as before", async () => {
    const r = rigOf(), find = r.rig.on.find!;
    r.rig.on.find = (f) => ({ ...(find(f) as Record<string, unknown>), probe: undefined });
    expect(reason(await go(r, 'click "7"'))).toBe("done");
    expect(sent(r).slice(0, 4)).toEqual(["front", "find", "probe", "act"]);
    const old = rigOf({}, { speaks: 2 });
    expect(reason(await go(old, 'click "7"'))).toBe("done");
    expect(sent(old).slice(0, 5)).toEqual(["front", "front", "find", "probe", "act"]);
    expect(old.rig.last("find")).not.toHaveProperty("act");
    expect(old.rig.last("find")).not.toHaveProperty("scrollIn");
  });

  test("6: what moves until the wait is over, or changes before the press, is not pressed as it was", async () => {
    const r = rigOf();
    r.rig.on.find = async () => { throw new HelperError("changed", "The screen changed."); };
    expect([reason(await go(r, 'click "7"')), acts(r)]).toEqual(["changed", []]);
    // Another thing lies there when the press is about to go: looked at anew, and never pressed for the one that was meant.
    const other = rigOf();
    other.rig.on.act = async () => { throw new HelperError("changed", "The screen changed."); };
    other.rig.on.probe = () => ({ probe: probeOf("8") });
    expect(reason(await go(other, 'click "7"'))).toBe("changed");
    expect(new Set(acts(other).map((a) => a.expect))).toEqual(new Set(["h-7"]));
  });

  test("7: what the search saw is refused exactly as what a look of its own saw", async () => {
    const cases: [string, string, Partial<Probe>][] = [
      ["secure", 'fill "x" "geheim"', { target: target("x", { role: "AXTextField", subrole: "AXSecureTextField", secure: true }) }],
      ["never", 'click "x"', { app: "SecurityAgent", bundleId: "com.apple.SecurityAgent" }],
      ["other-app", 'click "x"', { pid: 2 }],
    ];
    for (const [refused, line, special] of cases) {
      const now = rigOf({ x: special }), before = rigOf({ x: special }, { speaks: 2 });
      // A program in front is the turn's own once the list names it.
      for (const r of [now, before]) r.rig.apps.Mail = { name: "Mail", path: "/Mail.app", bundleId: "com.apple.mail" };
      const [a, b] = [await go(now, `app "Mail"\n${line}`), await go(before, `app "Mail"\n${line}`)];
      expect([refused, reason(a), acts(now), now.rig.count("probe")]).toEqual([refused, refused, [], 0]);
      expect([refused, end(a), acts(before), before.rig.count("probe")]).toEqual([refused, end(b), [], 1]);
    }
  });

  test("8: the owner's question and the second look are the same, each with a picture taken for it", async () => {
    const unnamed: Partial<Probe> = { target: target("") };
    for (const [name, over, picture] of [["Send", {}, "crop"], ["Board", unnamed, "view"]] as const) {
      const [now, before] = await Promise.all([3, 2].map(async (speaks) => {
        const r = rigOf({ [name]: { ...over, app: "New", bundleId: "com.example.new" } }, { speaks });
        Object.assign(r.rig.front, { app: "New", bundleId: "com.example.new" });
        r.rig.second.word = "send";
        const last = end(await go(r, `click "${name}" as "none: opens it"`)) as unknown as { held: Record<string, unknown> };
        const { id: _id, until: _until, ...held } = last.held;
        return { r, held, pictures: r.rig.calls.filter((c) => c.m === "probe" && (c.fields.crop || c.fields.view)).map((c) => c.fields) };
      }));
      expect(now!.pictures[0]).toMatchObject({ [picture]: true });
      expect([now!.held, now!.pictures, now!.r.rig.second.asked, acts(now!.r)]).toEqual([before!.held, before!.pictures, before!.r.rig.second.asked, []]);
    }
  });

  test("9: writing on waits for nothing; whatever may move the keyboard or the screen is waited for", async () => {
    const waits = async (text: string, focus = AREA) => {
      const r = rigOf({}, { focus });
      r.rig.second.word = "none";
      const got = await go(r, text);
      expect([text, reason(got)]).toEqual([text, "done"]);
      const all = sent(r), last = all.lastIndexOf("act"), before = all.lastIndexOf("act", last - 1);
      return all.slice(before, last).includes("settle");
    };
    const on = ['type "a"\nkey enter', 'key enter\ntype "b"', 'key backspace\ntype "b"', 'key down\ntype "b"', 'key shift+left x3\nkey delete', 'key home\ntype "b"', 'type "a\\nb"\ntype "c"'];
    for (const text of on) expect([text, await waits(text)]).toEqual([text, false]);
    const settled = ['key tab\ntype "b"', 'key esc\ntype "b"', 'key cmd+b as "none: bold"\ntype "b"', 'key ctrl+a as "none: line start"\ntype "b"', 'type "a"\nkey cmd+b as "none: bold"', 'click "x"\ntype "b"', 'type "a"\nwait 100ms\ntype "b"', 'type "a\\tb"\ntype "c"'];
    for (const text of settled) expect([text, await waits(text)]).toEqual([text, true]);
    expect(await waits('type "a"\ntype "b"', FIELD)).toBe(false);
    for (const text of ['type "a"\nkey enter as "none: next line"', 'type "a"\nkey down', 'key enter as "none: next line"\ntype "b"', 'key down\ntype "b"']) expect([text, await waits(text, FIELD)]).toEqual([text, true]);
  });

  test("9: whoever looks after the writing still waits, and a text that nothing confirms is waited for", async () => {
    const r = rigOf();
    await go(r, 'type "a"\nkey enter\ntype "b"');
    expect(sent(r).slice(sent(r).indexOf("act"))).toEqual(["act", "probe", "act", "probe", "act", "settle", "see"]);
    const unsure = rigOf();
    unsure.rig.on.act = () => ({ outcome: "sent" });
    await go(unsure, 'type "a"\ntype "b"');
    expect(sent(unsure).slice(sent(unsure).indexOf("act")).slice(0, 3)).toEqual(["act", "settle", "probe"]);
  });

  test("10: after a look that is newer than the search the next text is based on that look", async () => {
    const r = rigOf();
    r.rig.on.probe = ({ act }) => {
      const { snap } = act as Act;
      if (!snap.startsWith("snap") && !("at" in (act as Act))) throw new HelperError("changed", "The screen changed."); // the helper knows its newest look only
      return { probe: probeOf("", { target: AREA }) };
    };
    await go(r, 'click "x"\ntype "a"'); // `type` names the search, is refused and looks anew
    const looks = r.rig.count("see"), from = r.rig.calls.length;
    expect(looks).toBeGreaterThan(0);
    expect(reason(await go(r, 'type "b"'))).toBe("done");
    expect(r.rig.calls.slice(from).map((c) => c.m).filter((m) => m === "see" || m === "act")).toEqual(["act", "see"]); // only the one at the end
  });

  test("11: a wait ended by the window's title says so; for gone a title counts for nothing", async () => {
    const r = rigOf();
    r.rig.on.find = () => ({ snap: { id: "find-1", nodes: [{ ...node(0), role: "AXWindow", name: "Example Domain" }] }, bundleId: "com.apple.mail" });
    const got = await go(r, 'wait "Example Domain"');
    expect(got.ok && got.run?.done).toEqual([{ line: 1, note: `found in the window's title "Example Domain"` }]);
    r.rig.on.find = () => ({});
    const gone = await go(r, 'wait gone "Example Domain"');
    expect(gone.ok && gone.run?.done).toEqual([{ line: 1 }]);
    expect(r.rig.last("find")).toMatchObject({ gone: true });
    expect(r.rig.last("find")).not.toHaveProperty("any");
  });

  test("12: a Stop, his hand, a lock or another program between search and press: refused as with a look of its own", async () => {
    const ends: [string, (r: Rig) => void][] = [
      ["stopped", (r) => r.rig.emit({ ev: "stop" })], ["paused", (r) => r.rig.emit({ ev: "owner" })], ["locked", (r) => r.rig.emit({ ev: "screen", locked: true })],
    ];
    for (const [refused, happens] of ends) {
      const [now, before] = [rigOf(), rigOf({}, { speaks: 2 })];
      for (const [r, m] of [[now, "find"], [before, "probe"]] as const) {
        const own = r.rig.on[m]!;
        r.rig.on[m] = (f) => (happens(r), own(f));
      }
      const [a, b] = [await go(now, 'click "7"'), await go(before, 'click "7"')];
      expect([refused, end(a), acts(now), acts(before)]).toEqual([refused, end(b), [], []]);
      expect(reason(a)).toBe(refused);
    }
    const r = rigOf();
    r.rig.on.act = async () => { throw new HelperError("other-app", "Another program is in front."); };
    expect(reason(await go(r, 'click "7"'))).toBe("other-app");
  });

  test("a window that was not judged is never scrolled: it is asked for, judged, and searched again", async () => {
    for (const [title, scroll] of [["Inbox 2", true], ["Board", false]] as const) {
      const now = scroll ? { title } : { title, app: "SecurityAgent", bundleId: "com.apple.SecurityAgent" };
      const r = rigOf({ 7: now }), find = r.rig.on.find!;
      r.rig.on.find = (f) => {
        if (!f.scrollIn) return find(f);
        Object.assign(r.rig.front, now);
        throw new HelperError("changed", SCROLLS_ELSEWHERE);
      };
      const got = await go(r, 'click "7"');
      expect([title, reason(got), acts(r).length, sent(r).slice(0, 4)]).toEqual([title, scroll ? "done" : "never", scroll ? 1 : 0, ["front", "find", "front", "find"]]);
      expect(r.rig.calls.filter((c) => c.m === "find").slice(1).map((c) => [c.fields.scroll, "scrollIn" in c.fields])).toEqual([[scroll, false]]);
    }
  });
});

describe("parseSteps", () => {
  test("the example of the plan", () => {
    const got = steps(`app "Safari"\nfill "Nama depan" "Rina"\nclick "Besar"\ncheck "Tampilkan gambar"\nclick button "Hitung hasil"\nwait "Selesai"\n`);
    expect(got.map((s) => [s.line, s.do])).toEqual([[1, "app"], [2, "act"], [3, "act"], [4, "act"], [5, "act"], [6, "wait"]]);
    expect(got[1]).toMatchObject({ text: `fill "Nama depan" "Rina"`, act: { verb: "fill", at: { name: "Nama depan" }, text: "Rina" } });
    expect(got[3]).toMatchObject({ set: true, act: { verb: "click", button: "left", count: 1 } });
    expect(got[4]).toMatchObject({ act: { at: { name: "Hitung hasil", kind: "button" } } });
    expect(got[5]).toMatchObject({ for: { name: "Selesai" }, gone: false, ms: 10_000 });
  });

  test("names, nth and kind", () => {
    expect(at("click Besar")).toEqual({ name: "Besar" });
    expect(at(`click "Besar" #2`)).toEqual({ name: "Besar", nth: 2 });
    expect(at(`click button "Hitung hasil"`)).toEqual({ name: "Hitung hasil", kind: "button" });
    expect(fault(`click "Besar" #0`).error).toBe("#n counts from 1.");
    expect(fault(`click ""`).error).toBe("The name is empty.");
  });

  test("a kind word alone is not a name", () => {
    expect(fault("click menu").error).toBe(`Name what to press after "menu"; to use the word itself as a name, put it in quotes.`);
    expect(fault("click button menu").error).toStartWith(`Name what to press after "button"`);
    expect(at(`click "menu"`)).toEqual({ name: "menu" });
  });

  test("numbers and pixels", () => {
    expect(fault("click 7").error).toBe(`7 is an element number and needs --snap <id>. For something named 7 write "7".`);
    expect(fault("click 30,40").error).toContain("is a pixel and needs --snap");
    expect(at(`click "7"`)).toEqual({ name: "7" });
    expect(at("click 7", "s1")).toEqual({ ref: 7 });
    expect(at("click 30,40", "s1")).toEqual({ px: [30, 40] });
    expect(fault("click button 7", "s1").error).toContain("does not go with 7");
    expect(fault("click 7 #2", "s1").error).toContain("does not go with 7");
    expect(fault(`click ${"9".repeat(400)}`, "s1").error).toContain("too large");
  });

  test("two numbers that are no pixel", () => {
    for (const line of ["click 1.5,2", "click -3,40"]) expect(fault(line, "s1").error).toBe("A pixel is two whole numbers from 0, such as 300,200.");
    expect(at(`click "1.5,2"`)).toEqual({ name: "1.5,2" });
  });

  test("a beginning of a name", () => {
    expect(at(`click "Save As…"`)).toEqual({ name: "Save As", starts: true });
    expect(at(`click "Save As..."`)).toEqual({ name: "Save As", starts: true });
    expect(at(`click "..."`)).toEqual({ name: "..." });
  });

  test("texts of fill", () => {
    expect(act(String.raw`fill "Nama" "a \"b\"\nc"`)).toMatchObject({ text: 'a "b"\nc' });
    expect(act(String.raw`fill "Nama" "x\\y\tz\q"`)).toMatchObject({ text: "x\\y\tz\\q" });
    expect(act(`fill "Nama" ""`)).toMatchObject({ text: "" });
    expect(act(`fill Na"ma x" 'y z'`)).toMatchObject({ at: { name: "Nama x" }, text: "y z" });
    expect(fault(`fill "Nama"`).error).toBe(`fill needs more: fill "Name" "text"`);
    expect(fault(`type ""`).error).toContain("type needs more");
  });

  test("clicks and hold", () => {
    expect(act(`click "A" --hold shift+cmd`)).toMatchObject({ hold: ["shift", "cmd"] });
    expect(act(`double "A"`)).toMatchObject({ button: "left", count: 2 });
    expect(act(`right "A"`)).toMatchObject({ button: "right" });
    expect(steps(`uncheck "A"`)[0]).toMatchObject({ set: false });
    expect(fault(`right "A" --hold shift`).error).toBe("--hold works on click, double, triple, drag and scroll only.");
    expect(fault(`click "A" --hold shift+shift`).error).toContain("each once");
    expect(act(`click "A" --hold ctrl`)).toMatchObject({ button: "left", hold: ["ctrl"] });
    expect(fault(`click "A" --hold`).error).toContain("needs a value");
  });

  test("drag, scroll, hover and key", () => {
    expect(act(`drag "A" to "B" --hold alt`)).toMatchObject({ at: { name: "A" }, to: { name: "B" }, hold: ["alt"] });
    expect(act("drag 3 to 40,50", "s1")).toMatchObject({ at: { ref: 3 }, to: { px: [40, 50] } });
    for (const line of [`drag "A" to 40,50`, `drag 3 to "B"`])
      expect(fault(line, "s1").error).toBe("drag needs both targets by name, or both as number or pixel.");
    for (const line of [`drag "A" "B"`, `drag "A" to`, "drag"])
      expect(fault(line).error).toBe(`drag needs two targets: drag "Item" to "Folder"`);
    expect(act(`scroll "L" 0,-300`)).toMatchObject({ dx: 0, dy: -300 });
    expect(fault(`scroll "L" down`).error).toContain("scroll needs more");
    expect(act(`hover "A"`)).toMatchObject({ verb: "hover" });
    expect(act("key cmd+s")).toEqual({ verb: "key", keys: "cmd+s" });
  });

  test("clicks as a hand does them", () => {
    expect(act(`triple "Text" --hold shift`)).toEqual({ verb: "click", at: { name: "Text" }, button: "left", count: 3, hold: ["shift"] });
    expect(act(`middle "Link"`)).toEqual({ verb: "click", at: { name: "Link" }, button: "middle", count: 1 });
    expect(act(`click "Mic" --for 2s`)).toEqual({ verb: "click", at: { name: "Mic" }, button: "left", count: 1, ms: 2000 });
    expect(act(`drag "a" to "b" --pause 1s`)).toEqual({ verb: "drag", at: { name: "a" }, to: { name: "b" }, pauseMs: 1000 });
    expect(fault(`click "Mic" --for 20s`).error).toBe(`"20s" is not a time above 0 and at most 10s, such as 500ms or 2s.`);
    expect(fault(`click "Mic" --for 50ms`).error).toBe("A button or key is held 100 ms to 10 s.");
    expect(fault(`drag "a" to "b" --pause 6s`).error).toContain("at most 5s");
    expect(fault(`click "a" --pause 1s`).error).toBe("--pause works on drag only.");
    expect(fault(`double "a" --for 1s`).error).toContain("--for works on wait");
    expect(fault(`check "a" --for 1s`).error).toContain("--for works on wait");
    expect(fault(`middle "a" --hold cmd`).error).toContain("--hold works on");
    for (const line of [`triple "Text" --hold ctrl`, `double "A" --hold ctrl`, `drag "a" to "b" --hold ctrl`, `click "A" --hold ctrl --for 1s`])
      expect(fault(line).error).toBe("ctrl goes with a plain click or a scroll only: it is a right click.");
  });

  test("a key several times or held", () => {
    expect(act("key right x5")).toEqual({ verb: "key", keys: "right", times: 5 });
    expect(act("key x")).toEqual({ verb: "key", keys: "x" });
    expect(act("key x x2")).toEqual({ verb: "key", keys: "x", times: 2 });
    expect(act("key space --for 2s")).toEqual({ verb: "key", keys: "space", ms: 2000 });
    for (const times of ["x1", "x0", "x51", `x${"9".repeat(400)}`]) expect(fault(`key right ${times}`).error).toBe("A key is pressed 2 to 50 times, such as key right x5.");
    expect(fault("key right x5 --for 2s").error).toBe("Give a key either x5 or --for, not both.");
    expect(fault(`key right "x5"`).error).toContain("Too much on this line");
  });

  test("scroll by, to an edge and to a name", () => {
    expect(act(`scroll "Map" 0,300 --hold cmd`)).toEqual({ verb: "scroll", at: { name: "Map" }, dx: 0, dy: 300, hold: ["cmd"] });
    expect(act(`scroll "Map" 0,300 --hold ctrl`)).toMatchObject({ hold: ["ctrl"] });
    for (const edge of ["top", "bottom", "left", "right"] as const) expect(act(`scroll "List" to ${edge}`)).toEqual({ verb: "scroll", at: { name: "List" }, edge });
    expect(act(`scroll "List" to "bottom"`)).toEqual({ verb: "scroll", at: { name: "List" }, until: { name: "bottom" } });
    expect(act(`scroll "List" to button "Sa…" #2`)).toMatchObject({ until: { name: "Sa", starts: true, kind: "button", nth: 2 } });
    expect(fault(`scroll "List" to`).error).toBe(`scroll needs more: scroll "List" 0,300, or scroll "List" to bottom`);
    expect(fault(`scroll "List" to 7`, "s1").error).toContain("put a number as a name in quotes");
    expect(fault(`scroll "List" to bottom now`).error).toContain("Too much on this line");
  });

  test("wait and pause", () => {
    expect(fault(`wait "Selesai" --for 90s`).error).toContain("at most 60s");
    expect(fault("wait 6s").error).toContain("at most 5s");
    expect(steps("wait 500ms")[0]).toMatchObject({ do: "pause", ms: 500 });
    expect(steps(`wait "Selesai" --for 30s`)[0]).toMatchObject({ ms: 30_000 });
    expect(steps(`wait gone "Memuat"`)[0]).toMatchObject({ for: { name: "Memuat" }, gone: true });
    expect(steps(`wait "gone"`)[0]).toMatchObject({ for: { name: "gone" }, gone: false });
    expect(fault("wait gone").error).toContain("wait needs more");
    expect(fault("wait 2s --for 3s").error).toContain("--for works on wait");
    expect(steps(`wait "5m"`)[0]).toMatchObject({ for: { name: "5m" } });
    expect(steps("wait 2s")[0]).toMatchObject({ do: "pause", ms: 2000 });
  });

  test.each(["wait 1m", "wait 2sec", "wait .5s", "wait 500", "wait gone 5m", "wait gone 500ms", "wait gone 2s"])("%s is no time and no name", (line) => {
    expect(fault(`key enter\n${line}`, "s1")).toEqual({ ok: false, line: 2, error: "Write a time as 500ms or 2s, or the name in quotes." });
  });

  test.each([
    ["type hunter2 geheim", "Too much on this line: type takes one text."],
    [`fill "Nama" hunter2 geheim`, "Too much on this line: fill takes one target and one text."],
    ["fill 98765", "The target is an element number and needs --snap"],
    ["fill button 98765 x", "A kind or #n does not go with The target"],
    ["typehunter2", "Unknown step. Steps are:"],
    [`type"hunter" x`, "Unknown step. Steps are:"],
    ["fillgeheim", "Unknown step. Steps are:"],
  ])("no text of type or fill in the message (%s)", (line, start) => {
    const { error } = fault(line);
    expect(error).toStartWith(start);
    expect(error).not.toMatch(/hunter|geheim|98765/);
  });

  test("a long run of digits is refused at once", () => {
    const began = performance.now();
    const got = fault(`click ${"1".repeat(100_000)}x`);
    // About 15 ms; the quadratic pattern took seconds, so the room is for a busy machine.
    expect(performance.now() - began).toBeLessThan(500);
    expect(got.error).toContain("name");
  });

  test("draw", () => {
    expect(steps(`draw "M0 0L10 10" in "Kanvas"`)[0]).toMatchObject({ do: "draw", path: "M0 0L10 10", in: { name: "Kanvas" } });
    expect(steps(`draw "M0 0L10 10" at 1,2,30,40`, "s1")[0]).toMatchObject({ box: [1, 2, 30, 40] });
    const svg = () => `<svg viewBox="0 0 10 10"><path d="M0 0L10 10"/></svg>`;
    for (const line of [`draw @a.svg in "K"`, `draw @"my a.svg" in "K"`])
      expect(steps(line, undefined, svg)[0]).toMatchObject({ path: "M0 0L10 10", viewBox: [0, 0, 10, 10] });
    expect(fault("draw @a.txt").error).toBe("Give an .svg file, or the path itself in quotes.");
    expect(fault(`click "A"\ndraw @a.svg in "K"`)).toEqual({ ok: false, line: 2, error: "no such file" });
    expect(fault(`draw "M0 0L10 10"`).error).toContain("needs --snap");
    expect(fault(`draw "M0 0L10 10" at 1,2,30,40`).error).toContain("needs --snap");
    expect(fault(`draw "M0 0L10 10" at 1,2,0,40`, "s1").error).toContain("at needs x,y,w,h");
    expect(fault(`draw "nonsense" in "K"`).error).toStartWith("The path is wrong");
  });

  test("quotes", () => {
    expect(act(`type "it's fine"`)).toMatchObject({ text: "it's fine" });
    expect(act(`type 'say "hi"'`)).toMatchObject({ text: 'say "hi"' });
    expect(fault(`key enter\ntype "open`)).toEqual({ ok: false, line: 2, error: "A quote is not closed. Write a line break inside a text as \\n." });
  });

  test("one bad line refuses all, with its number in the text", () => {
    const got = fault(`click "A"\nclick "B"\nclick "C"\n  # note\n\nclik "D"`);
    expect(got).toEqual({ ok: false, line: 6, error: `Unknown step "clik". Steps are: app, click, double, triple, right, middle, hover, fill, type, key, check, uncheck, select, caret, set, pick, menu, scroll, drag, draw, wait, window, file, read, clear.` });
    expect(fault(`click Save now`).error).toBe(`Too much on this line after "Save". Put a text with spaces in quotes.`);
    expect(fault("toString x").error).toStartWith("Unknown step");
  });

  test("too many steps, and none", () => {
    expect(fault(`key enter\n`.repeat(51)).error).toContain("50");
    expect(fault("")).toEqual({ ok: false, line: 0, error: "There is no step." });
    expect(fault("# only\n\n")).toMatchObject({ line: 0 });
  });

  test("behind other windows: names and numbers but no pixel, whatever else is wrong with the line", () => {
    const only = "This works only in the window in front. Leave out --behind.";
    const behind = (text: string, snap?: string) => parseSteps(text, { behind: "Safari", snap, readSvg: noFile });
    const good = `click "A"\nright "A"\ncheck "A"\nuncheck "A"\nfill "A" "b"\ntype "b"\nkey cmd+s\nscroll "A" 0,30\nwait "A"\nwait gone "A"\nwait 1s`;
    expect(behind(good)).toEqual({ ok: true, steps: steps(good) });
    const also = `key down x3\nscroll "A" to bottom\nscroll "A" to "B"`;
    expect(behind(also)).toEqual({ ok: true, steps: steps(also) });
    for (const line of [`triple "A"`, `middle "Link"`, `click "A" --hold ctrl`, `click "A" --for 1s`, "key space --for 1s", `scroll "A" 0,30 --hold cmd`])
      expect([line, behind(line)]).toEqual([line, { ok: false, line: 1, error: only }]);
    for (const line of [`app "Mail"`, `double "A"`, `hover "A"`, `drag "A" to "B"`, `draw "M0 0L9 9" in "A"`, `draw "M0 0L9 9"`, "draw @no.svg", "drag", `click "A" --hold shift`, "click 3,4", "fill 3,4 x", "scroll 3,4 0,30"])
      for (const snap of [undefined, "s1"]) expect([line, behind(`click "A"\n${line}`, snap)]).toEqual([line, { ok: false, line: 2, error: only }]);
    const numbers = "click 12\nfill 12 x\nscroll 12 0,30";
    expect(behind(numbers, "s1")).toEqual(parseSteps(numbers, { snap: "s1", readSvg: noFile }));
    expect(behind(numbers, "s1").ok).toBe(true);
    expect(behind(numbers)).toMatchObject({ ok: false, line: 1, error: expect.stringContaining("needs --snap") });
  });

  test("as ends a step with what it leads to", () => {
    const claim = (text: string, snap?: string) => steps(text, snap)[0]!.claim;
    expect(steps(`click "Save" in "Settings" as "none"`)).toMatchObject([{ place: { at: "window", title: "Settings" }, claim: { leads: "none", what: "" } }]);
    expect(claim(`click 412,96 as "send: to Rina: 7 am works"`, "s1")).toEqual({ leads: "send", what: "to Rina: 7 am works" });
    expect(claim(`key enter as "None: opens  the first result"`)).toEqual({ leads: "none", what: "opens the first result" });
    expect(claim(`key enter as "pay: ${"x".repeat(500)}"`)!.what).toHaveLength(CLAIM_MAX);
    // Without it, and as a name.
    for (const line of [`click "Save"`, `click "as"`, `fill "as" "none"`, `type "as none"`]) expect([line, claim(line)]).toEqual([line, undefined]);
  });

  test("a bad as names the words or the form", () => {
    for (const as of [`as "maybe"`, `as ""`, `as "nonesuch: x"`]) expect(fault(`click "Save" ${as}`).error).toContain("none, send, call, delete, pay, post, leave, accept, run");
    for (const line of [`key enter as "none" as "send"`, `key enter as none`, `key enter as`, `click "A" as "none" in "B"`]) expect([line, fault(line).error]).toEqual([line, expect.stringContaining("as goes last, once")]);
    for (const line of [`wait "x" as "none"`, `app "Mail" as "none"`, `wait 500ms as "none"`, `read "Notes" as "none"`, `window "A" front as "none"`]) expect([line, fault(line).error]).toEqual([line, CLAIMLESS]);
  });

  test("CRLF and a long line", () => {
    expect(steps("click \"A\"\r\nkey enter\r\n")).toHaveLength(2);
    const long = steps(`type "${"x".repeat(300)}"`)[0]!.text;
    expect(long).toHaveLength(160);
    expect(long).toEndWith("…");
  });
});
