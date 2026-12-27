import { afterAll, afterEach, beforeAll, beforeEach, expect, test } from "bun:test";
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import type { CentralNews, CentralProject } from "../src/host/host.types.ts";
import { setCurrentLang } from "../src/lang/lang.ts";
import { CentralNewsList } from "../src/web/components/central.news.tsx";
import { CentralOverviewView } from "../src/web/components/central.side.tsx";
import { installTinyDom, press, tinyBox } from "./tiny.dom.helpers.ts";

let restore = (): void => undefined;
let root: Root | null = null;
beforeAll(() => { restore = installTinyDom(); });
beforeEach(() => { root = null; });
afterEach(() => {
  flushSync(() => root?.unmount());
  setCurrentLang("en");
});
afterAll(async () => {
  await Bun.sleep(20); // React's scheduler looks at `window` once after the last unmount
  restore();
});

const NOW = Date.parse("2026-12-24T12:00:00Z");
const item = (over: Partial<CentralNews> = {}): CentralNews => ({
  id: 1, at: NOW - 3 * 60_000, projectKey: "shop", project: "shop", managerId: "m-shop", kind: "done", text: "Checkout works",
  state: "waiting", reason: "waiting", sentAt: null, ...over,
});
const projects: CentralProject[] = [{ project: "shop", projectKey: "shop", cwd: "/p/shop", openTasks: 0, topTasks: [], reports: [], notes: [], manager: { id: "m-shop", label: "Rusa", status: "waiting", lastActivity: null } }];
const list = (news: CentralNews[]) => <CentralNewsList news={news} rows={[]} projects={projects} now={NOW} />;
const html = (news: CentralNews[]) => renderToStaticMarkup(list(news));

const EVERY: CentralNews[] = [
  item({ id: 1 }),
  item({ id: 2, state: "held", reason: "central" }),
  item({ id: 3, state: "held", reason: "off" }),
  item({ id: 4, state: "held", reason: "own" }),
  item({ id: 5, state: "held", reason: "stale" }),
];
const GIVEN_UP: CentralNews[] = [item({ id: 8, state: "held", reason: "failed" }), item({ id: 9, state: "held", reason: "settled" })];
const SENT: CentralNews[] = [item({ id: 6, state: "bundled", reason: null, sentAt: NOW - 60 * 60_000 }), item({ id: 7, state: "direct", reason: "ask" })];

test("every state says in words what became of the item, in both languages", () => {
  const en = html(EVERY) + html(SENT) + html(GIVEN_UP);
  for (const word of ["News", "Waits for the next summary", "Central looks at it first", "You turned this kind off", "Your own change", "Telegram was not connected for 24 hours", "Not delivered: Telegram refused it", "Already settled before it was sent", "Sent in a summary · ", "Sent directly"]) expect(en).toContain(word);
  setCurrentLang("id");
  const id = html(EVERY) + html(SENT) + html(GIVEN_UP);
  for (const word of ["Kabar", "Menunggu rangkuman berikutnya", "Central menilai dulu", "Jenis kabar ini Anda matikan", "Perubahan Anda sendiri", "Telegram tidak terhubung selama 24 jam", "Tidak sampai: ditolak Telegram", "Sudah beres sebelum terkirim", "Terkirim dalam rangkuman · ", "Terkirim langsung"]) expect(id).toContain(word);
});

test("a row names the manager and project, and keeps the server's order", () => {
  const out = html([item({ id: 1, text: "held first", state: "held", reason: "off" }), item({ id: 2, text: "sent second", state: "direct", reason: "ask" })]);
  expect(out).toContain('>Rusa ·</span><span title="shop"');
  expect(out).toContain('>shop</span></span><span class="shrink-0">· <time ');
  expect(out.indexOf("held first")).toBeLessThan(out.indexOf("sent second"));
  const gone = html([item({ managerId: "gone" })]);
  expect(gone).toContain('>shop</span></span><span class="shrink-0">· ');
  expect(gone).not.toContain("Rusa");
});

test("only a row with more text can be opened, and the text stays plain", () => {
  expect(html([item()])).not.toContain("<button");
  const out = html([item({ text: "<b>bold</b>\nsecond line" })]);
  expect(out).toContain('aria-expanded="false"');
  expect(out).toContain("&lt;b&gt;bold&lt;/b&gt;");
});

test("no news draws no News section; with news it stands after the projects", () => {
  const view = (news?: CentralNews[]) => renderToStaticMarkup(<CentralOverviewView state={{ data: { projects, more: 0, news }, problem: null }} onRetry={() => {}} rows={[]} needs={[]} now={NOW} onNavigate={() => {}} />);
  expect(view()).not.toContain('aria-label="News"');
  const out = view([item()]);
  expect(out.indexOf('aria-label="Projects"')).toBeLessThan(out.indexOf('aria-label="News"'));
});

test("news shows 5 rows a page and Next replaces them", () => {
  const box = tinyBox();
  root = createRoot(box);
  flushSync(() => root!.render(list(Array.from({ length: 7 }, (_, i) => item({ id: i, text: `item-${i}.` })))));
  expect(box.textContent).toContain("item-4.");
  expect(box.textContent).not.toContain("item-5.");
  flushSync(() => press(box, "Next page"));
  expect(box.textContent).toContain("item-6.");
  expect(box.textContent).not.toContain("item-4.");
});
