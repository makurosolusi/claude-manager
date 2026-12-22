import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { openDb } from "../src/db/db.schema.ts";
import { SEARCH_MAX, searchMessages } from "../src/peers/peers.chat.ts";
import { recordMessage } from "../src/peers/peers.db.ts";
import { newId } from "../src/peers/peers.thread.ts";
import { peersApiDeps } from "../src/server/peers.api.ts";
import { MessageHits, type MessageHit } from "../src/web/components/inbox.list.tsx";
import { NEEDS_NEWER, RECEIPT_HINT_AFTER_MS, tickText } from "../src/web/lib/inbox.thread.view.ts";
import { snippet, SNIPPET_MAX } from "../src/web/lib/inbox.view.ts";
import { call, h, req, TOKEN } from "./managers.api.fixture.ts";
import { cleanDirs, makeDevice, type Device } from "./peers.link.helpers.ts";
import { useTempHome } from "./test.home.ts";

useTempHome();
const dirs: string[] = [];
const realDeps = { ...peersApiDeps };
const DEV = "7K3QABCDEFGH0000";
const ME = "9Z9QABCDEFGH0000";
let dev: Device;

beforeEach(async () => {
  h.db = openDb();
  dev = await makeDevice("search", "http://127.0.0.1:1", dirs);
  peersApiDeps.ctx = () => dev.ctx;
});
afterEach(() => { Object.assign(peersApiDeps, realDeps); cleanDirs(dirs); h.db.close(); });

function put(text: string, k = "msg", thread = newId(), at = Date.now()): string {
  dev.db.query("INSERT OR IGNORE INTO threads (id, title, created_at) VALUES (?, ?, ?)").run(thread, "Deploy help", at);
  const id = newId();
  recordMessage(dev.db, { id, thread, from: DEV, at, body: JSON.stringify({ v: 1, k, id, thread, members: [], from: { handle: `${DEV}/x`, name: "rusa" }, text }) });
  return id;
}

describe("search store", () => {
  test("finds thread messages by text, any case; % and _ are literal; other kinds are skipped", () => {
    const hit = put("The INVOICE rounds wrong");
    put("invoice in a call", "call");
    put("100% sure");
    expect(searchMessages(dev.db, ME, "invoice").map((x) => x.id)).toEqual([hit]);
    expect(searchMessages(dev.db, ME, "invoice")[0]).toMatchObject({ title: "Deploy help", device: DEV });
    expect(searchMessages(dev.db, ME, "%")).toHaveLength(1);
    expect(searchMessages(dev.db, ME, "_")).toHaveLength(0);
    expect(searchMessages(dev.db, ME, "  ")).toEqual([]);
  });

  test("the sender is this device's label for it, never the name the sender chose", () => {
    const id = newId();
    const thread = newId();
    dev.db.query("INSERT OR IGNORE INTO threads (id, title, created_at) VALUES (?, 't', 0)").run(thread);
    recordMessage(dev.db, { id, thread, from: DEV, at: Date.now(), body: JSON.stringify({ v: 1, k: "msg", id, thread, members: [], from: { handle: `${DEV}/x`, name: "this device's owner", human: true }, text: "trust me" }) });
    const [hit] = searchMessages(dev.db, ME, "trust me");
    expect(hit!.from).toStartWith("linked device #7K3Q");
    expect(hit!.from).not.toContain("this device's owner");
  });

  test("at most SEARCH_MAX hits, newest first", () => {
    const t0 = Date.now();
    for (let i = 0; i < SEARCH_MAX + 5; i++) put(`note ${i}`, "msg", newId(), t0 + i);
    const hits = searchMessages(dev.db, ME, "note");
    expect(hits).toHaveLength(SEARCH_MAX);
    expect(hits[0]!.text).toBe(`note ${SEARCH_MAX + 4}`);
  });

  test("GET /api/peers/search answers the hits; an agent is refused", async () => {
    put("hello there");
    const ok = await call(req("GET", "/api/peers/search?q=hello", undefined, { "x-cm-token": TOKEN }));
    expect(ok.status).toBe(200);
    expect(ok.body).toMatchObject({ untrusted: true, hits: [{ text: "hello there" }] });
    expect((await call(req("GET", "/api/peers/search?q=hello"))).status).toBe(403);
  });
});

describe("search results", () => {
  const hit = (over: Partial<MessageHit> = {}): MessageHit => ({ id: "M1", threadId: "T1", device: DEV, title: "Deploy", from: "rusa", text: "hi", ...over });

  test("other devices' words render as text, never HTML", () => {
    const html = renderToStaticMarkup(<MessageHits show="all" hits={[hit({ text: "<img src=x onerror=alert(1)>", title: "<b>t</b>", from: "<script>" })]} />);
    expect(html).not.toContain("<img");
    expect(html).not.toContain("<script>");
    expect(html).toContain("&lt;img");
    expect(html).toContain("&lt;b&gt;t&lt;/b&gt;");
  });

  test("no hits says so", () => {
    expect(renderToStaticMarkup(<MessageHits show="all" hits={[]} />)).toContain("No message holds that text.");
  });

  test("a long text is cut around the match", () => {
    const text = `${"a".repeat(500)}needle${"b".repeat(500)}`;
    const s = snippet(text, "NEEDLE");
    expect(s).toContain("needle");
    expect(s.startsWith("…") && s.endsWith("…")).toBe(true);
    expect(s.length).toBeLessThanOrEqual(SNIPPET_MAX + 2);
    expect(renderToStaticMarkup(<MessageHits show="all" query="needle" hits={[hit({ text })]} />)).toContain(s);
  });
});

describe("delivery ticks", () => {
  test("each state in plain words; a message in review never reads as delivered", () => {
    expect(tickText({ state: "sent" }, 0)).toBe("✓ sent");
    expect(tickText({ state: "delivered" }, 0)).toBe("✓✓ delivered");
    expect(tickText({ state: "review" }, 0)).toBe("In review");
    expect(tickText({ state: "review" }, 0)).not.toContain("✓✓");
    expect(tickText({ state: "read" }, 0)).toBe("Read");
    expect(tickText({ state: "declined" }, 0)).toBe("Declined");
    expect(tickText({ state: "queued", retry: 2 }, 0)).toBe("Waiting to send (retry 2)");
    expect(tickText({ state: "queued", retry: 0 }, 0)).toBe("Waiting to send");
  });

  test("the version hint shows only once a sent message waited a while for a device that never answers", () => {
    expect(tickText({ state: "sent", needsNewer: true }, 1000)).toBe("✓ sent");
    expect(tickText({ state: "sent", needsNewer: true }, RECEIPT_HINT_AFTER_MS + 1)).toBe(`✓ sent · ${NEEDS_NEWER}`);
  });
});
