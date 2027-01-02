import { describe, expect, test } from "bun:test";
import type { LedgerRow } from "../src/browser/browser.ledger.ts";
import { managerPersona } from "../src/web/lib/bot.persona.ts";
import { setCurrentLang } from "../src/lang/lang.ts";
import { browserStepSentence, failureText, outcomeLabel, placeLabel, PLACE_PATH_MAX, stepLabel } from "../src/web/lib/browser.labels.ts";
import { driverOf } from "../src/web/lib/browser.who.ts";

const step = (over: Partial<LedgerRow>): LedgerRow =>
  ({ ts: 1, session: "b-aaaa-1", agent: "manager", profile: "admin", target: "example.com", verb: "click", decision: "allow", result: "ok", ...over });

test("a click he had ordered himself reads so, in both languages; his answers read as before", () => {
  const gate = (reason: string, over: Partial<LedgerRow> = {}) => stepLabel(step({ verb: "gate", reason, ...over }));
  const no = { decision: "deny", result: "denied" } as const;
  try {
    setCurrentLang("en");
    expect([gate("ordered:click"), gate("yes:click"), gate("no:click", no)]).toEqual(["You had ordered it", "You answered Yes", "You answered No"]);
    setCurrentLang("id");
    expect(gate("ordered:click")).toBe("Sudah Anda perintahkan");
  } finally {
    setCurrentLang("en");
  }
});

describe("placeLabel", () => {
  test("this machine reads as This computer with its port and path", () => {
    expect(placeLabel("127.0.0.1:5895")).toBe("This computer (port 5895)");
    expect(placeLabel("127.0.0.1:5895/login")).toBe("This computer (port 5895)/login");
    expect(placeLabel("localhost:5895/")).toBe("This computer (port 5895)");
    expect(placeLabel("localhost")).toBe("This computer");
    expect(placeLabel("http://[::1]:3000/x?token=1")).toBe("This computer (port 3000)/x");
  });

  test("another place is its host plus a short path; no query, no scheme", () => {
    expect(placeLabel("example.com")).toBe("example.com");
    expect(placeLabel("https://Example.com/pay?card=1#top")).toBe("example.com/pay");
    expect(placeLabel("shop.test:8080/a")).toBe("shop.test:8080/a");
    const long = placeLabel(`example.com/${"a".repeat(60)}`);
    expect(long.startsWith("example.com/a")).toBe(true);
    expect(long.endsWith("…")).toBe(true);
    expect(long.length).toBe("example.com".length + PLACE_PATH_MAX);
  });

  test("a sign-in in the address is never shown, in any label", () => {
    // test-only: made-up sign-ins
    expect(placeLabel("https://test-user:test-pw@Example.com:8080/pay")).toBe("example.com:8080/pay");
    expect(placeLabel("test-user@example.com")).toBe("example.com");
    expect(placeLabel("test-user:p@ss@localhost:5895/login")).toBe("This computer (port 5895)/login");
    expect(placeLabel("https://test-user:p/w@example.com/pay")).toBe("example.com/pay");
    expect(placeLabel("https://test-user:p#w?x@example.com/pay")).toBe("example.com/pay");
    expect(placeLabel("https://example.com/@someone")).toBe("example.com/@someone");
    expect(placeLabel("https://example.com:8080/@someone")).toBe("example.com:8080/@someone");
    const shown = [
      stepLabel(step({ verb: "open", to: "https://test-user:test-pw@example.com/a" })),
      stepLabel(step({ verb: "wait", arg: "--url https://test-user:test-pw@example.com/done" })),
      stepLabel(step({ verb: "wait", arg: "--url **/test-user:test-pw@example.com/done" })),
      stepLabel(step({ verb: "wait", arg: "--text https://test-user:test-pw@example.com/done" })),
      stepLabel(step({ verb: "click", arg: "https://test-user:test-pw@example.com/done" })),
      stepLabel(step({ verb: "find", arg: "text https://test-user:test-pw@example.com/done" })),
      browserStepSentence({ rule: "browser:click", decision: "allow", detail: { command: "click admin b-aaaa-1", target: "https://test-user:test-pw@example.com/a" } } as never),
      browserStepSentence({ rule: "browser:open", decision: "deny", detail: { command: "open admin b-aaaa-1 no https://test-user:test-pw@example.com denied", target: "example.com" } } as never),
    ];
    for (const s of shown) {
      expect(s).toContain("example.com");
      expect(s).not.toMatch(/test-user|test-pw/);
    }
    expect(stepLabel(step({ verb: "click", arg: "mail me@example.com" }))).toBe("Clicked 'mail me@example.com'");
  });

  test("no target reads as empty", () => {
    expect(placeLabel("")).toBe("");
    expect(placeLabel(undefined)).toBe("");
  });
});

describe("stepLabel", () => {
  test("set and keyboard have words of their own in both languages", () => {
    const both = () => [stepLabel(step({ verb: "set" })), stepLabel(step({ verb: "keyboard" }))];
    expect(both()).toEqual(["Changed the browser's view settings", "Pressed a key"]);
    setCurrentLang("id");
    try {
      expect(both()).toEqual(["Mengatur tampilan browser", "Menekan tombol"]);
    } finally {
      setCurrentLang("en");
    }
  });
  test("open names the page after the step, else (old rows) the row's target", () => {
    expect(stepLabel(step({ verb: "open", target: "old.com/x", to: "example.com" }))).toBe("Opened example.com");
    expect(stepLabel(step({ verb: "open", target: "127.0.0.1:5895/login" }))).toBe("Opened This computer (port 5895)/login");
    expect(stepLabel(step({ verb: "goto", target: "" }))).toBe("Opened a page");
  });

  test("a timed-out wait says what it waited for and the limit", () => {
    expect(stepLabel(step({ verb: "wait", result: "error", reason: "timeout", arg: "--text Login", timeoutMs: 25_000 }))).toBe("Waited for text 'Login' — timed out after 25 s");
    expect(stepLabel(step({ verb: "wait", result: "error", reason: "timeout" }))).toBe("Waited — timed out");
    expect(stepLabel(step({ verb: "wait", arg: "#main" }))).toBe("Waited for '#main'");
    expect(stepLabel(step({ verb: "wait", arg: "2000" }))).toBe("Waited 2 s");
    expect(stepLabel(step({ verb: "wait", arg: "--url example.com/done" }))).toBe("Waited for the address example.com/done");
    expect(stepLabel(step({ verb: "wait", arg: "--load networkidle" }))).toBe("Waited for the page to load");
  });

  test("click, press and find quote their argument; without one (old rows, refs) the wording is generic", () => {
    expect(stepLabel(step({ arg: "Sign in" }))).toBe("Clicked 'Sign in'");
    expect(stepLabel(step({}))).toBe("Clicked");
    expect(stepLabel(step({ verb: "press", arg: "Enter" }))).toBe("Pressed Enter");
    expect(stepLabel(step({ verb: "press" }))).toBe("Pressed a key");
    expect(stepLabel(step({ verb: "find", arg: "role button click" }))).toBe("Looked for role button click");
  });

  test("page closed, not found and the exit-code fallback", () => {
    expect(stepLabel(step({ arg: "Sign in", result: "error", reason: "page-closed" }))).toBe("Clicked 'Sign in' — page closed");
    expect(stepLabel(step({ arg: "Sign in", result: "error", reason: "not-found" }))).toBe("Clicked 'Sign in' — not found");
    expect(stepLabel(step({ verb: "snapshot", result: "error", reason: "exit-2" }))).toBe("Read the page — failed (exit 2)");
    expect(failureText({ result: "error", reason: "page-closed" })).toBe("Page closed");
    expect(failureText({ result: "error", reason: "not-found" })).toBe("Not found");
    expect(failureText({ result: "error", reason: "exit-2" })).toBe("Failed (exit 2)");
    expect(failureText({ result: "error" })).toBe("Failed");
  });

  test("refusals say why", () => {
    expect(stepLabel(step({ decision: "deny", result: "denied", reason: "paused" }))).toBe("Clicked — held: you had control");
    expect(stepLabel(step({ decision: "deny", result: "denied", reason: "loop" }))).toBe("Clicked — stopped: the same step repeated");
    expect(failureText({ result: "denied", reason: "not-yours" })).toBe("Refused (not-yours)");
    expect(failureText({ result: "denied" })).toBe("Refused");
  });

  test("a click that waited for his Yes says so, not the ledger's word", () => {
    const held = step({ decision: "deny", result: "denied", reason: "held" });
    const no = step({ decision: "deny", result: "denied", reason: "owner-no" });
    expect([stepLabel(held), stepLabel(no)]).toEqual(["Clicked — asked you first", "Clicked — you said No"]);
    setCurrentLang("id");
    try {
      expect([stepLabel(held), stepLabel(no)]).toEqual(["Mengeklik — ditanyakan dulu ke Anda", "Mengeklik — dijawab Tidak oleh Anda"]);
    } finally {
      setCurrentLang("en");
    }
  });

  test("close says who closed it; other verbs read as plain words, an unknown one as itself", () => {
    expect(stepLabel(step({ verb: "close" }))).toBe("Closed the browser");
    expect(stepLabel(step({ verb: "close", reason: "idle" }))).toBe("Closed after sitting idle");
    expect(stepLabel(step({ verb: "close", reason: "cap" }))).toBe("Closed to make room for a new one");
    expect(stepLabel(step({ verb: "fill" }))).toBe("Typed into a field");
    expect(stepLabel(step({ verb: "needs-you" }))).toBe("Asked you to take over");
    expect(stepLabel(step({ verb: "dblclick" }))).toBe("Dblclick");
  });

  test("outcomeLabel", () => {
    expect([outcomeLabel("done"), outcomeLabel("failed"), outcomeLabel("stopped"), outcomeLabel("open")]).toEqual(["Completed", "Failed", "Stopped", "Open now"]);
  });
});

const audit = (verb: string, command: string | undefined, over: { decision?: string; target?: string } = {}) => ({
  rule: `browser:${verb}`, decision: over.decision ?? "allow", detail: { agent: "manager", target: over.target ?? "127.0.0.1:47973", command },
});

/** The sentence in English and in Indonesian; the language is put back to English. */
function both(row: Parameters<typeof browserStepSentence>[0]): (string | null)[] {
  try {
    return (["en", "id"] as const).map((lang) => (setCurrentLang(lang), browserStepSentence(row)));
  } finally {
    setCurrentLang("en");
  }
}

describe("browserStepSentence", () => {
  test("an audit row says what was done and where, in both languages", () => {
    expect(both(audit("screenshot", "screenshot admin b-aaaa-1"))).toEqual(["Took a screenshot on This computer (port 47973)", "Mengambil gambar layar di Komputer ini (port 47973)"]);
    expect(both(audit("open", "open admin b-aaaa-1", { target: "example.com" }))).toEqual(["Opened example.com", "Membuka example.com"]);
    expect(both(audit("close", "close admin b-aaaa-1 idle", { target: "example.com" }))).toEqual(["Closed after sitting idle on example.com", "Ditutup karena lama tidak dipakai di example.com"]);
  });

  test("a denied or failed row reads as denied or failed", () => {
    expect(both(audit("click", "click admin b-aaaa-1 paused denied", { decision: "deny" }))).toEqual([
      "Clicked on This computer (port 47973) — held: you had control", "Mengeklik di Komputer ini (port 47973) — ditahan: Anda sedang memegang kendali",
    ]);
    expect(both(audit("click", "click not-allowed denied", { decision: "deny", target: "" }))).toEqual(["Clicked — refused", "Mengeklik — ditolak"]);
    expect(both(audit("press", "press admin b-aaaa-1 timeout error", { target: "example.com" }))).toEqual(["Pressed a key on example.com — timed out", "Menekan tombol di example.com — waktu habis"]);
    expect(browserStepSentence(audit("fill", undefined, { decision: "deny" }))).toBe("Typed into a field on This computer (port 47973) — refused");
  });

  test("a verb without its own words is still named, with the place", () => {
    expect(both(audit("dblclick", "dblclick admin b-aaaa-1", { target: "example.com" }))).toEqual(["Dblclick on example.com", "Langkah \"dblclick\" di example.com"]);
  });

  test("not a browser step, or an allowed row that kept no command, is null", () => {
    expect(browserStepSentence({ rule: "push", decision: "deny", detail: null })).toBeNull();
    expect(browserStepSentence({ rule: "browser:click", decision: "allow", detail: null })).toBeNull();
  });

  test("the words follow the language at call time, not at load", () => {
    try {
      setCurrentLang("id");
      expect([placeLabel("localhost"), stepLabel(step({ verb: "wait", arg: "2000" })), outcomeLabel("done")]).toEqual(["Komputer ini", "Menunggu 2 dtk", "Selesai"]);
    } finally {
      setCurrentLang("en");
    }
  });
});

describe("driverOf", () => {
  const managers = [
    { id: "m-1", callName: "parrot", agent: "manager", animal: "parrot", cwd: "/Users/someone/code/shop" },
    { id: "m-2", callName: undefined, agent: "frontend-manager", animal: undefined, cwd: "/Users/someone/code/cm" },
  ];

  test("a known manager gives its call name, animal and project", () => {
    expect(driverOf("m-1", managers, "manager")).toEqual({ call: "Parrot", animal: "parrot", project: "shop", id: "m-1" });
  });

  test("a manager without a call name falls back to its persona nickname", () => {
    expect(driverOf("m-2", managers, "frontend-manager")).toEqual({ call: managerPersona("frontend-manager").nickname, animal: null, project: "cm", id: "m-2" });
  });

  test("an old row without by, or a manager no longer listed, reads as the agent's persona", () => {
    const persona = managerPersona("manager").nickname;
    expect(driverOf(undefined, managers, "manager")).toEqual({ call: persona, animal: null, project: null, id: null });
    expect(driverOf("m-gone", managers, "manager")).toEqual({ call: persona, animal: null, project: null, id: null });
    expect(driverOf(null, [], "frontend-manager").call).toBe(managerPersona("frontend-manager").nickname);
  });
});
