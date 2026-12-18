import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { JoinPanel } from "../src/web/components/peers.invite.tsx";
import { joinBody } from "../src/web/lib/peers.client.ts";

describe("join with a code", () => {
  test("the dialog shows an unchecked 'This is one of my devices' box", () => {
    const html = renderToStaticMarkup(<JoinPanel onJoined={() => {}} onClose={() => {}} />);
    expect(html).toContain("This is one of my devices");
    expect(html).toMatch(/<input type="checkbox"(?![^>]*checked)/);
  });

  test("a #/contacts?join= link fills in the code, still not as one of my devices", () => {
    const html = renderToStaticMarkup(<JoinPanel initial="cm-link:abc" onJoined={() => {}} onClose={() => {}} />);
    expect(html).toContain('value="cm-link:abc"');
    expect(html).toMatch(/<input type="checkbox"(?![^>]*checked)/);
  });

  test("mine is sent only when ticked", () => {
    expect(joinBody("cm-link:x", false)).toEqual({ link: "cm-link:x" });
    expect(joinBody("cm-link:x", true)).toEqual({ link: "cm-link:x", mine: true });
  });
});
