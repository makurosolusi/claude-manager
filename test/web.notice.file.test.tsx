// T-1425 trial: a file chip on a notice opens in the Files panel like other files in the chat do, by its path inside the project.
// The panel refuses absolute paths (server/workspace.path.ts `confine`), and the app's own note carries an absolute one.
import { expect, test } from "bun:test";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { clashNote } from "../src/since/since.host.ts";
import { NoticeCard } from "../src/web/components/chat.notice.tsx";
import { PathContext } from "../src/web/lib/chat.paths.context.ts";
import { projectPath } from "../src/web/lib/project.path.ts";
import { installTinyDom, press, tinyBox } from "./tiny.dom.helpers.ts";

test("a file inside the project opens by its relative path", async () => {
  const root = "/Users/x/Projects/shop";
  const text = clashNote({ file: `${root}/test/web.ideas.read.test.ts`, taskIds: [] }, ["helper coder (a1b2c3d4e5f60718)", "helper tester (b7c8d9e0f1a2b3c4)"]);
  const opened: string[] = [];
  const restoreDom = installTinyDom();
  const box = tinyBox();
  const react = createRoot(box);
  try {
    flushSync(() => react.render(
      <PathContext.Provider value={{ root, onOpenFile: (path) => void opened.push(path) }}>
        <NoticeCard text={text} at={null} />
      </PathContext.Provider>,
    ));
    press(box, "web.ideas.read.test.ts");
    expect(opened).toEqual(["test/web.ideas.read.test.ts"]);
  } finally {
    flushSync(() => react.unmount());
    await Bun.sleep(20); // React's scheduler looks at `window` once after the last unmount
    restoreDom();
  }
});

test("a path is cut to the project, or refused when it leaves it", () => {
  expect(projectPath("/a/shop/src/x.ts", "/a/shop/")).toBe("src/x.ts");
  expect(projectPath("src/x.ts", "/a/shop")).toBe("src/x.ts");
  expect(projectPath("C:\\a\\shop\\src\\x.ts", "C:\\a\\shop")).toBe("src/x.ts");
  for (const path of ["/a/shop2/x.ts", "/a/other/x.ts", "/a/shop", "/a/shop/../x.ts", "../x.ts", "~/x.ts", "D:\\x.ts"]) expect(projectPath(path, "/a/shop")).toBeNull();
  expect(projectPath("src/x.ts", undefined)).toBeNull();
});

test("a file outside the project, or with no project known, is a plain chip", () => {
  const chip = (root: string | undefined) => renderToStaticMarkup(
    <PathContext.Provider value={{ root, onOpenFile: () => {} }}>
      <NoticeCard text={clashNote({ file: "/a/shop2/x.ts", taskIds: [] }, ["helper coder (a1b2c3d4e5f60718)"])} at={null} />
    </PathContext.Provider>,
  );
  for (const html of [chip("/a/shop"), chip(undefined)]) {
    expect(html).toContain('title="/a/shop2/x.ts"');
    expect(html).not.toContain('aria-label="x.ts"');
  }
});

test("at 320 px the Details button is its chevron, still named and wide enough to tap", () => {
  const html = renderToStaticMarkup(<NoticeCard text={clashNote({ file: "src/x.ts", taskIds: [] }, ["helper coder (a1b2c3d4e5f60718)"])} at={null} />);
  expect(html).toMatch(/<span class="max-\[22\.5rem\]:sr-only">Details<\/span>/);
  for (const cls of ["max-[22.5rem]:h-4", "max-[22.5rem]:after:-inset-x-2.5", "max-sm:after:-bottom-6"]) expect(html).toContain(cls);
});
