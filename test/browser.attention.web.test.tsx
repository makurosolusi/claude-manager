import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { setCurrentLang } from "../src/lang/lang.ts";
import { BrowserStage } from "../src/web/components/browser.stage.tsx";
import { BrowserTile } from "../src/web/components/browser.tile.tsx";
import { needsYouReason } from "../src/web/lib/browser.view.ts";
import { session } from "./web.browser.view.test.ts";

const noop = () => {};
const tile = (over = {}) => renderToStaticMarkup(<BrowserTile session={session(over)} feed={null} staged={false} onOpen={noop} />);

describe("needs-you on the Browser page", () => {
  test("the tile shows the reason and a Take over button while the agent holds it", () => {
    const html = tile({ attention: "a CAPTCHA on login" });
    expect(html).toContain("Needs you: a CAPTCHA on login");
    expect(html).toContain("Take over");
    expect(tile({ attention: "a CAPTCHA on login", control: "owner" })).not.toContain("Needs you: ");
    const takeOvers = (html: string) => html.split(">Take over<").length - 1;
    expect(takeOvers(html)).toBe(1); // the banner's, not a second one on the card
    expect(takeOvers(tile())).toBe(1); // the card's own, without a needs-you
    expect(takeOvers(tile({ control: "owner" }))).toBe(0); // already yours
  });

  const gate = { key: "", verb: "click", name: "Log in", at: 1, answer: null };

  test("a held click shows its question with Answer and needs the owner, also while the owner holds the browser", () => {
    for (const control of ["agent", "owner"] as const) {
      const html = tile({ gate, control });
      expect(html).toContain('title="May I click Log in?">Needs you: May I click Log in?');
      expect(html).toContain("line-clamp-2");
      expect(html).toContain(">Answer<");
      expect(html).toMatch(/Needs you<\/span>/);
    }
    expect(tile({ gate: { ...gate, name: "" } })).toContain("Needs you: May I click this?");
    setCurrentLang("id");
    expect(tile({ gate })).toContain("Boleh saya klik Log in?");
    expect(tile({ gate: { ...gate, name: "" } })).toContain("Boleh saya klik ini?");
    setCurrentLang("en");
    const gone = tile({ gate: null });
    expect(gone).not.toContain("May I click");
    expect(gone).not.toContain(">Answer<");
  });

  test("attention alone keeps Take over and Hand over, with no Answer", () => {
    expect(tile({ attention: "a CAPTCHA" })).not.toContain(">Answer<");
    expect(tile({ attention: "a CAPTCHA", control: "owner", startedBy: "owner", attached: { callerId: null, agent: "coder" } })).toContain(">Hand over<");
  });

  test("the reason only while the agent waits for a take over", () => {
    expect(needsYouReason(session({ attention: "x" }))).toBe("x");
    expect(needsYouReason(session({ attention: "x", headed: true }))).toBeNull();
    expect(needsYouReason(session())).toBeNull();
  });

  test("the stage repeats the reason and asks for a hand back while the owner drives", () => {
    const html = renderToStaticMarkup(<BrowserStage session={session({ attention: "a CAPTCHA", control: "owner" })} feed={null} now={0} error={null} onClose={noop} />);
    expect(html).toContain("Needs you: a CAPTCHA");
    expect(html).toContain("Hand back when you are done");
  });

  test("a site's question stands in its box only, not again in the line with the server's English words", () => {
    const ask = { id: "p1", origin: "https://example.com", wants: ["camera" as const], at: 1, computer: "mac" };
    const html = renderToStaticMarkup(<BrowserStage session={session({ ask, attention: "example.com wants the camera" })} feed={null} now={0} error={null} onClose={noop} />);
    expect(html.split('role="alertdialog"').length).toBe(2);
    expect(html).not.toContain("Needs you: ");
    expect(html).not.toContain("example.com wants the camera");
  });
});
