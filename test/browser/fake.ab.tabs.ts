// The fake `tab` verb: tab state of a session lives in <sessions>/<id>.tabs.json (a test may write it to stage a popup).
import { join } from "node:path";
import { readJson, sdir, writeJsonAtomic } from "./fake.ab.daemon";

export type FakeTab = { tabId: string; targetId: string; title: string; url: string; type: "page"; active: boolean };
type TabsFile = { next: number; tabs: FakeTab[] };

const tabsPath = (id: string) => join(sdir(), `${id}.tabs.json`);
const initial = (): TabsFile => ({ next: 2, tabs: [{ tabId: "t1", targetId: "FAKE1", title: "test page", url: "about:blank", type: "page", active: true }] });

/** Runs `tab <args>` for session `id`; `ok(data, text)` prints the answer and `fail(msg)` exits 1. */
export function tabVerb(id: string, args: string[], ok: (data: unknown, text: string) => void, fail: (m: string) => never): void {
  const st = readJson<TabsFile>(tabsPath(id), initial());
  const [sub = "list", arg] = args;
  const find = (t: string) => st.tabs.find((x) => x.tabId === t) ?? fail(`Tab ${t} not found`);
  if (sub === "list") return ok({ tabs: st.tabs }, st.tabs.map((t) => `${t.active ? "*" : " "} ${t.tabId} ${t.title}`).join("\n"));
  if (sub === "new") {
    for (const t of st.tabs) t.active = false;
    const tab: FakeTab = { tabId: `t${st.next++}`, targetId: `FAKE${st.next - 1}`, title: "", url: arg ?? "about:blank", type: "page", active: true };
    st.tabs.push(tab);
    ok({ tabId: tab.tabId }, `✓ ${tab.tabId}`);
  } else if (sub === "close") {
    const gone = arg ? find(arg) : (st.tabs.find((t) => t.active) ?? fail("no tab"));
    st.tabs = st.tabs.filter((t) => t !== gone);
    if (st.tabs.length && !st.tabs.some((t) => t.active)) st.tabs[0]!.active = true;
    ok({ closed: gone.tabId }, `✓ closed ${gone.tabId}`);
  } else {
    const to = find(sub);
    for (const t of st.tabs) t.active = t === to;
    ok({ tabId: to.tabId }, `✓ ${to.title}`);
  }
  writeJsonAtomic(tabsPath(id), st);
}
