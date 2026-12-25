import { afterEach, describe, expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { RefreshBanner } from "../src/web/components/workspace.refresh.tsx";
import { ManagersApiError } from "../src/web/lib/managers.client.ts";
import { setCurrentLang } from "../src/lang/lang.ts";

afterEach(() => setCurrentLang("en"));

const banner = (error: Error, list: "projects" | "chats" = "chats") => renderToStaticMarkup(createElement(RefreshBanner, { list, error, onRetry: () => {} }));
const raw = "host.sock: ENOENT";

describe("a list that could not be refreshed", () => {
  test("says nothing when the host is stopped or down: the Start banner already does", () => {
    for (const stopped of [true, false]) expect(banner(new ManagersApiError("GET", "/api/managers", 503, raw, !stopped, stopped))).toBe("");
  });
  test("otherwise a plain sentence in the reader's language, never the technical text", () => {
    const error = new ManagersApiError("GET", "/api/managers", 500, raw);
    expect(banner(error)).toContain("Could not refresh the chat list.");
    expect(banner(error, "projects")).toContain("Could not refresh the project list.");
    expect(banner(error)).toContain("Retry");
    expect(banner(error)).not.toContain("ENOENT");
    setCurrentLang("id");
    expect(banner(error)).toContain("Daftar chat tidak bisa disegarkan.");
  });
});
