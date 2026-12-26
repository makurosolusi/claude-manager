// Reports, events and states say when they happened and how long ago; tight rows keep the age visible.
import { afterAll, beforeAll, describe, expect, setSystemTime, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { RelativeTime } from "../src/web/components/relative.time.tsx";
import { Stamp } from "../src/web/components/stamp.tsx";
import { StaleNote } from "../src/web/components/workspace.dock.cards.tsx";

const NOW = new Date(2026, 11, 26, 15, 0);
const at = new Date(2026, 11, 26, 11, 22).toISOString();

beforeAll(() => { setSystemTime(NOW); });
afterAll(() => { setSystemTime(); });

describe("RelativeTime", () => {
  test("a roomy place shows the clock and the age", () => {
    const html = renderToStaticMarkup(<RelativeTime iso={at} clock />);
    expect(html).toContain(">11:22 AM · 3h ago</time>");
    expect(html).not.toContain("aria-label");
  });
  test("a tight row shows the age, with the full time on hover and in the label", () => {
    const html = renderToStaticMarkup(<RelativeTime iso={at} />);
    expect(html).toContain(">3h ago</time>");
    expect(html).toContain('title="Dec 26, 11:22 AM"');
    expect(html).toContain('aria-label="Dec 26, 11:22 AM · 3h ago"');
  });
  test("an unknown time says so", () => {
    expect(renderToStaticMarkup(<RelativeTime iso={null} clock />)).toContain("—");
  });
});

test("a stamp on a card shows the clock and the age", () => {
  expect(renderToStaticMarkup(<Stamp at={at} />)).toContain("11:22 AM · 3h ago");
});

test("an old card says how old it is", () => {
  const html = renderToStaticMarkup(<StaleNote what="tasks" facts={{ fail: { message: "boom", offline: false }, okAt: Date.parse(at) }} onRetry={() => {}} />);
  expect(html).toContain("11:22 AM · 3h ago");
});
