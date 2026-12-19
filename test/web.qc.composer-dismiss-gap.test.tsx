import { expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { MessageList } from "../src/web/components/manager.chat.list.tsx";
import type { Earlier } from "../src/web/components/manager.session.actions.tsx";
import { emptyView } from "../src/web/components/manager.session.model.tsx";
import { NotConfirmedError, whyOf } from "../src/web/lib/managers.client.ts";

// QC T-442 (visual, 1440 and 390 px): "...before sending it again.Dismiss" runs the sentence into the Dismiss link.
// This test FAILS on purpose until a gap (space, margin class or flex gap) separates the two.
test("QC: 'Not confirmed' text and its Dismiss link are not glued together", () => {
  const earlier: Earlier = { items: [], before: null, loading: false, error: null };
  const html = renderToStaticMarkup(createElement(MessageList, {
    view: emptyView(), earlier, onLoadEarlier: () => {}, onDismissPending: () => {}, hasTranscript: true,
    pending: [{ key: "a", text: "hi", error: whyOf(new NotConfirmedError()), unconfirmed: true }],
  }));
  // A gap is either a text space before the button or an ml-2 margin on the button itself.
  expect(html).not.toMatch(/again\.<button(?![^>]*\bml-2\b)/);
});
