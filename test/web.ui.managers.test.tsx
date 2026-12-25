import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { setCurrentLang } from "../src/lang/lang.ts";
import { EmptyState }from "../src/web/components/empty.state.tsx";
import { InlineCode } from "../src/web/components/inline.code.tsx";
import { RemotesFilterBar } from "../src/web/components/remotes.summary.tsx";
import { remotesLine } from "../src/web/lib/remotes.view.ts";
import { sessionTitle } from "../src/web/lib/session.title.ts";

const html = (el: React.ReactElement) => renderToStaticMarkup(el);

describe("managers and remotes (phase C)", () => {
  test("backticked words become code, never raw backticks (D25)", () => {
    const out = html(<InlineCode text="Run `claude --agent manager` in a project." />);
    expect(out).toContain("<code");
    expect(out).toContain("claude --agent manager</code>");
    expect(out).not.toContain("`");
    expect(html(<InlineCode text="a lone ` stays" />)).toContain("a lone ` stays");
    expect(html(<EmptyState title="t" line="Use `x` here" />)).toContain("<code");
  });
  test("an untitled session reads as the Sessions page words it (D37)", () => {
    expect(sessionTitle("  Fix cart  ", "abcdef123456")).toBe("Fix cart");
    expect(sessionTitle(null, "abcdef123456")).toBe("Untitled session abcdef12");
    expect(sessionTitle("", "abcdef123456")).toBe("Untitled session abcdef12");
    setCurrentLang("id");
    try {
      expect(sessionTitle(null, "abcdef123456")).toBe("Sesi tanpa judul abcdef12");
    } finally {
      setCurrentLang("en");
    }
  });
  test("the remotes line counts remotes and online ones, and blockers only when there are any", () => {
    expect(remotesLine({ remotes: 2, online: 1, unread: 0, blockers: 0 })).toBe("2 remotes · 1 online");
    expect(remotesLine({ remotes: 1, online: 1, unread: 3, blockers: 1 })).toBe("1 remote · 1 online · 1 blocker");
  });
  test("the Needs attention chip carries a styled count; the search takes the shared control height (D34)", () => {
    const bar = (attention: number) => html(<RemotesFilterBar query="" onQuery={() => {}} filter="all" onFilter={() => {}} onAdd={() => {}} shown={2} total={2} attention={attention} />);
    expect(bar(2)).toMatch(/Needs attention<span class="[^"]*rounded-full[^"]*">2<\/span>/);
    expect(bar(0)).not.toContain("rounded-full");
    expect(bar(0)).toContain("h-hit");
  });
});
