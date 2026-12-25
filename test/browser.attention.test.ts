import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { challengeOf, clearNeedsYou, markNeedsYou, needsYouHandler, TELEGRAM_ALERTS_PER_HOUR, type NeedsYouNote } from "../src/browser/browser.attention.ts";
import { setControl } from "../src/browser/browser.control.ts";
import { readSession } from "../src/browser/browser.registry.ts";
import { attentionDeps, WAIT_LINE } from "../src/commands/browser.command.attention.ts";
import type { BrowserIo } from "../src/commands/browser.command.io.ts";
import { runBrowser } from "../src/commands/browser.command.ts";
import { sessionView } from "../src/server/browser.api.ts";
import { TELEGRAM_DEFAULTS } from "../src/telegram/telegram.config.ts";
import { createNotifier } from "../src/telegram/telegram.notify.ts";
import type { OutItem, TelegramSettings } from "../src/telegram/telegram.types.ts";
import { start, type PageServer } from "./browser/page.server";
import { caller, makeRig, type Rig } from "./browser/session.deps";

// "Needs you": the verb tells the owner once per state, a challenge page is flagged by itself, `wait` blocks until the
// owner took over and handed back (which clears it), the API exposes it, and the host verb and Telegram send it once.

const ID = "b-abcdef12-1"; // test-only: the first session of the default test caller
let rig: Rig;
let site: PageServer;
let said: string[];
let errs: string[];
let told: string[];
const realNotify = attentionDeps.notify;
const realPoll = attentionDeps.pollMs;
beforeEach(async () => {
  rig = makeRig();
  site = await start();
  [said, errs, told] = [[], [], []];
  attentionDeps.notify = async (session) => (told.push(session), { notified: true });
  attentionDeps.pollMs = 10;
});
afterEach(async () => {
  attentionDeps.notify = realNotify;
  attentionDeps.pollMs = realPoll;
  await site.stop();
  rig.stop();
});

const io = (): BrowserIo => ({ deps: rig.deps, caller: caller(), out: (t) => void said.push(t), err: (t) => void errs.push(t) });
const run = (args: string[]) => runBrowser(args, io());
/** Makes `get title` answer `title`; every other call goes to the fake agent-browser. */
const titleIs = (title: string) => {
  const real = rig.deps.run;
  rig.deps.run = (argv, stdin) => (argv.includes("get") && argv.includes("title") ? Promise.resolve({ code: 0, out: `${title}\n`, err: "" }) : real(argv, stdin));
};

describe("browser needs-you", () => {
  test("marks the session, asks the host every time (it dedupes by state) and says to wait", async () => {
    await run(["open", `${site.url}/account`]);
    expect(told).toEqual([]); // "test page" is no challenge
    expect(await run(["needs-you", "a CAPTCHA on the login page"])).toBe(0);
    const at = readSession(ID)!.needsYouAt;
    expect(await run(["needs-you", "still the CAPTCHA"])).toBe(0);
    expect(told).toEqual([ID, ID]);
    expect(said.filter((l) => l === WAIT_LINE)).toHaveLength(2);
    const rec = readSession(ID)!;
    expect(rec.attention).toBe("still the CAPTCHA");
    expect(rec.needsYouAt).toBe(at!); // the same state
    await expect(run(["needs-you"])).rejects.toThrow(/say why/);
  });

  test("with the host down the session is still marked, and the next needs-you reaches the owner", async () => {
    attentionDeps.notify = async () => { throw new Error("claude-manager host is not running"); };
    await run(["open", `${site.url}/account`]);
    expect(await run(["needs-you", "a login wall"])).toBe(0);
    expect(readSession(ID)?.attention).toBe("a login wall");
    expect(errs.join("\n")).toContain("owner was not notified (claude-manager host is not running)");
    expect(said).toContain(WAIT_LINE);
    const notes: NeedsYouNote[] = [];
    const host = needsYouHandler({ notify: (n) => void notes.push(n), notice: () => {}, withdraw: () => {}, mask: (t) => t });
    attentionDeps.notify = async (session) => host.verb({ session });
    expect(await run(["needs-you", "a login wall"])).toBe(0);
    expect(notes.map((n) => n.reason)).toEqual(["a login wall"]);
  });

  test("a challenge-like title is flagged by itself, once per page", async () => {
    titleIs("Just a moment...");
    await run(["open", `${site.url}/account`]);
    expect(readSession(ID)?.attention).toBe("The page looks like a Cloudflare check");
    expect(told).toEqual([ID]);
    expect(errs.join("\n")).toContain("browser wait");
    clearNeedsYou(ID);
    expect(await run(["click", "#go"])).toBe(0); // same page again: not flagged twice
    expect(told).toEqual([ID]);
    expect(readSession(ID)?.attention).toBeNull();
  });

  test("the patterns: known challenge hosts and paths, and challenge titles", () => {
    expect(challengeOf("www.google.com/recaptcha/api2/anchor", "")).toBe("a reCAPTCHA check");
    expect(challengeOf("newassets.hcaptcha.com/captcha/v1/abc", "")).toBe("an hCaptcha check");
    expect(challengeOf("challenges.cloudflare.com/turnstile/v0/api.js", "")).toBe("a Cloudflare check");
    expect(challengeOf("shop.example.com/cdn-cgi/challenge-platform/h/b", "")).toBe("a Cloudflare check");
    expect(challengeOf("shop.example.com/", "Just a moment...")).toBe("a Cloudflare check");
    expect(challengeOf("example.com/", "Please verify you are human")).toBe("a human check");
  });

  test("no false positives: pages about CAPTCHAs, or with captcha in the path or title, are not flagged", () => {
    expect(challengeOf("en.wikipedia.org/wiki/CAPTCHA", "CAPTCHA - Wikipedia")).toBeNull();
    expect(challengeOf("arxiv.org/abs/recaptcha-study", "Breaking reCAPTCHA v3: a study")).toBeNull();
    expect(challengeOf("github.com/hcaptcha/react-hcaptcha", "hCaptcha for React")).toBeNull();
    expect(challengeOf("blog.example.com/turnstile-review", "Is Turnstile any good?")).toBeNull();
    expect(challengeOf("example.com/pay", "Invoices")).toBeNull();
  });
});

describe("browser wait with a needs-you", () => {
  test("blocks until the owner took over and handed back, then the mark is cleared", async () => {
    await run(["open", `${site.url}/account`]);
    await run(["needs-you", "a CAPTCHA"]);
    said.length = 0;
    let done = false;
    const waiting = run(["wait"]).then((code) => ((done = true), code));
    await Bun.sleep(80);
    expect(done).toBe(false); // the agent still holds it: wait does not return at once
    await setControl(ID, "owner", "dashboard:test");
    await Bun.sleep(40);
    expect(done).toBe(false);
    await setControl(ID, "agent", "dashboard:test");
    expect(await waiting).toBe(0);
    expect(said[0]).toContain(`handed ${ID} back`);
    expect(readSession(ID)?.attention).toBeNull();
    expect(readSession(ID)?.needsYouAt).toBeNull();
  });
});

describe("the API and the host verb", () => {
  test("the session list exposes needsYou with its reason and time; null when cleared", async () => {
    await run(["open", `${site.url}/account`]);
    expect(sessionView(readSession(ID)!).needsYou).toBeNull();
    markNeedsYou(ID, "a CAPTCHA", 1234);
    expect(sessionView(readSession(ID)!).needsYou).toEqual({ reason: "a CAPTCHA", at: 1234 });
    clearNeedsYou(ID);
    expect(sessionView(readSession(ID)!).needsYou).toBeNull();
  });

  /** The host verb over fakes: notes sent to Telegram and the live dashboard notices by code. */
  const host = (now = () => 0) => {
    const notes: NeedsYouNote[] = [];
    const notices = new Map<string, string>();
    const h = needsYouHandler({
      notify: (n) => void notes.push(n), notice: (code, message) => void (notices.has(code) || notices.set(code, message)),
      withdraw: (code) => void notices.delete(code), mask: (t) => t.replace("/Users/someone", "~"), now,
    });
    return { h, notes, notices };
  };

  test("browser.needsYou: one notice and one notification per session and state; the notice goes when the mark clears", async () => {
    await run(["open", `${site.url}/account`]);
    const { h, notes, notices } = host();
    expect(h.verb({ session: ID })).toEqual({ notified: false }); // nothing asked yet
    markNeedsYou(ID, "a CAPTCHA in /Users/someone/x", 1000);
    expect(h.verb({ session: ID })).toEqual({ notified: true });
    expect(h.verb({ session: ID })).toEqual({ notified: false });
    expect(notes).toEqual([{ session: ID, agent: "agent", managerId: "abcdef123456", reason: "a CAPTCHA in /Users/someone/x", at: 1000, link: `#/browser?session=${ID}` }]);
    expect([...notices.values()][0]).toContain("a CAPTCHA in ~/x"); // masked
    expect([...notices.values()][0]).toContain(`#/browser?session=${ID}`);
    clearNeedsYou(ID);
    h.sweep();
    expect(notices.size).toBe(0);
    markNeedsYou(ID, "a login wall", 2000);
    expect(h.verb({ session: ID })).toEqual({ notified: true });
    expect(notes).toHaveLength(2);
    expect([...notices.values()]).toHaveLength(1);
    expect(() => h.verb({ session: "../x" })).toThrow(/browser session id/);
  });

  test(`at most ${TELEGRAM_ALERTS_PER_HOUR} Telegram alerts per agent an hour; the rest only on the dashboard`, async () => {
    await run(["open", `${site.url}/account`]);
    let t = 0;
    const { h, notes, notices } = host(() => t);
    const round = (at: number) => {
      clearNeedsYou(ID);
      markNeedsYou(ID, `check ${at}`, at);
      return h.verb({ session: ID }).notified;
    };
    const sent = Array.from({ length: TELEGRAM_ALERTS_PER_HOUR + 2 }, (_, i) => round(i + 1));
    expect(sent).toEqual([...Array(TELEGRAM_ALERTS_PER_HOUR).fill(true), false, false]);
    expect(notes).toHaveLength(TELEGRAM_ALERTS_PER_HOUR);
    expect([...notices.values()][0]).toContain("Telegram alerts for agent are paused");
    t += 3_600_000; // an hour later
    expect(round(100)).toBe(true);
  });
});

describe("telegram", () => {
  const note: NeedsYouNote = { session: ID, agent: "coder", managerId: "m1", reason: "a CAPTCHA", at: 1000, link: `#/browser?session=${ID}` };
  const notifier = (settings: Partial<TelegramSettings> = {}, o: { afk?: boolean; watching?: boolean } = {}) => {
    const sent: OutItem[] = [];
    const n = createNotifier({
      push: (i) => (sent.push(i), true), issue: () => "n", settings: () => ({ ...TELEGRAM_DEFAULTS, enabled: true, ...settings }),
      afk: () => o.afk ?? false, watching: (id) => (o.watching ?? false) && id === "m1", nameOf: (id) => id, inQuiet: () => true, now: () => 1,
    });
    return { n, sent };
  };

  test("one urgent question-kind message pointing to the Browser page, even in quiet hours", () => {
    const { n, sent } = notifier();
    n.onBrowserNeedsYou(note);
    expect(sent).toEqual([{ kind: "questions", managerId: "m1", text: "coder's browser needs you: a CAPTCHA\nOpen the Browser page in the dashboard to take over.", urgent: true, why: "ask", dedupe: `browser:${ID}:1000` }]);
  });

  test("like a permission question: quiet while the owner watches that manager, sent when AFK", () => {
    const watching = notifier({}, { watching: true });
    watching.n.onBrowserNeedsYou(note);
    expect(watching.sent).toEqual([]);
    const away = notifier({}, { watching: true, afk: true });
    away.n.onBrowserNeedsYou(note);
    expect(away.sent).toHaveLength(1);
  });

  test("nothing when Telegram is off or questions are switched off", () => {
    for (const s of [{ enabled: false }, { kinds: ["approvals" as const] }]) {
      const { n, sent } = notifier(s);
      n.onBrowserNeedsYou(note);
      expect(sent).toEqual([]);
    }
  });
});
