import { describe, expect, test } from "bun:test";
import { formatCaption, formatParts, mdToHtml } from "../src/telegram/telegram.format.ts";
import { splitHtml, stripHtml, visibleLength } from "../src/telegram/telegram.html.split.ts";
import { phoneChunk } from "../src/telegram/telegram.phone.ts";
import { asMarkdown as md } from "../src/telegram/telegram.text.ts";
import { bestOfRounds, speedLimit, timed } from "./perf.limit.ts";

/** Checks tags are properly nested and closed; returns the tag names seen. */
function tagsBalanced(html: string): boolean {
  const stack: string[] = [];
  for (const m of html.matchAll(/<(\/?)([a-z-]+)(?:\s[^>]*)?>/g)) {
    if (m[1]) { if (stack.pop() !== m[2]) return false; } else stack.push(m[2]!);
  }
  return stack.length === 0;
}

// The Markdown to Telegram HTML converter, the splitter and the plain fallback; all pure.

/** Shaped like a manager reply the owner saw with literal markers (test-only text). */
const OWNER_REPLY = [
  "**Mesin dan identitas manager:**",
  "",
  "- Mesin ini: `bipmac` (macOS)",
  "  - nodes: `guide` dan `office`",
  "    - aman dipakai",
  "- Remote: *belum ada*",
  "",
  "1. Jalankan `nodes list`",
  "2. Baca [panduan](https://example.com/a_b?x=1&y=2)",
].join("\n");

describe("mdToHtml mapping", () => {
  test.each([
    ["**bold**", "<b>bold</b>"],
    ["*it*", "<i>it</i>"],
    ["_it_", "<i>it</i>"],
    ["~~gone~~", "<s>gone</s>"],
    ["`code`", "<code>code</code>"],
    ["# Title", "<b>Title</b>"],
    ["### Sub **x**", "<b>Sub x</b>"],
    ["- item", "• item"],
    ["* item", "• item"],
    ["1. item", "1. item"],
    ["> quoted", "<blockquote>quoted</blockquote>"],
    ["[t](https://a.b/c?d=1&e=\"2\")", '<a href="https://a.b/c?d=1&amp;e=&quot;2&quot;">t</a>'],
    ["plain a < b & c > d", "plain a &lt; b &amp; c &gt; d"],
    ["snake_case_name and 2*3*4 and src/*.ts, lib/*.js", "snake_case_name and 2*3*4 and src/*.ts, lib/*.js"],
  ])("%s", (md, html) => expect(mdToHtml(md)).toBe(html));

  test("a fenced block, with and without a language, keeps its content escaped and unformatted", () => {
    expect(mdToHtml("```ts\nconst a = <T>(x: T) => x && **y**;\n```")).toBe('<pre><code class="language-ts">const a = &lt;T&gt;(x: T) =&gt; x &amp;&amp; **y**;</code></pre>');
    expect(mdToHtml("```\nplain\n```")).toBe("<pre>plain</pre>");
  });

  test("code spans keep < & \" literally and block inline rules inside", () => {
    expect(mdToHtml('use `a<b && "c" **d**` now')).toBe('use <code>a&lt;b &amp;&amp; "c" **d**</code> now');
  });

  test("an unsafe link scheme is not made a link", () => {
    expect(mdToHtml("[x](javascript:alert(1))")).not.toContain("<a");
  });

  test("nested bullets: two spaces per level, alternating the marker", () => {
    expect(mdToHtml("- a\n  - b\n    - c\n- d")).toBe("• a\n  ◦ b\n    • c\n• d");
    expect(mdToHtml("- a\n    - b (4-space indent)")).toBe("• a\n  ◦ b (4-space indent)");
  });

  test("a narrow table becomes an aligned pre block", () => {
    const table = "| a | bb |\n|---|---|\n| 1 | <2> |";
    expect(mdToHtml(`before\n${table}\nafter`)).toBe("before\n<pre>a │ bb\n──┼────\n1 │ &lt;2&gt;</pre>\nafter");
  });

  test("a wide table becomes one card per row", () => {
    const table = "| Name | Status | Detail |\n|---|---|---|\n| alpha | running | a long description of it |\n| beta | <done> | x |";
    expect(mdToHtml(table)).toBe(
      "<b>alpha</b>\nStatus: running\nDetail: a long description of it\n\n<b>beta</b>\nStatus: &lt;done&gt;\nDetail: x");
  });

  test("a long table is cut with a continued line", () => {
    const rows = Array.from({ length: 20 }, (_, i) => `| r${i} | v |`).join("\n");
    const html = mdToHtml(`| k | v |\n|---|---|\n${rows}`);
    expect(html).toContain("r14");
    expect(html).not.toContain("r15");
    expect(html).toEndWith("</pre>\n(continued: 5 more rows in the dashboard)");
  });

  test("a pipe in ordinary text is untouched", () => {
    expect(mdToHtml("a | b | c\nx || y")).toBe("a | b | c\nx || y");
  });

  test("a long quote is expandable", () => {
    expect(mdToHtml(`> ${"word ".repeat(200)}`)).toStartWith("<blockquote expandable>");
  });

  test("the owner's reply has no literal ** or backticks, and only supported tags", () => {
    const html = mdToHtml(OWNER_REPLY);
    expect(html).not.toContain("**");
    expect(html).not.toContain("`");
    expect(html).toContain("<b>Mesin dan identitas manager:</b>");
    expect(html).toContain("• Mesin ini: <code>bipmac</code> (macOS)");
    expect(html).toContain("  ◦ nodes: <code>guide</code> dan <code>office</code>");
    expect(html).toContain('<a href="https://example.com/a_b?x=1&amp;y=2">panduan</a>');
    expect([...html.matchAll(/<\/?([a-z-]+)/g)].every((m) => ["b", "i", "s", "code", "pre", "a", "blockquote"].includes(m[1]!))).toBe(true);
    expect(stripHtml(html)).not.toMatch(/\*\*|`/);
  });
});

describe("identifiers and nesting", () => {
  test.each([
    "mcp__claude-manager__nodes_send",
    "__init__.py",
    "__dirname",
    "src/**/*.ts",
    "a_b_c and snake_case_name",
    "2 * 3 * 4",
    "price is **",
  ])("%s stays as written", (text) => expect(mdToHtml(`run ${text} now`)).toBe(`run ${text} now`));

  test("__x__ is not bold, ** is; unmatched markers stay literal", () => {
    expect(mdToHtml("__x__")).toBe("__x__");
    expect(mdToHtml("**x** and **y")).toBe("<b>x</b> and **y");
    expect(mdToHtml("a ~~b")).toBe("a ~~b");
  });

  test("emphasis next to a word character is not emphasis", () => {
    expect(mdToHtml("a**b**c")).toBe("a**b**c");
    expect(mdToHtml("(**x**) and _y_.")).toBe("(<b>x</b>) and <i>y</i>.");
  });

  test.each([
    ["***both***", "<b><i>both</i></b>"],
    ["**a *b* c**", "<b>a <i>b</i> c</b>"],
    ["**a *b** c*", "<b>a *b</b> c*"],
    ["*a **b* c**", "<i>a **b</i> c**"],
    ["~~**x**~~ _y **z**_", "<s><b>x</b></s> <i>y <b>z</b></i>"],
  ])("%s nests properly", (md, html) => {
    expect(mdToHtml(md)).toBe(html);
    expect(tagsBalanced(mdToHtml(md))).toBe(true);
  });

  test("whatever the mix, the tags come out balanced", () => {
    const pieces = ["*", "**", "***", "_", "~~", " ", "a", "`c`", "[l](https://x.y)", "__"];
    let seed = 7;
    const rnd = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
    for (let n = 0; n < 300; n++) {
      const text = Array.from({ length: 12 }, () => pieces[Math.floor(rnd() * pieces.length)]).join("");
      expect(tagsBalanced(mdToHtml(text))).toBe(true);
    }
  });

  test("a code span inside a link URL never reaches the href", () => {
    const html = mdToHtml("[x](http://a`q\" onclick`)");
    expect(html).not.toContain("<a ");
    expect(tagsBalanced(html)).toBe(true);
  });

  test("a backslash escapes a marker", () => {
    expect(mdToHtml("\\*not italic\\* and \\- dash")).toBe("*not italic* and - dash");
  });

  test("an 80k-character line converts in well under 100 ms, for the worst shapes", async () => {
    const limit = speedLimit(100);
    for (const unit of ["*a", "**a ", "a ", "[a", "`a", "_a", "~~a", "[a](", "a\\"]) {
      const line = unit.repeat(Math.ceil(80_000 / unit.length));
      expect(await bestOfRounds(limit, () => timed(() => mdToHtml(line)))).toBeLessThanOrEqual(limit);
    }
  });
});

describe("splitting after conversion", () => {
  test("a token wider than the limit is taken whole, so splitting always ends", () => {
    expect(splitHtml("😀😀😀", 1)).toEqual(["😀", "😀", "😀"]);
    expect(splitHtml("<b>😀😀</b>", 1)).toEqual(["<b>😀</b>", "<b>😀</b>"]);
  });

  test("a break inside bold closes and reopens the tag, and no part exceeds the limit", () => {
    const parts = splitHtml(`<b>${"word ".repeat(40)}</b>`, 50);
    expect(parts.length).toBeGreaterThan(3);
    for (const p of parts) {
      expect(visibleLength(p)).toBeLessThanOrEqual(50);
      expect(p.startsWith("<b>") && p.endsWith("</b>")).toBe(true);
    }
  });

  test("a break inside a code fence keeps each part a complete pre/code block", () => {
    const code = Array.from({ length: 30 }, (_, i) => `line ${i} <x>`).join("\n");
    const parts = formatParts(md(`\`\`\`ts\n${code}\n\`\`\``), 120);
    expect(parts.length).toBeGreaterThan(2);
    for (const p of parts) {
      expect(p.html).toStartWith('<pre><code class="language-ts">');
      expect(p.html).toEndWith("</code></pre>");
      expect(visibleLength(p.html)).toBeLessThanOrEqual(120);
    }
    expect(parts.map((p) => stripHtml(p.html)).join("\n")).toBe(code);
  });

  test("length counts the text after entity parsing: escaped characters count one", () => {
    const parts = formatParts(md("<&>".repeat(1500)), 4096);
    expect(parts).toHaveLength(2); // 4500 characters, though escaped it is 13500
    expect(visibleLength(parts[0]!.html)).toBe(4096);
    expect(parts[0]!.html).not.toMatch(/&[a-z]*$/); // never cut inside an entity
  });

  test("breaks at a newline, else a space, in the second half; empty text gives no parts", () => {
    const line = "x".repeat(30);
    expect(splitHtml(`${line}\n${line} ${"y".repeat(20)}`, 40)).toEqual([line, line, "y".repeat(20)]);
    expect(splitHtml("", 40)).toEqual([]);
    expect(formatParts("   ")).toEqual([]);
  });

  test("a surrogate pair is never cut", () => {
    for (const p of splitHtml("😀".repeat(5), 3)) expect(p).toMatch(/^(?:😀)+$/u);
  });
});

describe("plain fallback", () => {
  test("matched markers are stripped; an unmatched one stays as written; bullets and links read cleanly", () => {
    const [part] = formatParts(md("**unclosed bold and **b** - a < b\n- item\n  - sub\n[t](https://a.b/c)"));
    expect(part!.plain).toBe("**unclosed bold and b - a < b\n• item\n  ◦ sub\nt (https://a.b/c)");
  });

  test("code and quotes lose their tags, keep their text", () => {
    expect(formatParts(md("a `x<y` b\n> q"))[0]!.plain).toBe("a x<y b\nq");
  });
});

describe("captions", () => {
  test("use the same conversion and end in an ellipsis when cut to 1024", () => {
    const c = formatCaption(`**${"w".repeat(1500)}** tail`)!;
    expect(c.html).toStartWith("<b>");
    expect(c.html).toEndWith("…");
    expect(visibleLength(c.html)).toBe(1024);
    expect(formatCaption("a **b**")!.html).toBe("a <b>b</b>");
    expect(formatCaption("   ")).toBeNull();
  });
});

describe("phoneChunk", () => {
  test("short text is one part; long text breaks on a blank line near 1500", () => {
    expect(phoneChunk("short")).toEqual({ head: "short", rest: "" });
    const para = "x".repeat(700);
    const c = phoneChunk(`${para}\n\n${para}\n\n${para}`);
    expect(c.head).toBe(`${para}\n\n${para}`);
    expect(c.rest).toBe(para);
  });

  test("a cut inside a fence closes it in the head and reopens it in the rest", () => {
    const body = Array.from({ length: 200 }, (_, i) => `row ${i}`).join("\n");
    const c = phoneChunk(`intro\n\`\`\`sh\n${body}\n\`\`\`\nend`);
    expect(c.head.endsWith("\n```")).toBe(true);
    expect(c.head.length).toBeLessThanOrEqual(1520);
    expect(c.rest.startsWith("```sh\nrow ")).toBe(true);
    expect(c.rest.endsWith("end")).toBe(true);
  });
});
