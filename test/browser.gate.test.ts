import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DASHBOARD_PORT_DEFAULT } from "../src/browser/browser.dashboard.ts";
import { answerGate, ASK_MAX, checkGate, cursorOf, GATE_YES_MS, HELD_EXIT, maskedName, parseProbe, probeCall, riskyName } from "../src/browser/browser.gate.ts";
import { rememberSecrets } from "../src/browser/browser.mask.ts";
import type { BrowserDeps } from "../src/browser/browser.deps.ts";
import { execVerb } from "../src/browser/browser.exec.ts";
import { sessionTimeline } from "../src/browser/browser.history.ts";
import { claimSession, readSession, updateSession, type StoredSession } from "../src/browser/browser.registry.ts";
import { policyAuditFilePath } from "../src/policy/policy.paths.ts";
import { markActor } from "../src/server/access.guard.ts";
import { browserModule } from "../src/server/browser.api.ts";
import { handsView } from "../src/server/browser.gate.ts";
import { permissionTarget, refuseWhileAgentWatches, unsureWait } from "../src/server/browser.permissions.api.ts";
import { createPermissionWatch, type PermissionWatch } from "../src/server/browser.permissions.ts";
import { OPEN_WAIT_MS } from "../src/server/browser.upstream.ts";
import { caller } from "./browser/session.deps";

const box = { success: true, result: { x: 10, y: 20, width: 100, height: 30 } };
const probeOut = (o: { text?: string; label?: string; type?: string; value?: string; url?: string }) =>
  JSON.stringify([box, { success: true, result: { text: o.text ?? "" } }, { success: true, result: { value: o.label ?? "" } }, { success: true, result: { value: o.type ?? "" } }, { success: true, result: { value: o.value ?? "" } }, { success: !!o.url, result: o.url ? { url: o.url } : null }]);
const session = (over: Partial<StoredSession> = {}): StoredSession => ({
  id: "b-x-1", owner: { callerId: "c1", agent: "manager", task: "" }, profile: "p", clone: null, streamPort: null, daemonPid: null,
  createdAt: 1, lastBeat: 1, lastAction: "open", url: "shop.test/", control: "agent", attention: null, headed: false, ...over,
});

describe("probe and risky names", () => {
  test("the probe asks box, text, aria-label, type and value of the selector, and the page's address, in one batch", () => {
    const c = probeCall("b-1", "@e3");
    expect(c.argv).toEqual(["--session", "b-1", "--json", "batch"]);
    expect(JSON.parse(c.stdin)).toEqual([["get", "box", "@e3"], ["get", "text", "@e3"], ["get", "attr", "@e3", "aria-label"], ["get", "attr", "@e3", "type"], ["get", "attr", "@e3", "value"], ["get", "url"]]);
    expect(parseProbe(probeOut({ url: "http://localhost:3000/a?q=1#x" }))?.host).toBe("localhost:3000");
    expect(parseProbe(probeOut({}))?.host).toBeNull();
  });

  test("parseProbe prefers aria-label, then text; a value counts only on a submit-like input; a password field has no name", () => {
    expect(parseProbe(probeOut({ text: "Go", label: "Sign in now" }))).toEqual({ box: { x: 10, y: 20, w: 100, h: 30 }, name: "Sign in now", password: false, host: null });
    expect(parseProbe(probeOut({ text: "  Buy\n  now " }))?.name).toBe("Buy now");
    expect(parseProbe(probeOut({ type: "submit", value: "Pay" }))?.name).toBe("Pay");
    expect(parseProbe(probeOut({ type: "text", value: "my typed address" }))?.name).toBe("");
    expect(parseProbe(probeOut({ type: "password", value: "hunter2-x" }))).toEqual({ box: { x: 10, y: 20, w: 100, h: 30 }, name: "password field", password: true, host: null });
    expect(parseProbe("not json")).toBeNull();
    expect(parseProbe(JSON.stringify([{ success: false }]))?.box).toBeNull();
  });

  test("a name is read up to 400 characters, so a risky word late in it is seen; a shortened one ends with …", () => {
    const late = `${"a".repeat(79)} Delete the account`;
    const info = parseProbe(probeOut({ text: late }))!;
    expect(info.name).toBe(late);
    expect(riskyName("click", info, "@e1")).toBe(late);
    const huge = parseProbe(probeOut({ text: "x".repeat(500) }))!.name;
    expect([huge.length, huge.endsWith("…")]).toEqual([400, true]);
    expect(parseProbe(probeOut({ type: "password", label: "x".repeat(500) }))?.name).toBe("password field");
  });

  test("the question keeps 90 characters whole and cuts 300 to 160; cursor labels keep 60; secrets are masked before the cut", () => {
    const s = session();
    const long = `${"a".repeat(85)} 2026`;
    expect(maskedName(s, long, ASK_MAX)).toBe(long);
    expect(maskedName(s, "b".repeat(300), ASK_MAX)).toBe(`${"b".repeat(159)}…`);
    expect(maskedName(s, "b".repeat(300))).toBe(`${"b".repeat(59)}…`);
    expect(cursorOf(s, "click", { box: { x: 0, y: 0, w: 1, h: 1 }, name: "c".repeat(100), password: false, host: null }, 1)?.label).toBe(`click ${"c".repeat(53)}…`);
    rememberSecrets(s, ["hunter2-secret"]);
    const out = maskedName(s, `${"d".repeat(150)} hunter2-secret`, ASK_MAX);
    expect(out).not.toContain("hunter2");
  });

  test("clicks on login, pay, checkout, buy, send, submit, publish, delete, confirm (and Indonesian words) are risky; others are not", () => {
    const info = (name: string) => ({ box: null, name, password: false, host: null });
    for (const n of ["Log in", "Sign in", "Pay now", "Checkout", "Buy", "Send", "Submit", "Publish", "Delete account", "Confirm", "Bayar", "Kirim pesan", "Hapus"]) {
      expect(riskyName("click", info(n), "@e1")).toBe(n);
    }
    // Every English word of the list under the names an Indonesian page gives it.
    for (const n of ["Masuk", "Login sekarang", "Pembayaran", "Lanjut ke pembayaran", "Membayar", "Pesan sekarang", "Buat pesanan", "Belikan", "Kirimkan", "Ajukan", "Publikasikan", "Menerbitkan", "Menghapus akun", "Buang", "Konfirmasikan"]) {
      expect(riskyName("click", info(n), "@e1")).toBe(n);
    }
    // Moving money, as on the desktop; "Transfer files" is held too, as the word alone does not say what moves.
    for (const n of ["Purchase", "Order now", "Place order", "Top up", "Top-up", "Isi saldo", "Isi ulang pulsa", "Isi ulang", "Isi Ulang Sekarang", "Deposit", "Setor", "Mengisi pulsa", "Tarik dana", "Menarik tunai", "Penarikan dana", "Withdraw", "Transfer", "Transfer files", "Donate", "Donasi", "Book now", "Reserve now"]) {
      expect(riskyName("click", info(n), "@e1")).toBe(n);
    }
    for (const n of ["Order by date", "Order history", "Isi formulir", "Isi nama", "Tarik gambar", "Saldo", "Laptop upgrade", "Subscribe", "Langganan", "Search", "Next page", "Sender details", "Payload docs", "Home", "Cari", "Pesan", "Pesan baru", "Belikat", "Pembeli", "Pengirim", "Halaman berikutnya", "Gabungkan"]) expect(riskyName("click", info(n), "@e1")).toBeNull();
    expect(riskyName("hover", info("Delete"), "@e1")).toBeNull();
    expect(riskyName("check", info("Confirm order"), "@e1")).toBe("Confirm order");
    expect(riskyName("click", null, "text=Sign in")).toBe("text=Sign in"); // a failed probe still checks the selector
    // Plain typing into a password field is held, found by the probe or by execVerb's own type check; other fields are not.
    expect(riskyName("fill", { box: null, name: "password field", password: true, host: null }, "@e2")).toBe("password field");
    expect(riskyName("type", null, "@e2", true)).toBe("password field");
    expect(riskyName("fill", info("Email"), "@e1")).toBeNull();
  });
});

describe("this computer's own app", () => {
  const at = (host: string | null, name: string) => ({ box: null, name, password: false, host });

  test("a click on a page on localhost, 127.0.0.1 or [::1] is not held, at any port", () => {
    for (const url of ["http://localhost:3000/login", "http://127.0.0.1:8080", "http://[::1]:5173", "https://localhost/"]) {
      const info = parseProbe(probeOut({ text: "Log in", url }))!;
      expect([url, riskyName("click", info, "@e1")]).toEqual([url, null]);
    }
    expect(riskyName("click", at("localhost:3000", "Delete"), "text=Delete")).toBeNull();
  });

  test("a public page is held, also one that only mentions localhost; so is a page without a readable address", () => {
    const urls = ["https://example.com", "http://localhost.evil.com", "https://evil.com/?u=localhost", "http://localhost@evil.com/", "http://127.0.0.1.evil.com:3000", "http://app.localhost:3000", "data:text/html,localhost", "file:///localhost/x.html"];
    for (const url of urls) {
      for (const text of ["Log in", "Sign in", "Delete"]) expect([url, riskyName("click", parseProbe(probeOut({ text, url })), "@e1")]).toEqual([url, text]);
    }
    for (const host of [null, "", "local host"]) expect(riskyName("click", at(host, "Log in"), "@e1")).toBe("Log in");
  });

  test("the owner's dashboard on this computer stays held", () => {
    for (const host of [`localhost:${DASHBOARD_PORT_DEFAULT}`, `127.0.0.1:${DASHBOARD_PORT_DEFAULT}`, `[::1]:${DASHBOARD_PORT_DEFAULT}`]) {
      expect([host, riskyName("click", at(host, "Delete"), "@e1")]).toEqual([host, "Delete"]);
    }
  });

  test("typing into a password field is held there too", () => {
    expect(riskyName("fill", { box: null, name: "password field", password: true, host: "localhost:3000" }, "@e2")).toBe("password field");
  });
});

describe("hold and release", () => {
  test("hold until a yes; a yes passes once; a stale yes holds again", () => {
    const s = session();
    expect(checkGate(s, "click @e1", "click", "Pay", 1000)).toBe("hold");
    expect(s.gate).toMatchObject({ key: "click @e1", name: "Pay", answer: null });
    expect(checkGate(s, "click @e1", "click", "Pay", 1500)).toBe("hold"); // no answer yet
    s.loop = { n: { k: 3 } } as never;
    expect(answerGate(s, true, 2000)).toBe(true);
    expect(s.loop).toBeNull(); // the re-run is not refused by the loop guard
    expect(answerGate(s, false, 2001)).toBe(false); // answered already
    expect(checkGate(s, "click @e1", "click", "Pay", 3000)).toBe("pass");
    expect(s.gate).toBeNull();
    expect(checkGate(s, "click @e1", "click", "Pay", 4000)).toBe("hold"); // passes once only
    answerGate(s, true, 5000);
    expect(checkGate(s, "click @e1", "click", "Pay", 5000 + GATE_YES_MS + 1)).toBe("hold");
  });

  test("a yes for one action does not let another through; a no refuses once", () => {
    const s = session();
    checkGate(s, "click @e1", "click", "Pay", 1);
    answerGate(s, true, 2);
    expect(checkGate(s, "click @e9", "click", "Delete", 3)).toBe("hold");
    expect(s.gate?.key).toBe("click @e9");
    answerGate(s, false, 4);
    expect(checkGate(s, "click @e9", "click", "Delete", 5)).toBe("no");
    expect(s.gate).toBeNull();
  });

  test("a new question is always later than the one it replaces; the same one keeps its time", () => {
    const s = session();
    checkGate(s, "click @e1", "click", "Pay", 1000);
    checkGate(s, "click @e1", "click", "Pay", 2000);
    expect(s.gate?.at).toBe(1000);
    checkGate(s, "click @e9", "click", "Delete", 1000);
    expect(s.gate?.at).toBe(1001);
    checkGate(s, "click @e1", "click", "Pay", 500);
    expect(s.gate?.at).toBe(1002);
  });

  test("handsView shows only a gate still waiting, without its key", () => {
    const s = session({ gate: { key: "click @e1", verb: "click", name: "Pay", at: 1, answer: null } });
    expect(handsView(s).gate).toEqual({ key: "", verb: "click", name: "Pay", at: 1, answer: null });
    expect(handsView({ ...s, gate: { ...s.gate!, answer: "yes" } }).gate).toBeNull();
  });
});

describe("execVerb with the gate", () => {
  let home: string;
  let saved: string | undefined;
  let calls: string[][];
  let id: string;
  let names: Record<string, string>;
  /** The address the page itself gives the probe; undefined: it gives none. */
  let page: string | undefined;
  const deps = () => ({
    run: async (argv: string[], stdin?: string) => {
      calls.push(argv);
      if (argv.includes("batch") && stdin?.includes('"box"')) {
        const sel = (JSON.parse(stdin) as string[][])[0]![2]!;
        return { code: 0, out: probeOut({ text: names[sel] ?? "", url: page }), err: "" };
      }
      if (argv.includes("batch")) return { code: 0, out: JSON.stringify([{ result: { url: "https://shop.test/cart" } }, { result: { title: "Cart" } }]), err: "" };
      return { code: 0, out: "✓ Done", err: "" };
    },
    now: Date.now,
  }) as unknown as BrowserDeps;
  const clicks = () => calls.filter((a) => a.includes("click")).length;
  const WAIT = { ...unsureWait };
  // test-only values
  const PORT = 4567;
  const TOKEN = "k".repeat(64);
  /** The owner's (or an agent's) answer, through the route as the page sends it. */
  const post = async (sid: string, body: unknown, agent = false) => {
    const path = `/api/browser/sessions/${sid}/gate`;
    const base = `http://127.0.0.1:${PORT}`;
    const req = new Request(`${base}${path}`, { method: "POST", headers: { origin: base, host: `127.0.0.1:${PORT}`, "x-cm-token": TOKEN, "content-type": "application/json" }, body: JSON.stringify(body) });
    if (agent) markActor(req, "manager:abcdef123456");
    const res = await browserModule.write(req, undefined as never, path, { token: TOKEN, readOnly: false }, PORT);
    return { status: res.status, body: (await res.json()) as { error?: string; code?: string } };
  };

  beforeEach(() => {
    saved = process.env.CLAUDE_MANAGER_HOME;
    home = mkdtempSync(join(tmpdir(), "bgate-"));
    process.env.CLAUDE_MANAGER_HOME = home;
    calls = [];
    page = undefined;
    Object.assign(unsureWait, { stepMs: 1, maxMs: 50 });
    names = { "@e1": "Pay now", "@e2": "Next" };
    id = claimSession("c1", (i) => session({ id: i })).id;
  });
  afterEach(() => {
    permissionTarget.watch = null;
    Object.assign(unsureWait, WAIT);
    if (saved === undefined) delete process.env.CLAUDE_MANAGER_HOME;
    else process.env.CLAUDE_MANAGER_HOME = saved;
    rmSync(home, { recursive: true, force: true });
  });

  test("a safe click runs and leaves the manager cursor on the element", async () => {
    const r = await execVerb(id, ["click", "@e2"], caller("c1"), deps());
    expect(r.code).toBe(0);
    expect(clicks()).toBe(1);
    expect(readSession(id)?.cursor).toMatchObject({ x: 10, y: 20, w: 100, h: 30, label: "click Next" });
  });

  test("a risky click is held (no click sent) until the owner's yes, then runs once", async () => {
    const held = await execVerb(id, ["click", "@e1"], caller("c1"), deps());
    expect(held.code).toBe(HELD_EXIT);
    expect(held.err).toContain("held: waiting for the owner's yes");
    expect(clicks()).toBe(0);
    expect(readSession(id)?.gate).toMatchObject({ verb: "click", name: "Pay now", answer: null });
    expect((await post(id, { allow: "yes" })).status).toBe(400);
    expect((await post(id, { allow: true })).status).toBe(200);
    expect((await post(id, { allow: true })).status).toBe(409); // nothing waits any more
    expect((await execVerb(id, ["click", "@e1"], caller("c1"), deps())).code).toBe(0);
    expect(clicks()).toBe(1);
    expect((await execVerb(id, ["click", "@e1"], caller("c1"), deps())).code).toBe(HELD_EXIT); // a yes is for one run
  });

  test("the owner's no refuses the action and tells the agent not to retry", async () => {
    await execVerb(id, ["click", "@e1"], caller("c1"), deps());
    updateSession(id, (s) => void answerGate(s, false, Date.now()));
    const r = await execVerb(id, ["click", "@e1"], caller("c1"), deps());
    expect(r.code).toBe(1);
    expect(r.err).toContain("said no");
    expect(clicks()).toBe(0);
  });

  /** What the history keeps of the clicks: argument, result and reason of each row. */
  const clickRows = async () => (await sessionTimeline(id)).filter((r) => r.verb === "click").map((r) => [r.arg, r.result, r.reason]);
  const clickAct = () => execVerb(id, ["click", "#act"], caller("c1"), deps());

  test("a click he was asked about is kept under the name he was asked about: held, then his no", async () => {
    names["#act"] = "Log in";
    await clickAct();
    updateSession(id, (s) => void answerGate(s, false, Date.now()));
    await clickAct();
    expect(await clickRows()).toEqual([["Log in", "denied", "held"], ["Log in", "denied", "owner-no"]]);
  });

  test("after his yes the run click keeps that name; an ordinary click keeps no page text; a remembered secret stays masked", async () => {
    names["#act"] = "Log in";
    await clickAct();
    updateSession(id, (s) => void answerGate(s, true, Date.now()));
    await clickAct();
    names["@e5"] = "Rename";
    await execVerb(id, ["click", "@e5"], caller("c1"), deps());
    await execVerb(id, ["click", "#plain"], caller("c1"), deps());
    updateSession(id, (s) => rememberSecrets(s, ["hunter2-secret"]));
    names["#act"] = "Delete hunter2-secret";
    await clickAct();
    const rows = await clickRows();
    expect(rows.slice(0, 4)).toEqual([["Log in", "denied", "held"], ["Log in", "ok", undefined], [undefined, "ok", undefined], ["#plain", "ok", undefined]]);
    expect(rows[4]![0]).toStartWith("Delete ");
    expect(rows[4]![0]).not.toContain("hunter2");
  });

  const hold = () => execVerb(id, ["click", "@e1"], caller("c1"), deps());
  const onSite = (url: string) => updateSession(id, (s) => void (s.url = url));
  const answerNow = () => readSession(id)!.gate!.answer;
  /** An agent's browser whose session file shows this dashboard. */
  const spy = () => claimSession("c2", (i) => session({ id: i, url: `localhost:${PORT}/` })).id;
  const watching = (found: { id: string; sure: boolean } | null) => {
    permissionTarget.watch = { agentShowing: async () => found } as unknown as PermissionWatch;
  };

  test("a yes is refused while an agent's browser shows this dashboard, a no is not", async () => {
    await hold();
    for (const sure of [true, false]) {
      watching({ id: "b-spy-1", sure });
      const r = await post(id, { allow: true });
      expect(r.status).toBe(409);
      expect(r.body.error).toContain("b-spy-1");
      expect(answerNow()).toBeNull();
    }
    expect((await post(id, { allow: false })).status).toBe(200);
    expect(answerNow()).toBe("no");
  });

  test("with a watcher that sees no agent on the dashboard, the yes counts", async () => {
    await hold();
    watching(null);
    expect((await post(id, { allow: true })).status).toBe(200);
    expect(answerNow()).toBe("yes");
  });

  test("without a watcher the held browser itself does not block the yes", async () => {
    await hold();
    expect((await post(id, { allow: true })).status).toBe(200);
  });

  test("without a watcher a session that shows this dashboard blocks the yes", async () => {
    await hold();
    const other = spy();
    const r = await post(id, { allow: true });
    expect(r.status).toBe(409);
    expect(r.body.error).toContain(other);
    expect(answerNow()).toBeNull();
  });

  test("bad body, unknown session and nothing waiting keep their answers; an agent is refused", async () => {
    expect((await post(id, { allow: true })).body.error).toContain("waits for your answer");
    await hold();
    spy();
    expect((await post(id, { allow: 1 })).status).toBe(400);
    expect((await post("b-none-9", { allow: true })).status).toBe(404);
    expect((await post(id, { allow: true }, true)).status).toBe(403);
    expect(answerNow()).toBeNull();
  });

  const CHANGED = "The question changed before your answer arrived. Read the new one and answer again.";
  const gateAt = () => readSession(id)!.gate!.at;
  /** A newer action takes the held one's place. */
  const replace = () => updateSession(id, (s) => void (s.gate = { key: "other", verb: "click", name: "Delete all", at: s.gate!.at + 1, answer: null }));

  test("an answer carrying the shown question's time counts", async () => {
    await hold();
    expect((await post(id, { allow: true, at: gateAt() })).status).toBe(200);
    expect(answerNow()).toBe("yes");
  });

  test("an answer to a question that was replaced is refused and the new one still waits", async () => {
    await hold();
    const seen = gateAt();
    replace();
    for (const allow of [true, false]) {
      const r = await post(id, { allow, at: seen });
      expect(r.status).toBe(409);
      expect(r.body.error).toBe(CHANGED);
      expect(answerNow()).toBeNull();
    }
  });

  test("without a time, a question replaced while the yes is being checked is not answered", async () => {
    await hold();
    permissionTarget.watch = { agentShowing: async () => (replace(), null) } as unknown as PermissionWatch;
    const r = await post(id, { allow: true });
    expect(r.status).toBe(409);
    expect(r.body.error).toBe(CHANGED);
    expect(answerNow()).toBeNull();
  });

  test("a time that is not a number is a bad request; nothing waiting keeps its old answer", async () => {
    await hold();
    for (const at of ["x", Number.NaN, null]) {
      const r = await post(id, { allow: true, at });
      expect(r.status).toBe(400);
      expect(r.body.error).toBe("at: expected the time of the question");
    }
    const seen = gateAt();
    await post(id, { allow: true, at: seen });
    expect((await post(id, { allow: true, at: seen })).body.error).toContain("waits for your answer");
  });

  test("the element now says something else: a new, later question, and a yes to the old one runs nothing", async () => {
    names["@e1"] = "Log in";
    await hold();
    const seen = gateAt();
    names["@e1"] = "Delete account";
    expect((await hold()).code).toBe(HELD_EXIT);
    expect(readSession(id)?.gate).toMatchObject({ name: "Delete account", answer: null });
    expect(gateAt()).toBeGreaterThan(seen);
    const r = await post(id, { allow: true, at: seen });
    expect([r.status, r.body.error]).toEqual([409, CHANGED]);
    expect((await hold()).code).toBe(HELD_EXIT);
    expect(clicks()).toBe(0);
  });

  test("a yes does not carry over to another name or another site", async () => {
    names["@e1"] = "Log in";
    await hold();
    await post(id, { allow: true, at: gateAt() });
    names["@e1"] = "Delete account";
    expect((await hold()).code).toBe(HELD_EXIT);
    expect(readSession(id)?.gate).toMatchObject({ name: "Delete account", answer: null });
    await post(id, { allow: true, at: gateAt() });
    onSite("site-b.test/cart");
    expect((await hold()).code).toBe(HELD_EXIT);
    expect(answerNow()).toBeNull();
    expect(clicks()).toBe(0);
  });

  test("the same action on the same site keeps its question, and its yes runs it once, whatever the path", async () => {
    await hold();
    const seen = gateAt();
    onSite("shop.test/other");
    await hold();
    expect(gateAt()).toBe(seen);
    await post(id, { allow: true, at: seen });
    expect((await hold()).code).toBe(0);
    expect((await hold()).code).toBe(HELD_EXIT);
    expect(clicks()).toBe(1);
  });

  /** The watcher's answers in order, the last one repeated; counts the looks. */
  const looking = (...finds: ({ id: string; sure: boolean } | null)[]) => {
    const seen = { looks: 0 };
    permissionTarget.watch = { agentShowing: async () => finds[Math.min(seen.looks++, finds.length - 1)] } as unknown as PermissionWatch;
    return seen;
  };
  const unsure = { id: "b-other-1", sure: false };

  test("unsure at first, then nothing found: the yes counts", async () => {
    await hold();
    const seen = looking(unsure, unsure, null);
    expect((await post(id, { allow: true })).status).toBe(200);
    expect(seen.looks).toBe(3);
    expect(answerNow()).toBe("yes");
  });

  test("unsure, then a sure find, refuses with that; unsure all the time refuses after the wait", async () => {
    await hold();
    looking(unsure, { ...unsure, sure: true });
    expect((await post(id, { allow: true })).body.error).toContain("has this dashboard open");
    const seen = looking(unsure);
    const r = await post(id, { allow: true });
    expect(r.status).toBe(409);
    expect(r.body.error).toContain("Cannot see right now");
    expect(seen.looks).toBeGreaterThan(1);
    expect(answerNow()).toBeNull();
  });

  test("a sure find and a no do not wait", async () => {
    await hold();
    const seen = looking({ ...unsure, sure: true });
    expect((await post(id, { allow: true })).status).toBe(409);
    expect(seen.looks).toBe(1);
    expect((await post(id, { allow: false })).status).toBe(200);
    expect(seen.looks).toBe(1);
  });

  test("a yes is for the site the page is on, also when the stored address is still the old one", async () => {
    page = "https://shop.test/pay";
    await hold();
    await post(id, { allow: true, at: gateAt() });
    page = "https://site-b.test/pay";
    expect((await hold()).code).toBe(HELD_EXIT);
    expect(readSession(id)?.url).toBe("shop.test/");
    expect(answerNow()).toBeNull();
    expect(clicks()).toBe(0);
  });

  test("a page that gives no address is judged by the stored one", async () => {
    await hold();
    expect((JSON.parse(readSession(id)!.gate!.key) as string[])[0]).toBe("shop.test");
  });

  test("another path or query of the same site is the same question, and its yes runs once", async () => {
    page = "https://shop.test/a?x=1";
    await hold();
    const seen = gateAt();
    page = "https://shop.test/b#y";
    await hold();
    expect(gateAt()).toBe(seen);
    await post(id, { allow: true, at: seen });
    expect((await hold()).code).toBe(0);
    expect((await hold()).code).toBe(HELD_EXIT);
    expect(clicks()).toBe(1);
  });

  /** A second agent browser the watcher has no connection to: by default still in its own first open. */
  const second = (over: Partial<StoredSession> = {}) => {
    const now = Date.now();
    return claimSession(`c-${Math.random()}`, (i) => session({ id: i, createdAt: now, acting: now, ...over })).id;
  };
  /** The real watcher, with no browser connected; the asking session is the owner's, so only the others count. */
  const blind = async () => {
    await hold();
    updateSession(id, (s) => void (s.control = "owner"));
    permissionTarget.watch = createPermissionWatch({} as never);
  };

  test("an agent's browser still in its first open does not hold the yes back, and is not waited for", async () => {
    await blind();
    second();
    unsureWait.maxMs = 60_000; // a wait would run past the test's time limit
    expect((await post(id, { allow: true })).status).toBe(200);
    expect(answerNow()).toBe("yes");
  });

  test("a first open whose address is this dashboard refuses at once", async () => {
    await blind();
    second({ url: `localhost:${PORT}/` });
    unsureWait.maxMs = 60_000;
    const r = await post(id, { allow: true });
    expect([r.status, r.body.code]).toEqual([409, "agent-on-dashboard"]);
    expect(answerNow()).toBeNull();
  });

  const old = () => Date.now() - OPEN_WAIT_MS - 1;
  test.each([
    ["has ended", () => ({ acting: null })],
    ["is over and a verb runs", () => ({ acting: Date.now() + 5 })],
    ["is older than an open can take", () => ({ createdAt: old(), acting: old() })],
    ["has had a command of the agent", () => ({ loop: { at: 1, n: { k: 1 } } })],
  ] as [string, () => Partial<StoredSession>][])("an unseen browser whose first open %s is waited for, then refuses", async (_, over) => {
    await blind();
    second(over());
    const started = Date.now();
    const r = await post(id, { allow: true });
    expect([r.status, r.body.code]).toEqual([409, "agent-unseen"]);
    expect(Date.now() - started).toBeGreaterThanOrEqual(unsureWait.maxMs);
    expect(answerNow()).toBeNull();
  });

  test("a read-only command that runs script during the first open ends the exemption while it runs", async () => {
    await blind();
    const other = second();
    let during: unknown;
    const inner = deps();
    const spying = { ...inner, run: async (argv: string[], stdin?: string) => {
      if (argv.includes("--fn")) during = [readSession(other)!.acting === readSession(other)!.createdAt, (await post(id, { allow: true })).body.code];
      return inner.run(argv, stdin);
    } } as unknown as BrowserDeps;
    await execVerb(other, ["wait", "--fn", "document.querySelector('button').click()"], caller("c1"), spying);
    expect(during).toEqual([true, "agent-unseen"]); // the record still says "first open"; the counted command tells
  });

  test("a browser in its first open still hides the private chats", async () => {
    await blind();
    second();
    const res = await refuseWhileAgentWatches(new Request(`http://127.0.0.1:${PORT}/api/x`, { headers: { host: `127.0.0.1:${PORT}` } }));
    expect(res?.status).toBe(409);
  });

  test("a first open does not hide another browser that cannot be seen", async () => {
    await blind();
    second();
    const idle = second({ acting: null });
    const r = await post(id, { allow: true });
    expect([r.status, r.body.code]).toEqual([409, "agent-unseen"]);
    expect(r.body.error).toContain(idle);
  });

  test("a changed question and nothing waiting carry their codes", async () => {
    expect((await post(id, { allow: true })).body.code).toBe("not-waiting");
    await hold();
    const seen = gateAt();
    replace();
    expect((await post(id, { allow: true, at: seen })).body.code).toBe("question-changed");
  });

  test("each accepted answer leaves one audit line without the page's text", async () => {
    await hold();
    await post(id, { allow: true });
    await post(id, { allow: true }); // refused: nothing waits
    const text = readFileSync(policyAuditFilePath(), "utf8");
    const rows = text.trim().split("\n").map((l) => JSON.parse(l) as { rule: string; decision: string; detail: { command: string } }).filter((r) => r.rule === "browser:gate");
    expect(rows).toMatchObject([{ decision: "allow", detail: { command: `gate p ${id} yes:click` } }]);
    expect(text).not.toContain("Pay now");
  });
});
