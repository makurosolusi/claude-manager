import { afterEach, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { setCurrentLang } from "../src/lang/lang.ts";
import { muteLine } from "../src/web/components/messages.mute.tsx";
import { ThreadItem } from "../src/web/components/nodes.thread.tsx";

afterEach(() => setCurrentLang("en"));

test("a machine conversation and a mute read in Indonesian", () => {
  setCurrentLang("id");
  const out = renderToStaticMarkup(<ThreadItem m={{ id: "1", dir: "out", byOwner: true, from: "me", kind: "info", title: "", body: "", at: 0 } as never} now={1000} />);
  expect(out).toContain("Anda");
  expect(muteLine(2 * 3_600_000, 0)).toBe("Dibisukan 2 jam lagi");
});
