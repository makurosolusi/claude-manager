import { expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { bindNote } from "../src/web/lib/app.bind.ts";
import { setCurrentLang } from "../src/lang/lang.ts";

test("the footer says where the dashboard is reachable in Indonesian", () => {
  setCurrentLang("id");
  try {
    expect(bindNote("localhost", "5755")).toBe("Hanya di komputer ini · localhost:5755");
    expect(bindNote("192.168.1.20", "5755")).toBe("Jaringan · 192.168.1.20:5755");
  } finally {
    setCurrentLang("en");
  }
});
import { couldnt, tryAgain } from "../src/web/lib/error.copy.ts";
import { NotFoundPage } from "../src/web/pages/not-found.page.tsx";
import { renderPage } from "../src/web/app.routes.tsx";

test("footer shows the address the page was opened on, not a fixed loopback", () => {
  expect(bindNote("127.0.0.1", "5755")).toBe("Local only · 127.0.0.1:5755");
  expect(bindNote("localhost", "5755")).toBe("Local only · localhost:5755");
  expect(bindNote("192.168.1.20", "5755")).toBe("Network · 192.168.1.20:5755");
  expect(bindNote("box.local", "")).toBe("Network · box.local");
});

test("errors follow \"Couldn't <verb>. <reason>. Try again.\" whatever punctuation the reason has", () => {
  expect(couldnt("load devices", "GET /api/devices failed (500)")).toBe("Couldn't load devices. GET /api/devices failed (500). Try again.");
  expect(couldnt("revoke Pixel", "token expired.")).toBe("Couldn't revoke Pixel. token expired. Try again.");
  expect(tryAgain("")).toBe("Try again.");
});

test("an unknown route renders the 404 with a link back to Workspace", () => {
  const html = renderToStaticMarkup(createElement(NotFoundPage, { path: "/nope" }));
  expect(html).toContain("Page not found");
  expect(html).toContain("/nope");
  expect(html).toContain('href="#/workspace');
  const page = renderPage({ path: "/nope", params: new URLSearchParams() }, { since: "", range: "30d", dataVersion: 0 });
  expect(renderToStaticMarkup(page as never)).toContain("Back to Workspace");
});
