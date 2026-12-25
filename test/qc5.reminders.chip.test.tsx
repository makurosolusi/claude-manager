import { expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { DueChip } from "../src/web/components/reminder.chips.tsx";
import { Tooltip } from "../src/web/components/ui/tooltip.tsx";

// QC batch 5: at 280 px the due chip was 136.7 px in a 133 px column; max-w-full resolved against an unbounded tooltip wrapper.
test("the due chip's tooltip wrapper is bounded by its column so the chip can shrink", () => {
  const html = renderToStaticMarkup(<DueChip r={{ due: "2030-01-01T09:00:00Z", status: "open" }} now={Date.now()} />);
  const wrapper = /class="([^"]*group\/tip[^"]*)"/.exec(html)?.[1] ?? "";
  expect(wrapper).toContain("max-w-full");
  expect(wrapper).toContain("min-w-0");
  expect(html).toContain("overflow-hidden");
});

test("a suppressed tooltip never shows its bubble on hover or focus (its menu is open)", () => {
  const on = renderToStaticMarkup(<Tooltip content="x"><button>t</button></Tooltip>);
  const off = renderToStaticMarkup(<Tooltip content="x" suppressed><button>t</button></Tooltip>);
  expect(on).toContain("group-hover/tip:visible");
  expect(off).not.toContain("group-hover/tip:visible");
  expect(off).not.toContain("group-focus-within/tip:visible");
});

test("the header's More button suppresses its tooltip while its menu is open", async () => {
  const src = await Bun.file("src/web/components/workspace.header.more.tsx").text();
  expect(src).toContain('suppressed={p["aria-expanded"]}');
});

test("Open Contacts link and the Telegram checkbox rows are 44 px on touch", async () => {
  // The Contacts link is now ShowMore's "See all" (44 px on touch) or the EmptyState action.
  expect(await Bun.file("src/web/components/workspace.dock.contacts.tsx").text()).toContain('seeAll={open && !panel ? { href: inboxPartHref("/contacts") } : undefined}');
  expect(await Bun.file("src/web/components/show.more.tsx").text()).toContain("max-sm:min-h-touch");
  for (const f of ["reminders.float.list.tsx", "reminder.sheet.tsx"]) {
    expect(await Bun.file(`src/web/components/${f}`).text()).toContain("<Switch label={");
  }
  // The shared Switch carries the 44 px touch area.
  expect(await Bun.file("src/web/components/ui/switch.tsx").text()).toContain("cn(TAP,");
});
