import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import type { UrlResult } from "../src/feedback/feedback.remotes.ts";
import { FeedbackServer, SERVER_REMOTE_NOTE, UrlResults } from "../src/web/components/settings.feedback.server.tsx";
import { READ_ONLY_NOTE } from "../src/web/components/settings.generic.tsx";
import { ApiWriteError } from "../src/web/lib/api.write.ts";
import { failureText } from "../src/web/lib/feedback.client.ts";
import type { ConfigRowView, ConfigView } from "../src/web/lib/settings.client.ts";

// Settings › Feedback › Server: the address shows on every dashboard; only this computer may change it.

// test-only values, shaped like GET /api/config
const DEFAULT = "https://feedback.example.com";
const OWN = "https://own.example.com";
const urlRow = (over: Partial<ConfigRowView> = {}): ConfigRowView => ({
  key: "feedbackUrl", value: DEFAULT, default: DEFAULT, type: "text", allowed: "text", summary: "Server", applies: "now", nullable: false, ownerOnly: true, hidden: false, ...over,
});
const view = (local: boolean, row = urlRow()): ConfigView => ({ settings: [row], etag: "e1", local });
const render = (v: ConfigView | undefined, write = true) => renderToStaticMarkup(<FeedbackServer config={{ view: v, error: undefined, reload: () => {} }} write={write} />);

describe("feedback server block", () => {
  test("on this computer: Change server prefilled with the default, Save, Use on all remotes; Reset is off at the default", () => {
    const html = render(view(true));
    expect(html).toContain('id="setting-feedbackUrl"');
    expect(html).toContain("Change server");
    expect(html).toContain(`value="${DEFAULT}"`);
    expect(html).toContain("This is the built-in default.");
    expect(html).toContain("Use on all remotes");
    expect(html).toContain(`disabled="" title="Back to ${DEFAULT}">Reset to default</button>`);
    expect(html).not.toContain("readOnly");
    expect(html).not.toContain("bg-muted");
    expect(html).not.toContain(SERVER_REMOTE_NOTE);
    expect(html).not.toContain(READ_ONLY_NOTE);
  });

  test("a saved address is prefilled and Reset to default is enabled", () => {
    const html = render(view(true, urlRow({ value: OWN })));
    expect(html).toContain(`value="${OWN}"`);
    expect(html).toContain(`type="button" title="Back to ${DEFAULT}">Reset to default</button>`); // no disabled attribute
  });

  test("a remote dashboard shows the address read-only with where to change it, and no actions", () => {
    const html = render(view(false, urlRow({ value: OWN })));
    expect(html).toContain(`value="${OWN}"`);
    expect(html).toContain('readOnly=""');
    expect(html).toContain('aria-readonly="true"');
    const input = /<input[^>]*class="([^"]*)"[^>]*readOnly=""/.exec(html)?.[1]?.split(" ") ?? [];
    expect(input).toEqual(expect.arrayContaining(["bg-muted", "border-dashed", "cursor-default"])); // looks locked, not like a field to type in
    expect(input).not.toContain("bg-transparent"); // the editable field's background is replaced, not stacked
    expect(html).toContain(SERVER_REMOTE_NOTE);
    expect(html).not.toContain(READ_ONLY_NOTE);
    for (const action of ["Change server", ">Reset to default<", ">Use on all remotes<", ">Save<"]) expect(html).not.toContain(action);
  });

  test("a read-only dashboard on this computer is read-only too, and says so instead of sending you to this computer", () => {
    const html = render(view(true), false);
    expect(html).toContain('readOnly=""');
    expect(html).toContain(READ_ONLY_NOTE);
    expect(html).not.toContain(SERVER_REMOTE_NOTE);
    expect(html).not.toContain(">Use on all remotes<");
  });

  test("while loading it says so", () => {
    expect(render(undefined)).toContain("Loading…");
  });

  test("Use on all remotes lists each remote: the address it uses now, or why not", () => {
    const results: UrlResult[] = [{ node: "noc", ok: true, url: OWN }, { node: "office", ok: false, reason: "the claude-manager release on office is too old for this; update it there" }];
    const html = renderToStaticMarkup(<UrlResults results={results} />);
    expect(html).toContain(`now uses ${OWN}`);
    expect(html).toContain("not changed: the claude-manager release on office is too old");
    expect(renderToStaticMarkup(<UrlResults results={[]} />)).toContain("No remotes are registered");
  });

  test("a refused localhost address is explained in plain words", () => {
    const err = new ApiWriteError("POST", "/api/feedback/remotes/url", 400, "refused", "loopback-url");
    expect(failureText(err)).toContain("localhost address");
  });
});
