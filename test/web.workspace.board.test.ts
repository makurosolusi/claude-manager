import { describe, expect, test } from "bun:test";
import { ageOf, buildBoard, matchesBoard, pinProject, sessionLine } from "../src/web/lib/workspace.board.ts";
import { callNameOf } from "../src/web/lib/manager.callname.ts";
import { dropOnPinned, dropOnTag } from "../src/web/components/workspace.projects.tagdrop.tsx";
import { emptySidebar, setGroup, type Edit, type SidebarGroup } from "../src/web/lib/workspace.sidebar.ops.ts";
import type { ProjectNode } from "../src/web/lib/workspace.sidebar.model.ts";

const NOW = Date.parse("2026-06-10T00:00:00Z");
const node = (name: string, extra: Partial<ProjectNode> = {}): ProjectNode =>
  ({ root: { id: `/p/${name}`, name, path_display: `~/p/${name}` }, group: null, pinned: false, chats: [], at: null, ...extra }) as unknown as ProjectNode;
const tags: SidebarGroup[] = [{ id: "a", name: "Alpha", color: "blue" }, { id: "b", name: "Beta", color: "red" }];

describe("buildBoard", () => {
  test("one column per tag in order, then Untagged; empty tags stay as drop targets", () => {
    const b = buildBoard(tags, [node("x", { group: "a" }), node("y"), node("z", { group: "a" })]);
    expect(b.columns.map((c) => [c.name, c.projects.map((p) => p.root.name)])).toEqual([["Alpha", ["x", "z"]], ["Beta", []], ["Untagged", ["y"]]]);
    expect(b.columns.at(-1)!.id).toBeNull();
    expect(b.shown).toBe(3);
  });
  test("a project whose tag no longer exists lands in Untagged", () => {
    expect(buildBoard(tags, [node("x", { group: "gone" })]).columns.at(-1)!.projects).toHaveLength(1);
  });
  test("pinned strip holds the pinned projects", () => {
    const b = buildBoard(tags, [node("x", { pinned: true, group: "b" }), node("y")]);
    expect(b.pinned.map((p) => p.root.name)).toEqual(["x"]);
  });
  test("search filters cards by name, path or latest chat, and the counts follow", () => {
    const withChat = node("y", { chats: [{ title: "fix login", agent: "manager" } as ProjectNode["chats"][number]] });
    const all = [node("alpha-app", { group: "a" }), withChat, node("zed", { pinned: true })];
    expect(buildBoard(tags, all, "ALPHA").shown).toBe(1);
    expect(buildBoard(tags, all, "login").columns.at(-1)!.projects.map((p) => p.root.name)).toEqual(["y"]);
    expect(buildBoard(tags, all, "p/zed").pinned).toHaveLength(1);
    expect(buildBoard(tags, all, "nothing").shown).toBe(0);
    expect(matchesBoard(all[0]!, "  ")).toBe(true);
  });
});

describe("card text", () => {
  test("session line leads with the manager's call name and is empty without chats", () => {
    expect(sessionLine(node("x"))).toBe("");
    expect(sessionLine(node("x", { chats: [{ title: "t" } as ProjectNode["chats"][number]] }))).toBe("t");
    expect(sessionLine(node("x", { chats: [{ title: "t", agent: "manager", call: "Rex" } as ProjectNode["chats"][number]] }))).toBe("Rex · t");
    // Without a call name it is the persona's nickname, as in the sidebar; never the raw agent id.
    const line = sessionLine(node("x", { chats: [{ title: "t", agent: "manager" } as ProjectNode["chats"][number]] }));
    expect(line).toBe(`${callNameOf({ agent: "manager" })} · t`);
    expect(line).not.toBe("manager · t");
  });
  test("age is short and empty without activity", () => {
    expect(ageOf(node("x", { at: "2026-06-01T00:00:00Z" }), NOW)).toBe("9d");
    expect(ageOf(node("x"), NOW)).toBe("");
  });
});

describe("drops", () => {
  const run = (edit: Edit | null, doc = emptySidebar()) => (edit ? edit(doc) : doc);
  const withTags = { ...emptySidebar(), groups: tags };
  test("a drop on a column sets the tag, on Untagged clears it", () => {
    let doc = withTags;
    dropOnTag((e) => { doc = e(doc); }, "/p/x", "b");
    expect(doc.member["/p/x"]).toBe("b");
    dropOnTag((e) => { doc = e(doc); }, "/p/x", null);
    expect(doc.member["/p/x"]).toBeUndefined();
    expect(run(setGroup("/p/x", "b"), withTags).member["/p/x"]).toBe("b");
  });
  test("a drop on Pinned pins without touching the tag, and never unpins", () => {
    let doc = run(setGroup("/p/x", "a"), withTags);
    dropOnPinned((e) => { doc = e(doc); }, "/p/x");
    dropOnPinned((e) => { doc = e(doc); }, "/p/x");
    expect(doc.pins).toEqual(["/p/x"]);
    expect(doc.member["/p/x"]).toBe("a");
    expect(pinProject("/p/x")(doc)).toBe(doc);
  });
});
