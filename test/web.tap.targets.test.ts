import { expect, test } from "bun:test";
import { createElement, type ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { EditProtection } from "../src/web/components/agent.permissions.tsx";
import { SaveTo } from "../src/web/components/claude.settings.control.tsx";
import { ProjectsModeBar } from "../src/web/components/project.tree.toolbar.tsx";
import { ReroutedLink } from "../src/web/components/reroute.badge.tsx";
import { ExpandAllButton, ViewSwitch } from "../src/web/components/roles.view.switch.tsx";
import { Button, buttonVariants } from "../src/web/components/ui/button.tsx";
import { ViewAll } from "../src/web/pages/analytics.page.tsx";

// docs/ux.md, target size: 44 px on phones (`min-h-11`, or `size-11` for a switch).
const noop = () => {};
const targets = (el: ReactElement, tag = "button|a") => renderToStaticMarkup(el).match(new RegExp(`<(?:${tag})\\b[^>]*>`, "g")) ?? [];
const TALL = /(?:^|[\s"])(?:max-sm:)?(?:min-h-11|size-11)\b/;

test("every button and link named by QA is 44 px high on phones", () => {
  const mode = { view: "tree", temp: false, hidden: false, open: null } as never;
  const all: [number, string[]][] = [
    [12, targets(createElement(ProjectsModeBar, { mode, onMode: noop, sort: "last", onSort: noop, tempCount: 1, hiddenCount: 1, onExpandAll: noop, onCollapseAll: noop }))],
    [3, targets(createElement(ViewSwitch, { value: "role", onChange: noop }))],
    [1, targets(createElement(ExpandAllButton, { allOpen: false, onClick: noop }))],
    [1, targets(createElement(EditProtection))],
    [1, targets(createElement(ViewAll, { href: "#/projects" }))],
    [1, targets(createElement(ReroutedLink, { count: 2, href: "#/sessions" }))],
    [3, targets(createElement(SaveTo, { scope: "user", hasProject: true, onChange: noop }), "label")],
  ];
  for (const [n, tags] of all) {
    expect(tags).toHaveLength(n);
    for (const tag of tags) expect(tag).toMatch(TALL);
  }
});

test("shared Button: every text size, also as a link (Agents Policy, New agent, Edit)", () => {
  for (const size of ["default", "xs", "sm", "lg"] as const) {
    expect(renderToStaticMarkup(createElement(Button, { size }, "x"))).toContain("max-sm:min-h-11");
    expect(buttonVariants({ size, variant: "outline" })).toContain("max-sm:min-h-11");
  }
});
