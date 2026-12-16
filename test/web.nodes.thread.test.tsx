import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import type { ThreadMessage } from "../src/nodes/nodes.thread.types.ts";
import { ThreadBody, ThreadItem } from "../src/web/components/nodes.thread.tsx";
import { isLongBody, prependOlder, refreshNewest } from "../src/web/lib/nodes.thread.ts";

const NOW = 1_000_000;
const msg = (over: Partial<ThreadMessage> = {}): ThreadMessage => ({ id: "m1", dir: "in", kind: "done", title: "Deploy finished", body: "all green", from: "build mgr", at: NOW - 60_000, ...over });
const html = (m: ThreadMessage) => renderToStaticMarkup(<ul><ThreadItem m={m} now={NOW} /></ul>);

describe("thread item", () => {
  test("a report shows its kind badge, a bold title, the body and who wrote it", () => {
    const out = html(msg());
    expect(out).toContain(">done<");
    expect(out).toContain("font-bold");
    expect(out).toContain("Deploy finished");
    expect(out).toContain("all green");
    expect(out).toContain("from build mgr");
  });
  test("each kind has its own badge text", () => {
    for (const kind of ["ask", "blocker", "approval", "alert", "progress"]) expect(html(msg({ kind }))).toContain(`>${kind}<`);
  });
  test("a message from the laptop sits on the right, with no kind badge", () => {
    const out = html(msg({ dir: "out", kind: "reply", title: "", from: "laptop mgr", byOwner: false }));
    expect(out).toContain("self-end");
    expect(out).toContain("laptop mgr (this laptop)");
    expect(out).not.toContain("uppercase");
    expect(html(msg({ dir: "out", kind: "reply", title: "", byOwner: true }))).toContain(">You<");
  });
  test("on a node the right-hand side names the principal, not this laptop", () => {
    const out = renderToStaticMarkup(<ul><ThreadItem m={msg({ dir: "out", kind: "reply", from: "bip laptop" })} now={NOW} peer="bip laptop" /></ul>);
    expect(out).toContain("bip laptop (bip laptop)");
    expect(out).not.toContain("this laptop");
  });
  test("links in a machine's text are shown as text, never as links", () => {
    expect(html(msg({ body: "see [x](https://evil.example)" }))).not.toContain("<a ");
  });
});

describe("thread body collapse", () => {
  const long = Array.from({ length: 9 }, (_, i) => `line ${i}`).join("\n");
  test("a body over 6 lines is clamped with a Show more button", () => {
    const out = renderToStaticMarkup(<ThreadBody body={long} />);
    expect(out).toContain("line-clamp-6");
    expect(out).toContain("Show more");
    expect(out).toContain('aria-expanded="false"');
  });
  test("a short body has no clamp and no button", () => {
    const out = renderToStaticMarkup(<ThreadBody body={"a\nb"} />);
    expect(out).not.toContain("line-clamp-6");
    expect(out).not.toContain("Show more");
  });
  test("isLongBody counts lines and long single lines", () => {
    expect(isLongBody("1\n2\n3\n4\n5\n6")).toBe(false);
    expect(isLongBody("1\n2\n3\n4\n5\n6\n7")).toBe(true);
    expect(isLongBody("x".repeat(600))).toBe(true);
  });
});

describe("thread merge", () => {
  const a = msg({ id: "a", at: 1 }); const b = msg({ id: "b", at: 2 }); const c = msg({ id: "c", at: 3 });
  test("an older page goes in front without repeats", () => {
    expect(prependOlder([b, c], [a, b]).map((m) => m.id)).toEqual(["a", "b", "c"]);
  });
  test("a reload of the newest page keeps the older pages already loaded", () => {
    const d = msg({ id: "d", at: 4 });
    expect(refreshNewest([a, b, c], [b, c, d]).map((m) => m.id)).toEqual(["a", "b", "c", "d"]);
  });
});
