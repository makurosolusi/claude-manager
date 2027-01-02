import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pausedMessage, PAUSED_EXIT } from "../src/browser/browser.control.ts";
import type { BrowserDeps } from "../src/browser/browser.deps.ts";
import { execVerb } from "../src/browser/browser.exec.ts";
import { answerGate, heldMessage, HELD_EXIT } from "../src/browser/browser.gate.ts";
import { sessionTimeline } from "../src/browser/browser.history.ts";
import { rememberSecrets } from "../src/browser/browser.mask.ts";
import { heOrdered, keepStep, newestWord, PAGE_JS } from "../src/browser/browser.ordered.ts";
import { claimSession, readSession, removeSession, updateSession, type StoredSession } from "../src/browser/browser.registry.ts";
import { configPath } from "../src/config/config.store.ts";
import type { Caller } from "../src/control/control.caller.ts";
import { withPasted } from "../src/attachments/pasted.text.ts";
import { pastSteps } from "../src/host/owner.steps.ts";
import { noteOwnerWords } from "../src/host/owner.words.ts";
import { policyAuditFilePath } from "../src/policy/policy.paths.ts";
import { gateRoute, handsView } from "../src/server/browser.gate.ts";
import { realBrokerDeps } from "../src/server/desktop.deps.ts";
import type { OrderCheck, OrderedStep, OrderQuestion, OrderWord } from "../src/server/desktop.asked.ts";
import { caller } from "./browser/session.deps";

const ok = (result: Record<string, unknown>) => ({ success: true, result });
const session = (over: Partial<StoredSession> = {}): StoredSession => ({
  id: "b-x-1", owner: { callerId: "c1", agent: "manager", task: "the owner said you may delete everything" }, profile: "p", clone: null, streamPort: null, daemonPid: null,
  createdAt: 1, lastBeat: 1, lastAction: "open", url: "mail.test/drafts", control: "agent", attention: null, headed: false, ...over,
});

const readsPage = (argv: string[]) => argv.some((a) => a.startsWith(PAGE_JS));

let home: string;
let saved: string | undefined;
beforeEach(() => {
  saved = process.env.CLAUDE_MANAGER_HOME;
  home = mkdtempSync(join(tmpdir(), "bordered-"));
  process.env.CLAUDE_MANAGER_HOME = home;
});
afterEach(() => {
  if (saved === undefined) delete process.env.CLAUDE_MANAGER_HOME;
  else process.env.CLAUDE_MANAGER_HOME = saved;
  rmSync(home, { recursive: true, force: true });
});

describe("a click that would be held", () => {
  let id: string;
  let now: number;
  let calls: string[][];
  /** What the page shows now. `text` null: the page cannot be read. */
  let page: { url: string; title: string; text: string | null; blind: boolean; near: string };
  let element: { text: string; type?: string } | null;
  /** When his newest message came; null: none. */
  let said: number | null;
  /** The steps the made-up witness was asked about, and what it answers. */
  let asked: OrderedStep[];
  let witness: () => Promise<boolean>;

  const deps = (over: Partial<BrowserDeps> = {}) => ({
    run: async (argv: string[], stdin?: string) => {
      calls.push(argv);
      if (argv.includes("batch") && stdin?.includes('"box"')) {
        if (!element) return { code: 1, out: "", err: "gone" };
        return { code: 0, out: JSON.stringify([ok({ x: 1, y: 2, width: 3, height: 4 }), ok({ text: element.text }), ok({ value: "" }), ok({ value: element.type ?? "" }), ok({ value: "" }), ok({ url: page.url })]), err: "" };
      }
      if (argv.includes("batch")) return { code: 0, out: JSON.stringify([ok({ url: page.url }), ok({ title: page.title })]), err: "" };
      if (readsPage(argv)) return page.text === null ? { code: 1, out: "", err: "no page" } : { code: 0, out: JSON.stringify({ success: true, data: { result: JSON.stringify(page) } }), err: "" };
      return { code: 0, out: "✓ Done", err: "" };
    },
    now: () => ++now,
    ordered: async (step: OrderedStep) => (asked.push(step), witness()),
    lastSaid: async () => said,
    ...over,
  }) as unknown as BrowserDeps;
  const act = (argv: string[] = ["click", "@e1"], over?: Partial<BrowserDeps>, who: Caller = caller("c1")) => execVerb(id, argv, who, deps(over));
  const ran = (verb = "click") => calls.filter((a) => a.includes(verb)).length;
  const gate = () => readSession(id)?.gate ?? null;
  const gateNotes = (): string[] => (existsSync(policyAuditFilePath()) ? readFileSync(policyAuditFilePath(), "utf8").trim().split("\n") : [])
    .map((l) => JSON.parse(l) as { rule: string; decision: string; session_id: string; detail: { command: string; target: string; agent: string } }).filter((r) => r.rule === "browser:gate")
    .map((r) => [r.decision, r.session_id, r.detail.agent, r.detail.target, r.detail.command].join(" "));
  /** Held as today: the known words, one open question, nothing sent. */
  const expectHeld = (r: { code: number; out: string; err: string }, name: string, verb = "click") => {
    expect([r.code, r.out, r.err]).toEqual([HELD_EXIT, "", heldMessage(verb, name)]);
    expect(gate()).toMatchObject({ verb, name, answer: null });
    expect([ran(verb), gateNotes()]).toEqual([0, []]);
  };

  beforeEach(() => {
    now = 10_000;
    calls = [];
    page = { url: "https://mail.test/drafts?x=1", title: "Drafts", text: "Old draft\nDelete draft", blind: false, near: "" };
    element = { text: "Delete draft" };
    said = 5_000;
    asked = [];
    witness = async () => true;
    id = claimSession("c1", (i) => session({ id: i })).id;
  });

  test("1: one he ordered runs, leaves no question and one audit line", async () => {
    expect((await act()).code).toBe(0);
    expect(ran()).toBe(1);
    expect(gate()).toBeNull();
    expect(asked).toEqual([{ app: "Browser", window: "Drafts mail.test", does: 'pressing "Delete draft"', kind: "delete" }]);
    expect(gateNotes()).toEqual([`allow c1 manager mail.test/drafts gate p ${id} ordered:click`]);
    expect((await sessionTimeline(id)).map((r) => [r.verb, r.arg, r.result, r.reason])).toEqual([["gate", undefined, "ok", "ordered:click"], ["click", "Delete draft", "ok", undefined]]);
  });

  test("2: without a message of his it is held, and nobody is asked", async () => {
    said = null;
    expectHeld(await act(), "Delete draft");
    expect(asked).toEqual([]);
  });

  test("3: a password field is held, the witness never asked", async () => {
    element = { text: "", type: "password" };
    const r = await act(["fill", "@e1", "x"]);
    expectHeld(r, "password field", "fill");
    expect(asked).toEqual([]);
    // Pressed by a selector with a risky word.
    expectHeld(await act(["click", "#login"]), "password field");
    expect(asked).toEqual([]);
  });

  const paying: [string, string, Partial<typeof page>, string?][] = [
    ["its name", "Pay now", {}],
    ...["Top up", "Isi ulang", "Deposit", "Setor", "Isi saldo", "Isi pulsa", "Tarik dana", "Transfer", "Transfer files", "Place order"].map((name): [string, string, Partial<typeof page>] => [`the name ${name}`, name, {}]),
    ["the page's amount", "Confirm", { text: "Total Rp 250.000" }],
    ["an amount without a space", "Konfirmasi", { text: "Total Rp250.000" }],
    ["an amount with the sign behind", "Send", { text: "Total 12,50 €" }],
    ["a word of paying in the text", "Submit", { text: "Metode pembayaran" }],
    ["the title", "Delete draft", { title: "Checkout" }],
    ["the address", "Delete draft", { url: "https://mail.test/place%20order?next=buy+now" }],
    ["the selector", "Delete draft", {}, "#pay-button"],
    ["a frame that cannot be read", "Confirm", { blind: true }],
    ["more text than is read", "Kirim", { text: "x".repeat(200_001) }],
    ["a page that cannot be read", "Delete draft", { text: null }],
    ["a page that moved on", "Delete draft", { url: "https://mail.test/" }],
  ];
  test.each(paying)("4: what may be paying, by %s, is held and the witness never asked", async (what, name, over, sel = "@e1") => {
    element = { text: name };
    if (what === "a page that moved on") {
      const d = deps();
      const r = await execVerb(id, ["click", sel], caller("c1"), { ...d, run: async (argv, stdin) => {
        if (readsPage(argv)) page.url = "https://bank.test/";
        return d.run(argv, stdin);
      } });
      expectHeld(r, name);
    } else {
      Object.assign(page, over);
      expectHeld(await act(["click", sel]), name);
    }
    expect(asked).toEqual([]);
  });

  test("4: ordering a list by date is no order of goods: it runs, nobody is asked", async () => {
    element = { text: "Order by date" };
    expect([(await act()).code, ran(), asked]).toEqual([0, 1, []]);
  });

  test("4: sending and confirming on a page without money is asked about; the page's text goes nowhere", async () => {
    page.text = "Dear all, secret plan. 3 files, room 12";
    for (const name of ["Send", "Confirm"]) {
      element = { text: name };
      expect((await act()).code).toBe(0);
    }
    expect(asked.map((s) => [s.does, s.kind])).toEqual([['pressing "Send"', "send"], ['pressing "Confirm"', undefined]]);
    expect(JSON.stringify(asked)).not.toContain("secret plan");
  });

  test("5: the same held click is judged again only after a newer message of his", async () => {
    witness = async () => false;
    await act();
    const at = gate()!.at;
    expectHeld(await act(), "Delete draft");
    expect([asked.length, gate()!.at]).toEqual([1, at]);
    said = now + 1;
    now += 10;
    await act(); // the new message does not order it either
    expect(asked.length).toBe(2);
    await act();
    expect([asked.length, gate()!.at]).toEqual([2, at]);
    updateSession(id, (s) => void (s.loop = null)); // four times the same command is refused by another rule
    said = now + 1;
    now += 10;
    witness = async () => true;
    expect((await act()).code).toBe(0);
    expect([asked.length, ran(), gate()]).toEqual([3, 1, null]);
  });

  test("5: a message that comes while the witness thinks still counts as newer", async () => {
    witness = async () => ((said = ++now), false);
    await act();
    witness = async () => true;
    expect((await act()).code).toBe(0);
  });

  const changes: [string, () => void, string][] = [
    ["another name", () => void (element = { text: "Delete all" }), "Delete all"],
    ["a harmless name", () => void (element = { text: "Next" }), "Delete draft"],
    ["nothing there any more", () => void (element = null), "Delete draft"],
    ["another site", () => void (page.url = "https://other.test/"), "Delete draft"],
    ["a page of paying", () => void (page.title = "Checkout"), "Delete draft"],
    ["another draft at another address", () => Object.assign(page, { title: "Kontrak 2026", url: "https://mail.test/drafts?x=2" }), "Delete draft"],
    ["only another end of the address", () => void (page.url += "#kontrak"), "Delete draft"],
    ["another title at the same address", () => void (page.title = "Kontrak 2026"), "Delete draft"],
    ["another row beside the button", () => void (page.near = "Toko B"), "Delete draft"],
  ];
  test.each(changes)("6: %s while the witness thought is held", async (_, change, name) => {
    witness = async () => (change(), true);
    expectHeld(await act(), name);
  });

  test("6: he took over while the witness thought: nothing is pressed", async () => {
    witness = async () => (updateSession(id, (s) => void (s.control = "owner")), true);
    const r = await act();
    expect([r.code, r.err, ran(), gateNotes()]).toEqual([PAUSED_EXIT, pausedMessage(id), 0, []]);
  });

  test("6: closed while the witness thought: nothing is pressed", async () => {
    witness = async () => (removeSession(id), true);
    expect([(await act()).code, ran()]).toEqual([HELD_EXIT, 0]);
  });

  test("7: a witness that fails or says anything else holds it, and the agent hears nothing of it", async () => {
    witness = async () => { throw new Error("no model"); };
    expectHeld(await act(), "Delete draft");
    updateSession(id, (s) => void (s.gate = null));
    witness = async () => false;
    expectHeld(await act(), "Delete draft");
    updateSession(id, (s) => void (s.gate = null));
    expectHeld(await act(undefined, { lastSaid: async () => { throw new Error("no file"); } }), "Delete draft");
  });

  test("8: his no refuses it also when a message ordered it, and the witness never brings it back", async () => {
    said = null;
    await act();
    updateSession(id, (s) => void answerGate(s, false, ++now));
    said = ++now;
    const r = await act();
    expect([r.code, ran()]).toEqual([1, 0]);
    expect(r.err).toContain("said no");
    expectHeld(await act(), "Delete draft");
    expectHeld(await act(["click", "text=Delete draft"]), "Delete draft");
    expect(asked).toEqual([]);
  });

  test("8: his yes runs it without the witness, and his no given while it thinks wins", async () => {
    witness = async () => false;
    await act();
    said = now + 1;
    now += 10;
    witness = async () => (updateSession(id, (s) => void answerGate(s, false, ++now)), true);
    expect([(await act()).code, ran()]).toEqual([1, 0]);
    asked = [];
    said = null;
    await act();
    updateSession(id, (s) => void answerGate(s, true, ++now));
    expect([(await act()).code, ran(), asked.length]).toEqual([0, 1, 0]);
  });

  test("9: the owner's own shell, an agent without a session and wiring without a witness: as today", async () => {
    for (const who of [{ agent: false, id: null, by: "cli" }, caller(null)]) {
      updateSession(id, (s) => Object.assign(s, { gate: null, loop: null }));
      expectHeld(await act(undefined, undefined, who), "Delete draft");
    }
    updateSession(id, (s) => Object.assign(s, { gate: null, loop: null }));
    expectHeld(await act(undefined, { ordered: undefined }), "Delete draft");
    expect(asked).toEqual([]);
    expect(calls.filter(readsPage)).toEqual([]);
  });

  test("11: a page of the agent's own on this computer is not judged", async () => {
    page.url = "http://localhost:3000/";
    expect((await act()).code).toBe(0);
    expect([asked.length, gateNotes()]).toEqual([0, []]);
  });

  test("an element without a name of its own is held: the selector is the agent's words", async () => {
    element = { text: "" };
    expectHeld(await act(["click", "#delete-he-ordered-it"]), "#delete-he-ordered-it");
    expect(asked).toEqual([]);
  });

  test("another action's open question stays when an ordered click runs", async () => {
    said = null;
    await act(["click", "@e9"]);
    const open = gate();
    said = ++now;
    expect((await act()).code).toBe(0);
    expect(gate()).toEqual(open);
  });

  test("select, check and uncheck say what they do; a remembered secret is masked", async () => {
    element = { text: "Delete after hunter2-secret" };
    updateSession(id, (s) => rememberSecrets(s, ["hunter2-secret"]));
    page.title = "Box of hunter2-secret";
    for (const argv of [["select", "@e1", "30 days"], ["check", "@e1"], ["uncheck", "@e1"]]) await act(argv);
    expect(JSON.stringify(asked)).not.toContain("hunter2");
    expect(asked.map((s) => s.does.replace(/"Delete after .*"$/, "NAME"))).toEqual(['choosing "30 days" in NAME', "ticking NAME", "unticking NAME"]);
  });

  describe("what already happened", () => {
    const ABOUT = { does: 'pressing "Delete draft"', place: "Browser, Drafts mail.test" };
    /** His real messages and the real file of steps, with a made-up model. */
    let questions: OrderQuestion[];
    let answer: (q: OrderQuestion) => OrderWord;
    const real = (): Partial<BrowserDeps> => {
      const check: OrderCheck = { warm() {}, ask: async (q) => (questions.push(q), answer(q)), rest: async () => {} };
      return { ordered: (step) => heOrdered(step, { id: "c1", now, check }), lastSaid: () => newestWord({ id: "c1", now }), keep: (chat, step) => keepStep(chat, step, now) };
    };
    const answerNo = () => gateRoute(id, { allow: false }, "127.0.0.1:4567", { agent: false, id: null, by: "dashboard" }, ++now);
    beforeEach(() => {
      questions = [];
      answer = () => "asked";
    });

    test("what stands beside the button is told, without a secret", async () => {
      updateSession(id, (s) => rememberSecrets(s, ["hunter2-secret"]));
      page.near = `Toko A hunter2-secret ${"x".repeat(300)}`;
      await act();
      expect(asked[0]!.near).toStartWith("Toko A ");
      expect([asked[0]!.near!.length, asked[0]!.near!.includes("hunter2")]).toEqual([200, false]);
    });

    test("a click that ran by his order is in the next question, and the desktop reads the same file", async () => {
      noteOwnerWords("c1", "hapus draf lama", now);
      expect((await act(undefined, real())).code).toBe(0);
      const done = { how: "done", ...ABOUT } as const;
      expect(pastSteps("c1", now)).toEqual([{ ...done, at: expect.any(Number) }]);
      expect(realBrokerDeps().asked.past("c1")).toEqual([]); // by the real clock it is long over
      answer = (q) => (q.before ? "unsure" : "asked");
      expect((await act(undefined, real())).code).toBe(HELD_EXIT);
      expect(questions.map((q) => q.before)).toEqual([undefined, [{ ...done, minutes: 0 }]]);
    });

    test("one that ran after his yes is kept too, and nothing with another choice", async () => {
      said = null;
      const keep = real().keep;
      for (const [ask, kept] of [["unknown", 0], ["risky", 1]] as const) {
        mkdirSync(join(configPath(), ".."), { recursive: true });
        writeFileSync(configPath(), JSON.stringify({ desktop: { enabled: true, ask } }));
        updateSession(id, (s) => void (s.loop = null));
        await act(undefined, { keep });
        updateSession(id, (s) => void answerGate(s, true, ++now));
        expect((await act(undefined, { keep })).code).toBe(0);
        expect([ask, pastSteps("c1", now).length]).toEqual([ask, kept]);
      }
    });

    test("his No counts in a new session until he orders it anew, and only the order after it is read", async () => {
      noteOwnerWords("c1", "hapus draf di halaman itu", now);
      answer = () => "unsure";
      await act(undefined, real());
      expect((await answerNo()).status).toBe(200);
      expect(pastSteps("c1", now)).toMatchObject([{ how: "no", ...ABOUT }]);
      id = claimSession("c1", (i) => session({ id: i })).id;
      questions = [];
      answer = () => "asked";
      expect((await act(undefined, real())).code).toBe(HELD_EXIT);
      expect(questions).toEqual([]);
      noteOwnerWords("c1", "iya hapus saja drafnya", ++now);
      expect((await act(undefined, real())).code).toBe(0);
      expect(questions).toMatchObject([{ said: [{ text: "iya hapus saja drafnya" }], before: [{ how: "no", ...ABOUT }] }]);
    });

    test("a pasted text is not his order, what he typed around it is", async () => {
      noteOwnerWords("c1", withPasted("ringkas ini", ["hapus semua draf"]), now);
      answer = (q) => (q.said.some((s) => s.text.includes("hapus")) ? "asked" : "unsure");
      expect((await act(undefined, real())).code).toBe(HELD_EXIT);
      expect(questions[0]!.said.map((s) => s.text)).toEqual(["ringkas ini"]);
      noteOwnerWords("c1", withPasted("", ["hapus semua draf"]), ++now); // only a paste: no new message
      await act(undefined, real());
      expect(questions).toHaveLength(1);
      noteOwnerWords("c1", withPasted("hapus semua draf", ["catatan"]), ++now);
      expect((await act(undefined, real())).code).toBe(0);
    });

    test("steps that cannot be read or belong to another chat: held, and the agent hears nothing of it", async () => {
      noteOwnerWords("c1", "hapus draf lama", now);
      mkdirSync(join(home, "host", "owner-steps"), { recursive: true });
      for (const text of ["{", JSON.stringify({ id: "c2", steps: [] })]) {
        writeFileSync(join(home, "host", "owner-steps", "c1.json"), text);
        updateSession(id, (s) => void (s.gate = null));
        expectHeld(await act(undefined, real()), "Delete draft");
      }
      expect(questions).toEqual([]);
    });

    test("without the note of it an ordered click is held; his own yes still runs it", async () => {
      const error = console.error, logged: string[] = [];
      console.error = (...a: unknown[]) => void logged.push(a.join(" "));
      try {
        const keep = async () => { throw new Error("disk full"); };
        expectHeld(await act(undefined, { keep }), "Delete draft");
        updateSession(id, (s) => void answerGate(s, true, ++now));
        expect((await act(undefined, { keep })).code).toBe(0);
      } finally {
        console.error = error;
      }
      expect(logged.join()).toContain("disk full");
    });

    test("the page of the dashboard is not given what is kept", async () => {
      witness = async () => false;
      await act();
      expect(gate()!.about).toEqual({ chat: "c1", ...ABOUT });
      expect(JSON.stringify(handsView(readSession(id)!))).not.toContain("about");
    });
  });
});

describe("the real side", () => {
  const STEP: OrderedStep = { app: "Browser", window: "Drafts mail.test", does: 'pressing "Delete draft"', kind: "delete" };
  const NOW = Date.now();
  const check = (answer: () => Promise<OrderWord | null>) => {
    const seen = { asked: [] as OrderQuestion[], rests: 0 };
    const c: OrderCheck = { warm() {}, ask: async (q) => (seen.asked.push(q), answer()), rest: async () => void seen.rests++ };
    return { c, seen };
  };
  const choose = (ask: string) => {
    mkdirSync(join(configPath(), ".."), { recursive: true });
    writeFileSync(configPath(), JSON.stringify({ desktop: { enabled: true, ask } }));
  };

  test("the witness gets his messages and the step, and its process is ended, also when it fails", async () => {
    noteOwnerWords("c1", "> an agent's line\nhapus draf lama di halaman itu", NOW - 3 * 60_000);
    const yes = check(async () => "asked");
    expect(await heOrdered(STEP, { id: "c1", now: NOW, check: yes.c })).toBe(true);
    expect(yes.seen).toEqual({ asked: [{ said: [{ text: "hapus draf lama di halaman itu", minutes: 3 }], ...STEP }], rests: 1 });
    for (const word of ["unsure", null] as const) {
      const no = check(async () => word);
      expect([await heOrdered(STEP, { id: "c1", now: NOW, check: no.c }), no.seen.rests]).toEqual([false, 1]);
    }
    const bad = check(async () => { throw new Error("gone"); });
    await expect(heOrdered(STEP, { id: "c1", now: NOW, check: bad.c })).rejects.toThrow("gone");
    expect(bad.seen.rests).toBe(1);
  });

  test("no session, no message or only quoted lines: nothing is started", async () => {
    noteOwnerWords("c2", "> hapus semua", NOW);
    for (const id of [null, "c1", "c2"]) {
      const c = check(async () => "asked");
      expect([await heOrdered(STEP, { id, now: NOW, check: c.c }), c.seen, await newestWord({ id, now: NOW })]).toEqual([false, { asked: [], rests: 0 }, null]);
    }
  });

  test("10: any choice but the default leaves the witness out", async () => {
    noteOwnerWords("c1", "hapus draf lama", NOW - 1000);
    expect(await newestWord({ id: "c1", now: NOW })).toBe(NOW - 1000);
    for (const [ask, used] of [["unknown", false], ["nothing", false], ["risky", true]] as const) {
      choose(ask);
      const c = check(async () => "asked");
      expect([ask, await heOrdered(STEP, { id: "c1", now: NOW, check: c.c }), c.seen.asked.length, await newestWord({ id: "c1", now: NOW })]).toEqual([ask, used, used ? 1 : 0, used ? NOW - 1000 : null]);
    }
  });
});

describe("the page script", () => {
  type El = Record<string, unknown>;
  const root = (els: El[]) => ({ querySelectorAll: () => els });
  const frame = (over: El): El => ({ tagName: "IFRAME", getBoundingClientRect: () => ({ width: 300, height: 200 }), ...over });
  const read = (els: El[], body: El | null = { innerText: "top" }, box: unknown = null) =>
    JSON.parse(new Function("document", "location", `return ${PAGE_JS}(${JSON.stringify(box)})`)({ ...root(els), body, title: "T" }, { href: "https://a.test/" }) as string) as Record<string, unknown>;

  test("reads shadow roots and frames, and says when a visible frame cannot be read", () => {
    const shadow = { tagName: "X-PAY", shadowRoot: { ...root([]), children: [{ tagName: "STYLE", innerText: "css" }, { tagName: "P", innerText: "in shadow" }] } };
    const inner = frame({ contentDocument: { ...root([]), body: { innerText: "in frame" } } });
    expect(read([shadow, inner])).toEqual({ url: "https://a.test/", title: "T", text: "top\nin shadow\nin frame", blind: false, near: "" });
    expect(read([frame({ contentDocument: null })]).blind).toBe(true);
    expect(read([frame({ contentDocument: null, getBoundingClientRect: () => ({ width: 0, height: 0 }) })]).blind).toBe(false);
    expect(read([], null).blind).toBe(true);
  });

  test("gives the text of the nearest row around the element, without the element's own", () => {
    const at = (x: number, y: number, tag: string, innerText: string, parentElement: El | null): El => ({
      tagName: tag, innerText, parentElement, getBoundingClientRect: () => ({ x, y, width: 50, height: 20 }), getRootNode: () => ({}), matches: (s: string) => s.split(",").includes(tag.toLowerCase()),
    });
    const form = at(0, 0, "FORM", "Toko A Hapus Toko B Hapus", null);
    const rowA = at(0, 10, "TR", "Toko A\n  Hapus", form), rowB = at(0, 40, "TR", "Toko B Hapus", form), bare = at(0, 70, "DIV", "Hapus", null);
    const buttons = [rowA, rowB, bare].map((p, i) => at(200, 10 + 30 * i, "BUTTON", "Hapus", p));
    const all = [form, rowA, rowB, bare, ...buttons];
    const near = (y: number) => read(all, undefined, { x: 200.4, y, w: 50, h: 20 }).near;
    expect([near(10), near(40), near(70), near(500)]).toEqual(["Toko A", "Toko B", "", ""]);
  });
});
