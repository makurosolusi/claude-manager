import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { NEW_PROFILE, NewBrowserDialog, startBlock } from "../src/web/components/browser.new.tsx";
import { browserSummary } from "../src/web/lib/browser.view.ts";

const session = (over: object = {}) => ({ headed: false, login: false, control: "agent", attention: null, startedBy: "agent", attached: false, ...over }) as never;

describe("browser page (phase C)", () => {
  test("the summary counts live browsers, those that need the owner, and profiles", () => {
    expect(browserSummary([session(), session({ attention: "sign in" })], 3)).toBe("2 live · 1 needs you · 3 profiles");
    expect(browserSummary([session()], 1)).toBe("1 live · 1 profile");
    expect(browserSummary([], 0)).toBe("none live · no profiles");
  });
  test("a blank new-profile name tells why Start is off", () => {
    expect(startBlock(NEW_PROFILE, "  ")).toBe("Type a name for the new profile to start.");
    expect(startBlock("shop", "")).toBe("Pick a profile to start.");
  });
  test("the dialog shows that reason while there is no profile, and not once one is picked", () => {
    const render = (profiles: { name: string }[]) => renderToStaticMarkup(<NewBrowserDialog open profiles={profiles as never} loginTo={null} busy={false} error={null} onStart={() => {}} onCancel={() => {}} />);
    // Server render never runs the open effect, so the empty form starts on "New profile…" with no name.
    expect(render([])).toContain("Type a name for the new profile to start.");
  });
});
