import { afterEach, beforeEach, expect, test } from "bun:test";
import { HelperError } from "../src/desktop/desktop.client.ts";
import { JOB_SYSTEM } from "../src/desktop/desktop.job.words.ts";
import { parseSteps } from "../src/desktop/desktop.steps.ts";
import { DESKTOP_TOPIC } from "../src/guide/guide.desktop.ts";
import { type Act, type ActResult, type Ask, type Claim, CONSEQUENCES, CONSEQUENCES_MEAN, type Consequence, type Probe, type Target } from "../src/desktop/desktop.types.ts";
import { A, act, click, makeRig, moving, NONE, probeOf, type Rig, see, settle, target, VIEW, why } from "./desktop.rig.ts";

// What a press leads to decides who is asked: the agent's claim and the second look on the real broker, with a fake helper.
// The numbers are the cases of the brief (task #715).

const saved = console.error;
let logged: string[] = [];
beforeEach(() => {
  logged = [];
  console.error = (...a: unknown[]) => void logged.push(a.join(" "));
});
afterEach(() => void (console.error = saved));

const NEW = { app: "New", bundleId: "com.example.new", title: "Board" };
/** Something in a program nobody has met, without a name. */
const unnamed = (over: Partial<Probe> = {}, t: Partial<Target> = {}) => probeOf("", { ...NEW, target: target("", t), ...over });
const claim = (leads: Consequence, what = ""): Claim => ({ leads, what });
/** A rig that shows `probe`, whose second look says `word`. */
function rigOf(probe: Probe, word: Consequence | null = null): Rig {
  const r = makeRig();
  r.rig.probe = probe;
  r.rig.second.word = word;
  return r;
}
const press = async (r: Rig, says?: Claim, a: (snap: string) => Act = click) => act(r, a(await see(r)), A, says);
/** How it ended, the presses, the questions and the second looks. */
const told = (r: Rig, got: ActResult) => [why(got), r.rig.count("act"), r.rig.count("card"), r.rig.second.asked.length];
const heldOf = (got: ActResult): Ask => {
  if (got.ok || !("held" in got)) throw new Error(`not asked: ${JSON.stringify(got)}`);
  return got.held as Ask;
};
/** The helper finds something else there than was judged. */
const changed = () => Promise.reject(new HelperError("changed", "The screen changed."));
const key = (keys: string) => (snap: string): Act => ({ verb: "key", snap, keys });

test("1: an unnamed button of a new program goes when both witnesses say none", async () => {
  const r = rigOf(unnamed(), "none");
  expect(told(r, await press(r, NONE))).toEqual(["ok", 1, 0, 1]);
  // The second look gets the pictures and never what the agent said; the press stands on what is around the target.
  expect(r.rig.second.asked).toEqual([{ app: "New", ...VIEW, press: { on: "control", words: "pressing it" } }]);
  expect(r.rig.last("act")).toMatchObject({ expect: "h-", around: "a-" });
  expect(r.rig.audits.at(-1)).toMatchObject({ verb: "click", decision: "allow", leads: "none", by: "look" });
  expect(JSON.stringify([r.rig.audits, r.rig.note, logged])).not.toMatch(/opens the panel|d2luZG93/);
});

test("2: the second look names a consequence: asked with it, and his Yes needs no new look", async () => {
  const r = rigOf(unnamed(), "send");
  const got = await press(r, NONE);
  expect(told(r, got)).toEqual(["held", 0, 1, 1]);
  expect(heldOf(got)).toMatchObject({ risk: "send", leads: "send", name: "opens the panel" });
  expect(r.rig.note).toMatchObject({ kind: "ask", leads: "send" });
  expect(r.rig.audits.at(-1)).toMatchObject({ decision: "ask", note: "send", leads: "send", by: "look" });
  expect(JSON.stringify(r.rig.audits)).not.toContain("opens the panel");
  r.broker.answer(heldOf(got).id, true);
  expect(told(r, await press(r, NONE))).toEqual(["ok", 1, 1, 1]);
  // It was good for one press.
  expect(told(r, await press(r, NONE))).toEqual(["held", 1, 2, 2]);
});

test("each word has its kind of question, from either witness", async () => {
  const risks = { send: "send", call: "send", delete: "delete", pay: "pay", post: "publish", leave: "login", accept: "sign", run: "protected-app" } as const;
  for (const leads of CONSEQUENCES) {
    if (leads === "none") continue;
    const look = rigOf(unnamed(), leads), agent = rigOf(unnamed(), "none");
    expect(heldOf(await press(look, NONE))).toMatchObject({ leads, risk: risks[leads] });
    expect(heldOf(await press(agent, claim(leads, "the arrow")))).toMatchObject({ leads, risk: risks[leads], name: "the arrow" });
    expect(agent.rig.second.asked).toEqual([]); // a consequence needs no second witness
  }
});

test("every text that asks an agent for the words also explains each of them", () => {
  for (const word of CONSEQUENCES) expect(CONSEQUENCES_MEAN).toContain(`${word} = `);
  expect(JOB_SYSTEM).toContain(CONSEQUENCES_MEAN);
  expect(DESKTOP_TOPIC.text.some((t) => t.includes(CONSEQUENCES_MEAN))).toBe(true);
});

test("3: without a claim it goes back to the agent, nobody is asked", async () => {
  const r = rigOf(unnamed(), "none");
  const got = await press(r);
  expect(told(r, got)).toEqual(["bad-input", 0, 0, 0]);
  expect(got).toMatchObject({ message: expect.stringContaining('This has no name. Look at the picture and end the step with what it leads to, as "none: …". The first word is one of these: none = it stays here and nothing is lost: it opens, shows, types, calculates') });
  expect(await press(r, undefined, key("cmd+k"))).toMatchObject({ refused: "bad-input", message: expect.stringContaining("Nobody can tell what this key does here.") });
  expect(r.rig.count("card")).toBe(0);
});

test("3: in a list it stops at that line, with the rest left; with the words there it goes on", async () => {
  const listed = async (text: string) => {
    const r = rigOf(unnamed(), "none");
    const read = parseSteps(text, { snap: "s", readSvg: () => "" });
    if (!read.ok) throw new Error(read.error);
    const got = await r.broker.agent({ agent: A, do: "run", snap: await see(r), steps: read.steps });
    if (!got.ok || !got.run) throw new Error(JSON.stringify(got));
    return { r, run: got.run };
  };
  const bare = await listed("click 1\nkey esc");
  expect([bare.run.done.length, bare.run.left.length, bare.r.rig.count("act"), bare.r.rig.second.asked.length]).toEqual([0, 2, 0, 0]);
  expect(JSON.stringify(bare.run)).toContain("This has no name.");
  const said = await listed('click 1 as "none: opens the panel"\nkey esc');
  expect([said.run.done.length, said.run.left.length, said.r.rig.count("act")]).toEqual([2, 0, 2]);
});

test("4: a claim raises a question on a named control and never takes one away", async () => {
  const next = rigOf(probeOf("Next", NEW), "none");
  expect(heldOf(await press(next, claim("pay", "places the order")))).toMatchObject({ name: "Next", risk: "pay", leads: "pay" });
  const send = rigOf(probeOf("Send", NEW), "none"), got = heldOf(await press(send, NONE));
  expect(got).toMatchObject({ name: "Send", risk: "send" });
  expect(got).not.toHaveProperty("leads");
  // Another word does not replace the rule's own.
  expect(heldOf(await press(rigOf(probeOf("Send", NEW)), claim("pay")))).toMatchObject({ risk: "send" });
  const plain = rigOf(probeOf("Next", NEW));
  expect(told(plain, await press(plain, NONE))).toEqual(["ok", 1, 0, 0]); // a known one costs no second look
});

test("5: a password field is refused whatever is claimed, and our own window asks also when he wants no questions", async () => {
  for (const asks of ["risky", "nothing"] as const) {
    const field = rigOf(unnamed({}, { role: "AXTextField", secure: true }), "none"), own = rigOf(probeOf("Next", { ...NEW, title: "Tasks - claude-manager" }), "none");
    field.rig.config.asks = own.rig.config.asks = asks;
    expect(told(field, await press(field, NONE))).toEqual(["secure", 0, 0, 0]);
    expect(told(own, await press(own, NONE))).toEqual(["held", 0, 1, 0]);
  }
});

test("6: no answer, an error, a word nobody knows or an older helper: he is asked", async () => {
  const broken = rigOf(unnamed()), odd = rigOf(unnamed()), old = rigOf(unnamed(), "none");
  broken.rig.second.answer = () => Promise.reject(new Error("no child"));
  odd.rig.second.answer = () => Promise.resolve("harmless" as Consequence);
  old.rig.on.probe = () => ({ probe: unnamed() });
  for (const [r, looks] of [[rigOf(unnamed()), 1], [broken, 1], [odd, 1], [old, 0]] as const) {
    const got = await press(r, NONE);
    expect(told(r, got)).toEqual(["held", 0, 1, looks]);
    expect(heldOf(got)).toMatchObject({ risk: "unnamed", name: "opens the panel" });
    expect(heldOf(got)).not.toHaveProperty("leads");
  }
  expect(logged.join()).toContain("second look: no child");
});

test("7: Stop, release and a gone caller end the second look; its answer is dropped", async () => {
  const ways: [string, (r: Rig, gone: AbortController) => unknown][] = [
    ["stop", (r) => r.broker.stop()], ["esc", (r) => r.rig.emit({ ev: "stop" })], ["release", (r) => r.broker.agent({ agent: A, do: "release" })], ["gone", (_, gone) => gone.abort()],
  ];
  for (const [how, end] of ways) {
    const r = rigOf(unnamed()), gone = new AbortController();
    let answer = (_: Consequence) => {};
    r.rig.second.answer = () => new Promise((resolve) => (answer = resolve));
    const going = r.broker.agent({ agent: A, do: "act", act: click(await see(r)), claim: NONE }, gone.signal);
    await settle();
    expect([how, r.rig.second.signals.map((s) => s.aborted)]).toEqual([how, [false]]);
    end(r, gone);
    await settle();
    expect([how, r.rig.second.signals[0]!.aborted]).toEqual([how, true]);
    answer("none");
    const got = await going;
    expect([how, got.ok, r.rig.count("act"), r.rig.count("card")]).toEqual([how, false, 0, 0]);
  }
});

test("8: the target changes while the second look runs: judged anew, nothing goes on the old answer", async () => {
  // The same place looks different, or something else lies there now.
  for (const [over, end, looks] of [[{ hash: "other" }, "held", 2], [{ hash: "other", spot: "other" }, "changed", 1]] as const) {
    const r = rigOf(unnamed());
    const words: Consequence[] = ["none", "delete"], pressed: unknown[] = [];
    r.rig.second.answer = async () => ((r.rig.probe = unnamed(over)), words.shift()!);
    r.rig.on.act = ({ expect: hash }) => (hash === r.rig.probe.hash ? (pressed.push(hash), {}) : changed());
    const going = press(r, NONE);
    await r.rig.advance(3_000, 100);
    const got = await going;
    expect([why(got), pressed, r.rig.second.asked.length]).toEqual([end, [], looks]);
    if (end === "held") expect(heldOf(got)).toMatchObject({ leads: "delete" });
  }
});

test("8: a clock that changes around it costs a new probe, no second look", async () => {
  const r = rigOf(unnamed(), "none");
  let n = 0;
  r.rig.on.probe = ({ view }) => ({ probe: { ...unnamed({ around: `clock ${++n}` }), ...(view ? { view: VIEW } : {}) } });
  r.rig.on.act = () => (n > 3 ? {} : changed());
  const going = press(r, NONE);
  await r.rig.advance(3_000, 100);
  expect(why(await going)).toBe("ok");
  expect(r.rig.second.asked.length).toBe(1);
});

test("the second look's time does not eat the time in which a target may settle", async () => {
  const r = rigOf(unnamed());
  r.rig.second.answer = async () => (r.rig.skip(5_000), "none");
  const pressed = moving(r, unnamed({ title: "One" }), [unnamed({ title: "One", target: target("", { context: ["a clock"] }) })]);
  const sealedProbe = r.rig.on.probe!;
  r.rig.on.probe = (f) => {
    const { probe } = sealedProbe(f) as { probe: Probe };
    return { probe: f.view ? { ...probe, view: VIEW } : probe };
  };
  const going = press(r, NONE);
  await r.rig.advance(3_000, 100);
  expect([why(await going), pressed.length]).toEqual(["ok", 1]);
});

test("9: he wants no questions: everything goes and is written down; or he wants to know what nobody knows", async () => {
  const all: [Probe, (snap: string) => Act][] = [[unnamed(), click], [probeOf("Send", NEW), click], [probeOf("Files", { ...NEW, target: target("Files", { role: "AXList" }) }), key("backspace")], [unnamed(), key("cmd+k")]];
  for (const [probe, a] of all) {
    const r = rigOf(probe);
    r.rig.config.asks = "nothing";
    expect(told(r, await press(r, undefined, a))).toEqual(["ok", 1, 0, 0]);
    expect(r.rig.audits.at(-1)).toMatchObject({ decision: "allow" });
  }
  const unknown = rigOf(unnamed(), "none");
  unknown.rig.config.asks = "unknown";
  const got = await press(unknown, NONE);
  expect(told(unknown, got)).toEqual(["held", 0, 1, 0]);
  expect(heldOf(got)).toMatchObject({ risk: "unnamed", name: "opens the panel" });
  // A choice nobody can read is the careful one.
  const odd = rigOf(probeOf("Send", NEW));
  odd.rig.config.asks = "all" as never;
  expect([why(await press(odd)), odd.broker.view().asks]).toEqual(["held", "risky"]);
});

test("9: a text nobody could read is refused only where he would be asked", async () => {
  const long = (snap: string): Act => ({ verb: "type", snap, text: "a".repeat(501) });
  const field = probeOf("Body", { app: "Terminal", bundleId: "com.apple.Terminal", target: target("Body", { role: "AXTextField" }) });
  const r = rigOf(field), free = rigOf(field);
  free.rig.config.asks = "nothing";
  expect([why(await press(r, NONE, long)), why(await press(free, NONE, long)), r.rig.count("card")]).toEqual(["bad-input", "ok", 0]);
});

test("10: Enter in a page's field is looked at; Enter in TextEdit goes as before", async () => {
  const page = probeOf("Search", { app: "Safari", bundleId: "com.apple.Safari", enterIn: { web: true, text: "" }, target: target("Search", { role: "AXTextField" }) });
  for (const [word, end] of [["none", ["ok", 1, 0, 1]], ["post", ["held", 0, 1, 1]]] as const) {
    const r = rigOf(page, word);
    expect(told(r, await press(r, claim("none", "searches"), key("enter")))).toEqual([...end]);
    expect(r.rig.second.asked[0]!.press).toEqual({ on: "field", words: "pressing enter there" });
  }
  const edit = rigOf(probeOf("", { app: "TextEdit", bundleId: "com.apple.TextEdit", target: target("", { role: "AXTextArea" }) }));
  expect(told(edit, await press(edit, undefined, key("enter")))).toEqual(["ok", 1, 0, 0]);
});

test("11: letters without a field wait for one first, then the two witnesses are heard", async () => {
  const typed = async (says?: Claim) => {
    const r = rigOf(unnamed({}, { role: "AXGroup" }), "none"), from = r.rig.now();
    const going = press(r, says, (snap) => ({ verb: "type", snap, text: "abc" }));
    await r.rig.advance(1_000, 100);
    expect(r.rig.second.asked).toEqual([]);
    await r.rig.advance(2_000, 100);
    return { r, got: await going, from };
  };
  const said = await typed(NONE);
  expect(told(said.r, said.got)).toEqual(["ok", 1, 0, 1]);
  expect(said.r.rig.second.asked[0]!.press).toEqual({ on: "field", words: 'typing "abc" there' });
  expect(why((await typed()).got)).toBe("bad-input");
});

test("a child is ready when somebody works and ends with him", async () => {
  const r = rigOf(probeOf("Next", NEW));
  const snap = await see(r);
  expect(r.rig.second.warms).toBe(0);
  await act(r, click(snap));
  expect([r.rig.second.warms, r.rig.second.rests]).toEqual([1, 0]);
  await r.broker.agent({ agent: A, do: "release" });
  expect(r.rig.second.rests).toBe(1);
  const quiet = rigOf(probeOf("Next", NEW));
  quiet.rig.config.asks = "nothing";
  await press(quiet);
  expect(quiet.rig.second.warms).toBe(0);
});

test("a place that never settles gets no endless second looks", async () => {
  const r = rigOf(unnamed(), "none");
  let n = 0;
  r.rig.on.probe = ({ view }) => ({ probe: { ...unnamed({ hash: `h${++n}` }), ...(view ? { view: VIEW } : {}) } });
  r.rig.on.act = changed;
  const going = press(r, NONE);
  await r.rig.advance(5_000, 100);
  expect([why(await going), r.rig.second.asked.length <= 3]).toEqual(["changed", true]);
});
