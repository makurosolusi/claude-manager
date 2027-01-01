import { afterEach, beforeEach, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { ReplyNotice, ReplyNoticeView } from "../src/web/components/reply.notice.tsx";
import { parseHash } from "../src/web/lib/hash.route.ts";
import { plainReply } from "../src/web/lib/reply.notice.ts";
import { onVoiceEvent, resetVoiceBrowser, type VoiceToast } from "../src/web/lib/voice.browser.ts";
import type { ManagerRow } from "../src/server/managers.types.ts";

const memoryStorage = () => { const m = new Map<string, string>(); return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v) }; };
const g = globalThis as Record<string, unknown>;
const saved = { localStorage: g.localStorage, window: g.window };
beforeEach(() => { resetVoiceBrowser(); g.localStorage = memoryStorage(); g.window = { dispatchEvent: () => true }; });
afterEach(() => { resetVoiceBrowser(); g.localStorage = saved.localStorage; g.window = saved.window; });

test("the sentence loses its Markdown signs but keeps names", () => {
  expect(plainReply("## **Done**: `bun test` in [the log](http://x/y), see my_file_name")).toBe("Done: bun test in the log, see my_file_name");
});

const row = (p: Partial<ManagerRow>): ManagerRow => ({ id: "m1", agent: "manager", callName: "Amel", cwd: "/p", ...p }) as ManagerRow;
const view = (toast: VoiceToast, r?: ManagerRow) => renderToStaticMarkup(<ReplyNoticeView toast={toast} row={r} onClose={() => {}} />);

test("says who speaks, cuts the sentence at two lines, and offers the chat", () => {
  const html = view({ id: "c1", text: "**Done.** " + "x".repeat(600), managerId: "m1" }, row({}));
  expect(html).toContain("Amel");
  expect(html).toContain("line-clamp-2");
  expect(html).not.toContain("**");
  expect(html).toContain("Open chat");
  expect(view({ id: "c1", text: "Hi", managerId: "m9" })).toContain("New reply");
  expect(view({ id: "c1", text: "Hi", managerId: "c" }, row({ id: "c", agent: "central", callName: undefined }))).toContain("Central");
});

test("no managerId: no name and no button", () => {
  const html = view({ id: "c1", text: "Hi" });
  expect(html).toContain("New reply");
  expect(html).not.toContain("Open chat");
});

const mounted = (hash: string, toast: Partial<VoiceToast> = {}) =>
  renderToStaticMarkup(<ReplyNotice toast={{ id: "c1", text: "Hi there", managerId: "m1", ...toast }} route={parseHash(hash)} onClose={() => {}} />);

test("mounted: away on its own chat, whose message is marked; up everywhere else", () => {
  expect(mounted("#/workspace?chat=m1", { elsewhere: true })).toBe("");
  expect(mounted("#/workspace?chat=m1&view=board")).toContain("Hi there"); // another view hides the chat
  expect(mounted("#/workspace?chat=m2")).toContain("Hi there");
  expect(mounted("#/")).toContain("Hi there");
  expect(mounted("#/workspace", { managerId: undefined })).toContain("Hi there");
});

test("the toast carries whose reply it is and whether another page reads it", () => {
  const got: VoiceToast[] = [];
  onVoiceEvent({ type: "voice", id: "c1", text: "Hi", at: 0, managerId: "m1", elsewhere: true }, { visible: true, enqueue: () => {}, toast: (t) => got.push(t) });
  expect(got).toEqual([{ id: "c1", text: "Hi", managerId: "m1", elsewhere: true }]);
});
