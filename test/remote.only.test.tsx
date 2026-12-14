import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { RemoteOnlyView } from "../src/web/components/remote.only.tsx";
import { FilesError } from "../src/web/lib/workspace.files.ts";
import { isLocalOnly, parsePort } from "../src/web/lib/remote.only.ts";

const HOME_PORT = 5757; // test-only

describe("RemoteOnlyView", () => {
  test("names the machine and links to the laptop dashboard when the home port is known", () => {
    const html = renderToStaticMarkup(<RemoteOnlyView label="noc" home={HOME_PORT} />);
    expect(html).toContain("This is the noc dashboard");
    expect(html).toContain("Remotes are managed from your laptop.");
    expect(html).toContain(`href="http://127.0.0.1:${HOME_PORT}/#/remotes"`);
    expect(html).toContain("Open laptop dashboard");
  });

  test("has no link without a home port, and names the feature when given", () => {
    const html = renderToStaticMarkup(<RemoteOnlyView label="noc" home={null} what="Open folder" />);
    expect(html).not.toContain("<a ");
    expect(html).toContain("Open folder is only available on your laptop.");
  });
});

describe("isLocalOnly and parsePort", () => {
  test("only a 403 with code local-only is the refusal", () => {
    expect(isLocalOnly(new FilesError("GET", "/x", 403, "no", "local-only"))).toBe(true);
    expect(isLocalOnly(new FilesError("GET", "/x", 403, "no", "denied"))).toBe(false);
    expect(isLocalOnly(new FilesError("GET", "/x", 500, "no", "local-only"))).toBe(false);
    expect(isLocalOnly(new Error("x"))).toBe(false);
    expect(isLocalOnly(null)).toBe(false);
  });

  test("a home port is an integer 1-65535", () => {
    expect([parsePort("5757"), parsePort("65535"), parsePort("1")]).toEqual([5757, 65535, 1]);
    for (const bad of [null, "", "0", "65536", "12a", "-1", "1.5", "123456"]) expect(parsePort(bad)).toBeNull();
  });
});
