import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { memo, useState } from "react";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { setCurrentLang } from "../src/lang/lang.ts";
import { fmtInt } from "../src/web/lib/format.ts";
import { serverLang, useLang } from "../src/web/lib/lang.use.ts";
import { installTinyDom, press, tinyBox } from "./tiny.dom.helpers.ts";

let restore = (): void => undefined;
beforeAll(() => { restore = installTinyDom(); });
afterAll(async () => { await Bun.sleep(20); restore(); }); // React's own scheduler still looks at `window` once after the last unmount
afterEach(() => setCurrentLang("en"));

let mounts = 0;
/** A message box: what was typed lives in its state only, as in the composer. */
function Box() {
  const [draft, setDraft] = useState(() => { mounts++; return ""; });
  return <div><button type="button" onClick={() => setDraft("halo")}>type</button><i>{draft}|{fmtInt(1234)}</i></div>;
}
const Plain = memo(() => <b>{fmtInt(1234)}</b>);
const Listening = memo(() => { useLang(); return <u>{fmtInt(1234)}</u>; });
const Page = () => { useLang(); return <div><Box /><Plain /><Listening /></div>; };

test("a change of language redraws the page under App without a remount, so a draft stays; a memo follows only with useLang()", () => {
  const box = tinyBox();
  const root = createRoot(box);
  flushSync(() => root.render(<Page />));
  flushSync(() => press(box, "type"));
  expect(box.textContent).toBe("typehalo|1,2341,2341,234");
  flushSync(() => serverLang("id"));
  expect(box.textContent).toBe("typehalo|1.2341,2341.234");
  expect(document.documentElement.lang).toBe("id");
  expect(mounts).toBe(1);
  flushSync(() => serverLang("en"));
  expect(box.textContent).toBe("typehalo|1,2341,2341,234");
  flushSync(() => root.unmount());
});
