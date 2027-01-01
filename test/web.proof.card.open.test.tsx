import { afterAll, afterEach, beforeAll, beforeEach, expect, test } from "bun:test";
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import { ProofCard } from "../src/web/components/proof.card.tsx";
import type { Proof } from "../src/proofs/proofs.types.ts";
import { fakeMediaPage } from "./media.fake.helpers.ts";
import { installTinyDom, tinyBox } from "./tiny.dom.helpers.ts";

// What a shared proof does once drawn: what it asks the server for, and what opens when pressed.

const at = new Date(2026, 11, 20, 11, 22).getTime();
const picture: Proof = { cmProof: 1, task: 2, kind: "picture", caption: "Tidy", before: { file: "/b.webp", at }, after: { file: "/a.webp", at } };
const video: Proof = { cmProof: 2, task: 2, kind: "video", caption: "Run", after: { file: "/r.mp4", at } };

let asked: string[] = [];
let missing = false;
let gone: string[] = [];
let restore = (): void => undefined;
let box: HTMLElement;
let root: Root;
const realFetch = globalThis.fetch;

beforeAll(() => {
  restore = installTinyDom();
  Object.assign(window.location, { hostname: "localhost" });
  const proto = Object.getPrototypeOf(document.createElement("dialog")) as Record<string, unknown>;
  proto.showModal = () => {};
  proto.close = () => {};
  proto.focus = () => {};
  proto.closest = () => null;
  globalThis.fetch = ((input: string | URL | Request) => {
    const url = new URL(String(input), "http://localhost");
    if (url.pathname === "/api/session") return Promise.resolve(Response.json({ token: "t", write: true }));
    asked.push(url.searchParams.get("path")!);
    return Promise.resolve(missing || gone.includes(asked.at(-1)!) ?new Response("path: missing", { status: 404 }) : new Response("bytes"));
  }) as typeof fetch;
});
afterAll(async () => {
  await Bun.sleep(20); // React's last scheduled work still reads `window`
  globalThis.fetch = realFetch;
  restore();
});
beforeEach(() => {
  asked = [];
  missing = false;
  gone = [];
  box = tinyBox();
  root = createRoot(box);
});
afterEach(() => flushSync(() => root.unmount()));

type Node = { childNodes: Node[]; nodeName: string; getAttribute?: (k: string) => string | null };
const all = (name: string, n: Node): Node[] => [...(n.nodeName === name ? [n] : []), ...n.childNodes.flatMap((c) => all(name, c))];
const inBox = (name: string) => all(name, box as unknown as Node);
const labels = () => inBox("BUTTON").map((b) => b.getAttribute!("aria-label") ?? "");
const settle = async () => { for (let i = 0; i < 6; i++) await Bun.sleep(2); flushSync(() => {}); };
const draw = async (proof: Proof) => { flushSync(() => root.render(<ProofCard proof={proof} />)); await settle(); };
const tap = async (label: string) => {
  const button = inBox("BUTTON").find((b) => b.getAttribute!("aria-label") === label)!;
  const props = Object.entries(button).find(([k]) => k.startsWith("__reactProps$"))![1] as unknown as { onClick: (e: object) => void };
  flushSync(() => props.onClick({ currentTarget: { focus() {} } }));
  await settle();
};

test("a picture is a button the keyboard reaches, and it opens the viewer on that picture", async () => {
  await draw(picture);
  const open = inBox("BUTTON").filter((b) => b.getAttribute!("aria-label")?.startsWith("Enlarge"));
  expect(open).toHaveLength(2);
  // A native button: Enter and Space press it, and nothing takes it out of the tab order.
  for (const b of open) expect([b.getAttribute!("type"), b.getAttribute!("tabindex")]).toEqual(["button", null]);
  // The viewer is drawn on the page body, outside the card.
  const body = () => all("DIV", document.body as unknown as Node).filter((d) => d.getAttribute!("role") === "dialog");
  expect(body()).toHaveLength(0);
  await tap(open[1]!.getAttribute!("aria-label")!);
  expect(body()).toHaveLength(1);
  expect(all("IMG", body()[0]!).map((i) => i.getAttribute!("alt")).join()).toContain("After · ");
});

test("a video asks for nothing until played, then plays from a link, never as a whole download", async () => {
  const page = fakeMediaPage();
  try {
    await draw(video);
    expect([page.links, page.asked, page.made[0]!.hasAttribute("src")]).toEqual([[], [], false]);
    await tap(labels().find((l) => l.startsWith("Play Video"))!);
    expect([page.links, page.asked]).toEqual([["/r.mp4"], []]);
    expect([page.made[0]!.getAttribute("src"), page.made[0]!.paused]).toEqual(["/api/files/media/1", false]);
    flushSync(() => root.render(null));
  } finally {
    page.restore();
  }
});

test("a video shows its still and length, loading only the still", async () => {
  await draw({ ...video, poster: "/p.webp", ms: 4200 });
  expect(asked).toEqual(["/p.webp"]);
  expect(inBox("IMG")).toHaveLength(1);
  expect(box.textContent).toContain("0:04");
});

test("when both pictures are gone one line says so, with no boxes and no retry", async () => {
  missing = true;
  await draw(picture);
  expect(box.textContent).toBe("The pictures are no longer on this computer.Tidy");
  expect(inBox("BUTTON")).toHaveLength(0);
});

test("a video that is gone with its still says so in one line", async () => {
  missing = true;
  await draw({ ...video, poster: "/p.webp", ms: 4200 });
  expect(box.textContent).toBe("The video is no longer on this computer.Run");
  expect(inBox("BUTTON")).toHaveLength(0);
});

test("when one picture is gone only its box says so", async () => {
  gone = ["/b.webp"];
  await draw(picture);
  expect(box.textContent).toContain("This file is no longer on this computer.");
  expect(labels().filter((l) => l.startsWith("Enlarge"))).toHaveLength(1);
});

test("both sides say their own time, even in the same minute", async () => {
  await draw(picture);
  expect(inBox("TIME")).toHaveLength(2);
});

test("each picture's magnifier shows without hover, at the top right", async () => {
  await draw(picture);
  const marks = inBox("SPAN").map((s) => s.getAttribute!("class") ?? "").filter((c) => c.includes("pointer-events-none"));
  expect(marks).toHaveLength(2);
  for (const c of marks) {
    expect(c).toContain("top-2");
    expect(c).not.toContain("opacity-0");
  }
});
