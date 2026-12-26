// T-1774: a list drawn from before a reload is only to look at; what starts or saves something waits until it is read again.
import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import type { ReactNode } from "react";
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import { AgentForm } from "../src/web/components/agent.form.tsx";
import { StartManagerDialog } from "../src/web/components/division.start.tsx";
import { JobSheet } from "../src/web/components/job.form.tsx";
import { resetStore, seed } from "../src/web/lib/api.store.ts";
import { installTinyDom, stubDialog, tinyBox } from "./tiny.dom.helpers.ts";

const NOTE = "Reading the list again";
const answers: Record<string, unknown> = {
  "/api/projects": { items: [], total: 0 }, "/api/agents": { items: [], tiers: {} }, "/api/divisions": { items: [], etag: "e" }, "/api/claude/projects": [],
};
let restore = () => {};
let unstub = () => {};
let root: Root;
let box: HTMLElement;
const realFetch = globalThis.fetch;
/** How the reads end: they wait here until a test lets them go. */
let finish: ((ok: boolean) => void)[] = [];
const posted: string[] = [];

beforeAll(() => {
  restore = installTinyDom();
  unstub = stubDialog();
  globalThis.fetch = ((url: string, init?: RequestInit) => {
    const path = String(url).split("?")[0]!;
    if (init?.method && init.method !== "GET") posted.push(path);
    return new Promise<Response>((resolve) => finish.push((ok) => resolve(ok && path in answers ? Response.json(answers[path]) : Response.json({ error: "test-only failure" }, { status: 500 }))));
  }) as typeof fetch;
});
afterEach(async () => {
  flushSync(() => root.unmount());
  for (const go of finish) go(false);
  finish = [];
  posted.length = 0;
  await Bun.sleep(20);
  resetStore();
});
afterAll(async () => { await Bun.sleep(20); globalThis.fetch = realFetch; unstub(); restore(); });

type Node = { nodeName: string; childNodes: Node[]; textContent: string };
const all = (name: string, n = box as unknown as Node): Node[] => [...(n.nodeName === name ? [n] : []), ...n.childNodes.flatMap((c) => all(name, c))];
const propsOf = (n: Node) => Object.entries(n).find(([k]) => k.startsWith("__reactProps$"))![1] as { disabled?: boolean; type?: string; onSubmit?: (e: object) => void };
const submits = () => all("BUTTON").map(propsOf).filter((p) => p.type === "submit").map((p) => !!p.disabled);
const submit = () => propsOf(all("FORM")[0]!).onSubmit!({ preventDefault() {}, nativeEvent: {} });
const answer = async (ok: boolean) => { for (const go of finish.splice(0)) go(ok); await Bun.sleep(20); flushSync(() => {}); };

const none = () => {};
const forms: [string, string[], ReactNode][] = [
  ["Start manager", ["/api/projects?page=1&pageSize=30"], <StartManagerDialog agent="manager" divisionName="Web" projects={["/work/shop"]} open onClose={none} />],
  ["New job", ["/api/agents", "/api/divisions", "/api/claude/projects"], <JobSheet open initial={{ agent: "coder", project: "/work/shop", brief: "Look" }} usedProjects={[]} onDone={none} onClose={none} />],
  ["New agent", ["/api/divisions"], <AgentForm tiers={{} as never} knownTools={[]} etag="e" onReload={none} />],
];

for (const [name, urls, form] of forms) {
  const draw = () => {
    seed(urls.map((url) => ({ url, path: url.split("?")[0]!, data: answers[url.split("?")[0]!], okAt: Date.now() - 60_000 })));
    box = tinyBox();
    root = createRoot(box);
    flushSync(() => root.render(form));
  };

  test(`${name}: off with its reason while the list is from before the reload, also for Enter; on once it is read`, async () => {
    draw();
    expect(submits().every(Boolean)).toBe(true);
    expect(box.textContent).toContain(NOTE);
    submit();
    await Bun.sleep(5);
    expect(posted).toEqual([]);
    await answer(true);
    expect(box.textContent).not.toContain(NOTE);
    if (name !== "New agent") expect(submits().some(Boolean)).toBe(false); // an empty agent stays off for its own fields
  });

  test(`${name}: a read that failed does not hold it off for ever`, async () => {
    draw();
    await answer(false);
    expect(box.textContent).not.toContain(NOTE);
    if (name !== "New agent") expect(submits().some(Boolean)).toBe(false);
  });
}
