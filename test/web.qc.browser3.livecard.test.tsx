import { expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { BrowserTile } from "../src/web/components/browser.tile.tsx";
import { session } from "./web.browser.view.test.ts";

// QC T-400 (qc-11): the live card names the driver as "parrot" at the top but the card's footer still says
// "Started by manager" (src/web/components/browser.tile.tsx:93 via src/web/lib/browser.view.ts:132 `Started by ${s.owner.agent}`)
// and the End button's accessible name is "End session: manager's browser" on every card (tile.tsx:94, browser.view.ts:128),
// so three cards read the same to a screen reader and the agent TYPE ("manager") is the placeholder the owner complained about.
// The same raw name heads the stage (screenshot 14-stage-1440-dark.png: "manager ... Started by manager").
// Expected: the call name (or "you") in place of the agent type.
const managers = [{ id: "ab12cd34", callName: "parrot", agent: "manager", animal: "parrot", cwd: "/Users/someone/code/shop" }];
const html = () =>
  renderToStaticMarkup(<BrowserTile session={session({ owner: { callerId: "ab12cd34", agent: "manager", task: "t" } })} feed={null} staged={false} onOpen={() => {}} onEnd={() => {}} now={10_000_000} managers={managers} />);

test("a live card does not fall back to the agent type 'manager' once the driver is known", () => {
  expect(html()).not.toContain("Started by manager");
  expect(html()).not.toContain("manager&#x27;s browser");
});
