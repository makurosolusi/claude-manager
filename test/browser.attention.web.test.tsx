import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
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
    expect(tile()).not.toContain("Take over");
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
});
