import { expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { MessageText } from "../src/web/components/manager.chat.text.tsx";
import { splitMessage } from "../src/web/lib/message.text.ts";

test("plain text is one text segment, newlines kept", () => {
  expect(splitMessage("hello\nworld")).toEqual([{ kind: "text", text: "hello\nworld" }]);
  expect(splitMessage("")).toEqual([]);
});

test("a closed fence becomes a block with its language; text around it stays", () => {
  expect(splitMessage("Run this:\n```bash\nls -la\npwd\n```\nDone.")).toEqual([
    { kind: "text", text: "Run this:" },
    { kind: "fence", lang: "bash", code: "ls -la\npwd", closed: true },
    { kind: "text", text: "Done." },
  ]);
});

test("inline backtick spans become code; a lone backtick stays text", () => {
  expect(splitMessage("Use `bun test` or `tsc`, not ` alone")).toEqual([
    { kind: "text", text: "Use " },
    { kind: "code", text: "bun test" },
    { kind: "text", text: " or " },
    { kind: "code", text: "tsc" },
    { kind: "text", text: ", not ` alone" },
  ]);
});

test("an unclosed fence (still streaming) runs to the end", () => {
  expect(splitMessage("Here:\n```ts\nconst a = 1;")).toEqual([
    { kind: "text", text: "Here:" },
    { kind: "fence", lang: "ts", code: "const a = 1;", closed: false },
  ]);
});

test("triple backticks inside one line are not a fence; backticks inside a fence are code", () => {
  expect(splitMessage("say ```x``` here")[0]).toEqual({ kind: "text", text: "say ```x``` here" });
  expect(splitMessage("```\na `b` c\n```")).toEqual([{ kind: "fence", lang: "", code: "a `b` c", closed: true }]);
});

test("<script> stays text: rendered escaped, never as markup", () => {
  const evil = "<script>alert(1)</script> and `<img onerror=x>`\n```html\n<script>bad()</script>\n```";
  expect(splitMessage(evil)[0]).toEqual({ kind: "text", text: "<script>alert(1)</script> and " });
  const html = renderToStaticMarkup(createElement(MessageText, { text: evil }));
  expect(html).not.toContain("<script>");
  expect(html).not.toContain("<img");
  expect(html).toContain("&lt;script&gt;alert(1)&lt;/script&gt;");
  expect(html).toContain("<code");
  expect(html).toContain("<pre");
  expect(html).toContain("Copy");
});
