import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { answerGate, checkGate, GATE_YES_MS, HELD_EXIT, parseProbe, probeCall, riskyName } from "../src/browser/browser.gate.ts";
import type { BrowserDeps } from "../src/browser/browser.deps.ts";
import { execVerb } from "../src/browser/browser.exec.ts";
import { claimSession, readSession, updateSession, type StoredSession } from "../src/browser/browser.registry.ts";
import { gateRoute, handsView } from "../src/server/browser.gate.ts";
import { caller } from "./browser/session.deps";

const box = { success: true, result: { x: 10, y: 20, width: 100, height: 30 } };
const probeOut = (o: { text?: string; label?: string; type?: string; value?: string }) =>
  JSON.stringify([box, { success: true, result: { text: o.text ?? "" } }, { success: true, result: { value: o.label ?? "" } }, { success: true, result: { value: o.type ?? "" } }, { success: true, result: { value: o.value ?? "" } }]);
const session = (over: Partial<StoredSession> = {}): StoredSession => ({
  id: "b-x-1", owner: { callerId: "c1", agent: "manager", task: "" }, profile: "p", clone: null, streamPort: null, daemonPid: null,
  createdAt: 1, lastBeat: 1, lastAction: "open", url: "shop.test/", control: "agent", attention: null, headed: false, ...over,
});

describe("probe and risky names", () => {
  test("the probe asks box, text, aria-label, type and value of the selector in one batch", () => {
    const c = probeCall("b-1", "@e3");
    expect(c.argv).toEqual(["--session", "b-1", "--json", "batch"]);
    expect(JSON.parse(c.stdin)).toEqual([["get", "box", "@e3"], ["get", "text", "@e3"], ["get", "attr", "@e3", "aria-label"], ["get", "attr", "@e3", "type"], ["get", "attr", "@e3", "value"]]);
  });

  test("parseProbe prefers aria-label, then text; a value counts only on a submit-like input; a password field has no name", () => {
    expect(parseProbe(probeOut({ text: "Go", label: "Sign in now" }))).toEqual({ box: { x: 10, y: 20, w: 100, h: 30 }, name: "Sign in now", password: false });
    expect(parseProbe(probeOut({ text: "  Buy\n  now " }))?.name).toBe("Buy now");
    expect(parseProbe(probeOut({ type: "submit", value: "Pay" }))?.name).toBe("Pay");
    expect(parseProbe(probeOut({ type: "text", value: "my typed address" }))?.name).toBe("");
    expect(parseProbe(probeOut({ type: "password", value: "hunter2-x" }))).toEqual({ box: { x: 10, y: 20, w: 100, h: 30 }, name: "password field", password: true });
    expect(parseProbe("not json")).toBeNull();
    expect(parseProbe(JSON.stringify([{ success: false }]))?.box).toBeNull();
  });

  test("clicks on login, pay, checkout, buy, send, submit, publish, delete, confirm (and Indonesian words) are risky; others are not", () => {
    const info = (name: string) => ({ box: null, name, password: false });
    for (const n of ["Log in", "Sign in", "Pay now", "Checkout", "Buy", "Send", "Submit", "Publish", "Delete account", "Confirm", "Bayar", "Kirim pesan", "Hapus"]) {
      expect(riskyName("click", info(n), "@e1")).toBe(n);
    }
    // Every English word of the list under the names an Indonesian page gives it.
    for (const n of ["Masuk", "Login sekarang", "Pembayaran", "Lanjut ke pembayaran", "Membayar", "Pesan sekarang", "Buat pesanan", "Belikan", "Kirimkan", "Ajukan", "Publikasikan", "Menerbitkan", "Menghapus akun", "Buang", "Konfirmasikan"]) {
      expect(riskyName("click", info(n), "@e1")).toBe(n);
    }
    for (const n of ["Search", "Next page", "Sender details", "Payload docs", "Home", "Cari", "Pesan", "Pesan baru", "Belikat", "Pembeli", "Pengirim", "Halaman berikutnya", "Gabungkan"]) expect(riskyName("click", info(n), "@e1")).toBeNull();
    expect(riskyName("hover", info("Delete"), "@e1")).toBeNull();
    expect(riskyName("check", info("Confirm order"), "@e1")).toBe("Confirm order");
    expect(riskyName("click", null, "text=Sign in")).toBe("text=Sign in"); // a failed probe still checks the selector
    // Plain typing into a password field is held, found by the probe or by execVerb's own type check; other fields are not.
    expect(riskyName("fill", { box: null, name: "password field", password: true }, "@e2")).toBe("password field");
    expect(riskyName("type", null, "@e2", true)).toBe("password field");
    expect(riskyName("fill", { box: null, name: "Email", password: false }, "@e1")).toBeNull();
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
  const deps = () => ({
    run: async (argv: string[], stdin?: string) => {
      calls.push(argv);
      if (argv.includes("batch") && stdin?.includes('"box"')) {
        const sel = (JSON.parse(stdin) as string[][])[0]![2]!;
        return { code: 0, out: probeOut({ text: names[sel] ?? "" }), err: "" };
      }
      if (argv.includes("batch")) return { code: 0, out: JSON.stringify([{ result: { url: "https://shop.test/cart" } }, { result: { title: "Cart" } }]), err: "" };
      return { code: 0, out: "✓ Done", err: "" };
    },
    now: Date.now,
  }) as unknown as BrowserDeps;
  const clicks = () => calls.filter((a) => a.includes("click")).length;

  beforeEach(() => {
    saved = process.env.CLAUDE_MANAGER_HOME;
    home = mkdtempSync(join(tmpdir(), "bgate-"));
    process.env.CLAUDE_MANAGER_HOME = home;
    calls = [];
    names = { "@e1": "Pay now", "@e2": "Next" };
    id = claimSession("c1", (i) => session({ id: i })).id;
  });
  afterEach(() => {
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
    expect(gateRoute(id, { allow: "yes" }, Date.now()).status).toBe(400);
    const yes = gateRoute(id, { allow: true }, Date.now());
    expect(yes.status).toBe(200);
    expect(gateRoute(id, { allow: true }, Date.now()).status).toBe(409); // nothing waits any more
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
});
