import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { Save } from "lucide-react";
import { Button } from "../src/web/components/ui/button.tsx";

const html = (el: React.ReactElement) => renderToStaticMarkup(el);

describe("Button busy", () => {
  test("shows the act's mark in the button's colour, hides its own icon and can't be pressed", () => {
    const out = html(<Button busy="write"><Save />Saving…</Button>);
    expect(out).toContain('data-act="write"');
    expect(out).toContain("text-current");
    expect(out).toContain("[&amp;&gt;svg]:hidden");
    expect(out).toContain('aria-busy="true"');
    expect(out).toContain('disabled=""');
    expect(out.indexOf("data-act")).toBeLessThan(out.indexOf("Saving…"));
  });
  test("an icon button keeps its name and size", () => {
    const out = html(<Button size="icon" busy="look" aria-label="Refresh"><Save /></Button>);
    expect(out).toContain('aria-label="Refresh"');
    expect(out).toContain('data-size="icon"');
    expect(out).toContain('data-act="look"');
  });
  test("not busy is exactly the plain button", () => {
    const plain = html(<Button><Save />Save</Button>);
    expect(html(<Button busy={false}><Save />Save</Button>)).toBe(plain);
    expect(plain).not.toContain("aria-busy");
    expect(plain).not.toContain("data-act");
    expect(html(<Button busy={false} disabled>Save</Button>)).toContain('disabled=""');
  });
});
