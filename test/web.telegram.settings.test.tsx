import { describe, expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { TELEGRAM_DEFAULTS } from "../src/telegram/telegram.config.ts";
import type { TelegramStatus } from "../src/telegram/telegram.verbs.types.ts";
import { linkText, remoteRows, resultText, TelegramRemotes } from "../src/web/components/telegram.remotes.tsx";
import { TelegramScreenshots } from "../src/web/components/telegram.screenshots.tsx";

// Settings › Telegram, part C: the screenshot mode and folders, and the remotes holding the send-only link.

const NOW = Date.parse("2026-12-14T10:00:00Z"); // test-only
const base: TelegramStatus = { tokenState: "ok", bot: { id: 1, username: "b", name: "B" }, owner: { id: 42, name: "Alice", username: null }, pair: null, lastPollAt: null,
  conflict: false, afk: false, testAt: null, target: { pinned: null, resolved: null }, remoteLinks: [] };
const noop = () => {};

describe("screenshots", () => {
  test("the default mode is Ask me first, with no folders yet", () => {
    const html = renderToStaticMarkup(createElement(TelegramScreenshots, { settings: TELEGRAM_DEFAULTS, disabled: false, onChange: noop }));
    const checked = [...html.matchAll(/<input type="radio"[^>]*>/g)].filter((m) => m[0].includes('checked=""')).map((m) => /value="(\w+)"/.exec(m[0])![1]);
    expect(checked).toEqual(["ask"]);
    expect(html).toContain("nothing is sent until you tap Send");
    expect(html).toContain("No folders yet");
  });

  test("saved folders are listed with Remove; a read-only page disables every control", () => {
    const settings = { ...TELEGRAM_DEFAULTS, screenshots: "send" as const, screenshotDirs: ["/shots/a", "/shots/b"] };
    const html = renderToStaticMarkup(createElement(TelegramScreenshots, { settings, disabled: true, onChange: noop }));
    expect(html).toContain('aria-label="Remove /shots/a"');
    expect(html).toContain('aria-label="Remove /shots/b"');
    expect(html).toContain("An image cannot be redacted");
    expect((html.match(/disabled=""/g) ?? []).length).toBeGreaterThanOrEqual(7); // 3 radios, 2 Remove, the field and Add folder
  });
});

describe("remotes", () => {
  const links: TelegramStatus["remoteLinks"] = [
    { node: "box", linkedAt: new Date(NOW - 3_600_000).toISOString(), current: true },
    { node: "gone", linkedAt: new Date(NOW).toISOString(), current: false },
  ];

  test("registered remotes join the link list; a link to an unregistered remote stays so it can be unlinked", () => {
    expect(remoteRows([{ name: "box" }, { name: "new" }], links)).toEqual([
      { node: "box", linked: true, current: true, linkedAt: links[0]!.linkedAt },
      { node: "gone", linked: true, current: false, linkedAt: links[1]!.linkedAt },
      { node: "new", linked: false, current: false, linkedAt: null },
    ]);
  });

  test("each state and result reads plainly", () => {
    const [box, gone, fresh] = remoteRows([{ name: "new" }], links).sort((a, b) => a.node.localeCompare(b.node)) as [any, any, any];
    expect(linkText(box, NOW)).toStartWith("Linked ");
    expect(linkText(gone, NOW)).toBe("Linked to an old bot or account: Link again");
    expect(linkText(fresh, NOW)).toBe("Not linked");
    expect(resultText({ node: "box", ok: true, reachable: true }, "link")).toBe("box: linked.");
    expect(resultText({ node: "box", ok: true, reachable: false }, "link")).toContain("could not reach Telegram just now");
    expect(resultText({ node: "box", ok: false, reason: "ssh authentication failed" }, "link")).toBe("box: not done. ssh authentication failed");
    expect(resultText({ node: "box", ok: true }, "unlink")).toBe("box: unlinked.");
  });

  test("the section lists linked remotes with Link again and Unlink, and says when there are none", () => {
    const html = renderToStaticMarkup(createElement(TelegramRemotes, { status: { ...base, remoteLinks: links }, disabled: false, onChange: noop }));
    expect(html).toContain(">box<");
    expect(html).toContain("Linked to an old bot or account");
    expect(html).toContain(">Link again<");
    expect(html).toContain(">Unlink<");
    expect(renderToStaticMarkup(createElement(TelegramRemotes, { status: base, disabled: false, onChange: noop }))).toContain("No remotes yet");
  });
});
