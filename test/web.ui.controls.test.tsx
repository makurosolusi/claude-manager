import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { RemoteSkeleton } from "../src/web/components/remote.skeleton.tsx";
import { IconButton, IconBar } from "../src/web/components/ui/icon.button.tsx";
import { Select } from "../src/web/components/ui/select.tsx";
import { Skeleton, SkeletonBar } from "../src/web/components/ui/skeleton.tsx";
import { isCut, Truncate, TruncateView } from "../src/web/components/ui/truncate.tsx";
import { IconButton as HeaderIconButton } from "../src/web/components/workspace.header.tsx";
import { IconButton as PanelIconButton, Skeleton as PanelSkeleton } from "../src/web/components/workspace.panel.ui.tsx";
import { cn } from "../src/web/lib/cn.ts";

const html = (el: React.ReactElement) => renderToStaticMarkup(el);

describe("IconButton", () => {
  test("hit-sized (touch on phones), named, with the focus ring", () => {
    const out = html(<IconButton label="Refresh">x</IconButton>);
    expect(out).toContain('aria-label="Refresh"');
    expect(out).toContain('type="button"');
    expect(out).toContain("size-hit");
    expect(out).toContain("max-sm:size-touch");
    expect(out).toContain("focus-ring");
  });
  test("the tooltip shows the label and the shortcut; the shortcut is also aria-keyshortcuts", () => {
    const out = html(<IconButton label="Hide files" kbd="⌘⇧B">x</IconButton>);
    expect(out).toContain('aria-keyshortcuts="Meta+Shift+B"');
    expect(out).toMatch(/role="tooltip"[^>]*>.*Hide files.*<kbd[^>]*>⌘⇧B<\/kbd>/);
  });
  test("pressed sets aria-pressed; a plain action has none", () => {
    expect(html(<IconButton label="A" pressed>x</IconButton>)).toContain('aria-pressed="true"');
    expect(html(<IconButton label="A" pressed={false}>x</IconButton>)).toContain('aria-pressed="false"');
    expect(html(<IconButton label="A">x</IconButton>)).not.toContain(" aria-pressed=");
  });
  test("a caller size beats the default, because cn knows the token sizes", () => {
    expect(cn("size-hit max-sm:size-touch", "size-6 max-sm:size-11")).toBe("size-6 max-sm:size-11");
    expect(html(<IconButton label="A" className="size-6">x</IconButton>)).not.toContain("size-hit");
  });
  test("IconBar spaces buttons with gap-1", () => {
    expect(html(<IconBar aria-label="Tools">x</IconBar>)).toContain('class="flex items-center gap-1"');
  });
  test("the two old exports are the new one", () => {
    expect(HeaderIconButton).toBe(IconButton);
    expect(PanelIconButton).toBe(IconButton);
    expect(PanelSkeleton).toBe(Skeleton);
  });
});

describe("Truncate", () => {
  test("isCut compares the text width with the box", () => {
    expect(isCut({ scrollWidth: 300, clientWidth: 120 })).toBe(true);
    expect(isCut({ scrollWidth: 120, clientWidth: 120 })).toBe(false);
  });
  test("a text that fits has no tooltip; a cut one gets the full text in a tooltip", () => {
    const fits = html(<TruncateView text="short" cut={false} />);
    expect(fits).toContain("truncate");
    expect(fits).not.toContain('role="tooltip"');
    const cut = html(<TruncateView text="a very long name" cut />);
    expect(cut).toMatch(/role="tooltip"[^>]*>a very long name</);
  });
  test("before it is measured the component renders the plain one-line text", () => {
    expect(html(<Truncate>hello</Truncate>)).toBe('<span class="block truncate">hello</span>');
  });
});

describe("Select", () => {
  const out = html(<Select label="Sort by" defaultValue="b" className="w-40"><option value="a">A</option><option value="b">B</option></Select>);
  test("a native select named by its label, at hit height with the input border", () => {
    expect(out).toContain("<select");
    expect(out).toContain('aria-label="Sort by"');
    expect(out).toContain("h-hit");
    expect(out).toContain("border-input");
    expect(out).toContain("rounded-md");
    expect(out).toContain("focus-ring");
    expect(out).toContain('<option value="b" selected="">B</option>');
  });
  test("className goes on the wrapper so a width can be set", () => {
    expect(out.startsWith('<span class="relative inline-flex min-w-0 w-40"')).toBe(true);
  });
});

describe("Skeleton", () => {
  test("announces its label once and draws one bar per row", () => {
    const out = html(<Skeleton label="Loading files" rows={3} />);
    expect(out).toContain('role="status"');
    expect(out).toContain("Loading files");
    expect(out.match(/animate-pulse/g)).toHaveLength(3);
  });
  test("SkeletonBar is hidden from screen readers and still under reduced motion", () => {
    expect(html(<SkeletonBar className="h-4" />)).toContain('aria-hidden="true"');
    expect(html(<SkeletonBar />)).toContain("motion-safe:animate-pulse");
  });
  test("RemoteSkeleton is built from the same bars", () => {
    const out = html(<RemoteSkeleton />);
    expect(out.match(/bg-muted/g)).toHaveLength(4);
    expect(out).toContain("motion-safe:animate-pulse");
  });
});
