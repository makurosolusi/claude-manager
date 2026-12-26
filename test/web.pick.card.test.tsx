import { afterAll, afterEach, beforeAll, beforeEach, expect, test } from "bun:test";
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import type { NeedItem, NeedsView, PickState } from "../src/needs/needs.types.ts";
import { PICK_TOOL, type PickLine } from "../src/needs/pick.types.ts";
import { ToolGroup } from "../src/web/components/chat.tool.group.tsx";
import { NeedRowView } from "../src/web/components/needs.row.tsx";
import type { NeedsActions } from "../src/web/components/needs.act.tsx";
import { PickCard } from "../src/web/components/pick.card.tsx";
import { loadSession, resetSession } from "../src/web/lib/api.write.ts";
import type { ManagersSocket } from "../src/web/lib/managers.socket.ts";
import type { ToolCall } from "../src/web/lib/managers.model.ts";
import { refreshNeeds, subscribeNeeds } from "../src/web/lib/needs.store.ts";
import { needRow } from "../src/web/lib/overview.suggest.ts";
import { closeManagersSocket } from "../src/web/lib/use.managers.ts";
import { installTinyDom, tinyBox } from "./tiny.dom.helpers.ts";

// A choice with one picture per option: what one click sends, and what stays on screen after it.

const line = (count: number): PickLine => ({ cmPick: 7, question: "Which header?", recommend: "Two", note: "", options: ["One", "Two", "Three", "Four"].slice(0, count).map((label, n) => ({ label, file: `/p${n}.webp` })) });
const open: PickState = { id: 7, state: "open", answer: null, undoable: false };
const done = (answer: string, undoable = true): PickState => ({ id: 7, state: "answered", answer, undoable });

let picks: PickState[] = [];
let token: string | null = "t";
let gone: string[] = [];
let posts: { path: string; body: unknown }[] = [];
let restore = (): void => undefined;
let stop = (): void => undefined;
let box: HTMLElement;
let root: Root;
const realFetch = globalThis.fetch;

const view = (): NeedsView => ({ at: 1, count: 0, items: [], later: 0, partial: [], closed: [], picks });
const socket = { you: {}, on: () => () => {} } as unknown as ManagersSocket;

beforeAll(() => {
  restore = installTinyDom();
  Object.assign(window.location, { hostname: "localhost" });
  const proto = Object.getPrototypeOf(document.createElement("dialog")) as Record<string, unknown>;
  proto.showModal = () => {};
  proto.close = () => {};
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input), "http://localhost");
    if (url.pathname === "/api/session") return Response.json({ token, write: token !== null });
    if (url.pathname.startsWith("/api/needs/")) {
      const body = JSON.parse(String(init?.body)) as { answers?: { answer: string }[] };
      posts.push({ path: url.pathname, body });
      picks = [body.answers ? done(body.answers[0]!.answer) : open];
      return Response.json({ items: [{ id: 7 }] });
    }
    const file = url.searchParams.get("path")!;
    return gone.includes(file) ? new Response("path: missing", { status: 404 }) : new Response("bytes");
  }) as typeof fetch;
});
afterAll(async () => {
  await Bun.sleep(20); // React's last scheduled work still reads `window`
  closeManagersSocket();
  resetSession();
  globalThis.fetch = realFetch;
  restore();
});
beforeEach(async () => {
  [picks, token, gone, posts] = [[open], "t", [], []];
  resetSession();
  await loadSession();
  box = tinyBox();
  root = createRoot(box);
  stop = subscribeNeeds(socket, () => {}, { fetch: async () => view(), doc: { visibilityState: "visible", addEventListener() {}, removeEventListener() {} } });
});
afterEach(() => { flushSync(() => root.unmount()); stop(); });

type Node = { childNodes: Node[]; nodeName: string; textContent: string; getAttribute?: (k: string) => string | null };
const all = (name: string, n: Node = box as unknown as Node): Node[] => [...(n.nodeName === name ? [n] : []), ...n.childNodes.flatMap((c) => all(name, c))];
const nameOf = (b: Node) => b.getAttribute!("aria-label") ?? b.textContent;
const buttons = () => all("BUTTON").map(nameOf);
const button = (start: string) => all("BUTTON").find((b) => nameOf(b).startsWith(start))!;
const propsOf = (n: Node) => Object.entries(n).find(([k]) => k.startsWith("__reactProps$"))![1] as unknown as Record<string, (e: object) => void> & { className?: string };
const settle = async () => { for (let i = 0; i < 10; i++) await Bun.sleep(2); flushSync(() => {}); };
const tap = async (start: string) => { flushSync(() => propsOf(button(start)).onClick!({ currentTarget: { focus() {} } })); await settle(); };
const draw = async (node: React.ReactNode) => { flushSync(() => root.render(node)); await refreshNeeds(); await settle(); };
const card = (count = 2) => draw(<PickCard raw={JSON.stringify(line(count))} />);

test.each([[2, "@sm:grid-cols-2"], [3, "@xl:grid-cols-3"], [4, "@sm:grid-cols-2"]])("%i options: one column when narrow, whole pictures, lettered", async (count, columns) => {
  await card(count);
  const group = all("DIV").find((d) => d.getAttribute!("role") === "group")!;
  expect(group.getAttribute!("aria-label")).toBe("Which header?");
  expect(group.getAttribute!("class")).toContain("grid-cols-1");
  expect(group.getAttribute!("class")).toContain(columns);
  expect(all("IMG")).toHaveLength(count);
  for (const img of all("IMG")) expect(img.getAttribute!("class")).toContain("object-contain");
  expect(buttons().filter((b) => /^[A-D] · /.test(b))).toHaveLength(count);
  // Each tile says it picks, inside its one button and outside its name.
  expect(button("B · Two").textContent).toBe("B · Two · RecommendedChoose");
  const chips = all("SPAN").filter((s) => s.textContent === "Choose");
  expect(chips).toHaveLength(count);
  for (const chip of chips) expect(chip.getAttribute!("aria-hidden")).toBe("true");
  // Drawn as the small outline button; a full-width bar of normal height on a phone.
  for (const chip of chips) expect(chip.getAttribute!("class")!.split(" ")).toEqual(expect.arrayContaining(["border", "group-hover:bg-accent", "max-sm:w-full", "max-sm:min-h-9"]));
  expect(chips[0]!.getAttribute!("class")).not.toContain("max-sm:min-h-11");
  const tile = all("BUTTON").find((b) => b.textContent!.startsWith("B · Two"))!;
  expect(tile.getAttribute!("class")!.split(" ")).toEqual(expect.arrayContaining(["group", "cursor-pointer", "hover:bg-foreground/10"]));
  // The arrow of the chat keeps off an open choice (scroll.pane.tsx).
  expect(all("FIGURE")[0]!.getAttribute!("data-pick-open")).toBe("true");
  expect(box.textContent).not.toContain("One · Recommended");
});

const classes = () => all("DIV").find((d) => d.getAttribute!("role") === "group")!.getAttribute!("class")!.split(" ");
const frames = () => all("SPAN").map((s) => s.getAttribute!("class") ?? "").filter((c) => c.includes("aspect-"));

test.each([[2, ["grid-cols-2", "@lg:grid-cols-3"]], [3, ["grid-cols-2", "@lg:grid-cols-3"]], [4, ["grid-cols-2", "@xl:grid-cols-4"]]])("%i phone screens: tall frames side by side, loading and loaded", async (count, columns) => {
  const tall = line(count);
  tall.options = tall.options.map((o, n) => ({ ...o, file: `/proofs/pick-tall-${n}.webp` }));
  flushSync(() => root.render(<PickCard raw={JSON.stringify(tall)} />));
  expect(all("IMG")).toHaveLength(0);
  const loading = frames();
  await refreshNeeds();
  await settle();
  expect(all("IMG")).toHaveLength(count);
  expect(frames()).toEqual(loading);
  expect(loading).toHaveLength(count);
  for (const frame of loading) expect(frame).toContain("aspect-[9/16]");
  for (const c of columns) expect(classes()).toContain(c);
  expect(classes()).not.toContain("grid-cols-1");
});

test("a set with one picture that is not a phone screen keeps the wide frames", async () => {
  const mixed = line(2);
  mixed.options = [{ label: "One", file: "/proofs/pick-tall-0.webp" }, mixed.options[1]!];
  await draw(<PickCard raw={JSON.stringify(mixed)} />);
  for (const frame of frames()) expect(frame).toContain("aspect-[4/3]");
  expect(classes()).toContain("grid-cols-1");
});

test("enlarging does not pick, and is not nested in the pick button", async () => {
  await card();
  expect(all("BUTTON", button("A · One")).length).toBe(1);
  await tap("Enlarge B · Two");
  expect(all("DIV", document.body as unknown as Node).some((d) => d.getAttribute!("role") === "dialog")).toBe(true);
  expect(posts).toEqual([]);
});

test("one click picks, folds to the choice, and Change takes it back", async () => {
  await card();
  await tap("B · Two");
  expect(posts).toEqual([{ path: "/api/needs/answer", body: { answers: [{ id: 7, answer: "Two" }] } }]);
  const chose = all("P").find((p) => p.getAttribute!("role") === "status")!;
  expect(chose.textContent).toBe("You chose B · Two");
  // It takes the focus but is no control, so it draws no ring.
  expect(chose.getAttribute!("tabindex")).toBe("-1");
  expect(chose.getAttribute!("class")).toContain("outline-none");
  expect(chose.getAttribute!("class")).not.toContain("focus-ring");
  expect(all("IMG")).toHaveLength(1);
  expect(all("FIGURE")[0]!.getAttribute!("data-pick-open")).toBeFalsy();
  await tap("Show the pictures");
  expect(all("IMG")).toHaveLength(3);
  expect(box.textContent).not.toContain("Choose");
  expect(buttons().some((b) => b.startsWith("A · "))).toBe(false);
  await tap("Change");
  expect(posts[1]).toEqual({ path: "/api/needs/undo", body: { ids: [7] } });
  expect(buttons().some((b) => b.startsWith("A · One"))).toBe(true);
});

test("a reload draws the settled choice: own words, closed, or no longer undoable", async () => {
  picks = [done("A and C", false)];
  await card();
  expect(box.textContent).toContain("You answered: A and C");
  expect(buttons()).toEqual(["Show the pictures"]);
  picks = [{ id: 7, state: "closed", answer: null, undoable: false }];
  await refreshNeeds();
  await settle();
  expect(box.textContent).toContain("Closed without an answer");
});

test("his own words are sent as the answer", async () => {
  await card();
  const input = all("INPUT")[0]!;
  flushSync(() => propsOf(input).onChange!({ target: { value: " A and B " } }));
  flushSync(() => propsOf(all("FORM")[0]!).onSubmit!({ preventDefault() {} }));
  await settle();
  expect(posts[0]!.body).toEqual({ answers: [{ id: 7, answer: "A and B" }] });
});

test("a missing picture says so and can still be picked", async () => {
  gone = ["/p0.webp"];
  await card();
  expect(button("Picture not available").textContent).toBe("Picture not availableA · OneChoose");
  expect(buttons()).not.toContain("Enlarge A · One");
  await tap("Picture not available");
  expect(posts[0]!.body).toEqual({ answers: [{ id: 7, answer: "One" }] });
});

test.each(["unknown id", "read-only page"])("%s: pictures without pick buttons", async (why) => {
  if (why === "unknown id") picks = [];
  else {
    token = null;
    resetSession();
    await loadSession();
  }
  await card();
  expect(all("IMG")).toHaveLength(2);
  expect(buttons().map((b) => b.split(" ")[0])).toEqual(["Enlarge", "Enlarge"]);
  expect(all("INPUT")).toHaveLength(0);
});

test("a line that is no choice stays text", async () => {
  await draw(<PickCard raw={'{"cmPick":7,"question"'} />);
  expect(box.textContent).toBe('{"cmPick":7,"question"');
  expect(all("BUTTON")).toHaveLength(0);
});

test("the chat draws the card under the step, but not for an error text", async () => {
  const call = (preview: string): ToolCall => ({ id: "t1", name: PICK_TOOL, input: {}, status: "done", preview });
  await draw(<ToolGroup tools={[call(JSON.stringify(line(2)))]} />);
  expect(all("FIGURE")).toHaveLength(1);
  await draw(<ToolGroup tools={[call("Not filed.")]} />);
  expect(all("FIGURE")).toHaveLength(0);
});

test("a Needs you row shows the pictures instead of text buttons; in the open chat it leads to the card", async () => {
  const item: NeedItem = { key: "question:7", keys: ["question:7"], kind: "question", at: 1, managerId: "m1", taskId: null, title: "Which header?", tone: "warning", canSnooze: false, options: ["One", "Two"], pictures: ["/p0.webp", "/p1.webp"] };
  const row = needRow(item, { chats: [], approvals: [], requests: [], taskHref: () => "#/t" });
  const acted: unknown[] = [];
  const actions: NeedsActions = { busy: new Set(), act: (_, act) => void acted.push(act), answerAll: () => {}, later: () => {}, back: () => {}, undoClosed: () => {}, said: [] };
  const done: string[] = [];
  const view = (openChat?: string, withCard = false) => (
    <>
      {withCard && <PickCard raw={JSON.stringify(line(2))} />}
      <ul><NeedRowView row={row} now={2} readOnly={false} actions={actions} requests={[]} open={openChat} onLeave={() => done.push("leave")} /></ul>
    </>
  );
  const show = (openChat?: string, withCard?: boolean) => draw(view(openChat, withCard));
  await show();
  expect(all("IMG")).toHaveLength(2);
  expect(buttons()).not.toContain("One");
  await tap("B · Two");
  expect(acted).toEqual([{ kind: "answer", id: 7, answer: "Two" }]);
  // The open chat whose card is not on the page: the pictures stay in the row.
  await show("m1");
  expect(all("IMG")).toHaveLength(2);
  expect(buttons()).not.toContain("See the pictures");
  // With the card on the page: one button to it, no pictures and no blind choice in the row.
  await show("m1", true);
  expect(all("IMG", all("LI")[0]!)).toHaveLength(0);
  expect(buttons()).not.toContain("One");
  expect(buttons().filter((b) => b === "See the pictures")).toHaveLength(1);
  const card = all("FIGURE")[0]! as unknown as { scrollIntoView: () => void; focus: () => void };
  card.scrollIntoView = () => void done.push("scroll");
  card.focus = () => void done.push("focus");
  await tap("See the pictures");
  expect(done).toEqual(["leave", "scroll", "focus"]);
  // The card goes (older part, another filter): the row draws the pictures again.
  await show("m1");
  expect(all("IMG")).toHaveLength(2);
});
