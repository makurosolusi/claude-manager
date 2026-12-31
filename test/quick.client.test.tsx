import { expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { SentText } from "../src/web/components/pointing.chip.tsx";
import * as client from "../src/web/lib/quick.client.ts";
import { setQuickRow, stashNote, withNote } from "../src/web/lib/quick.client.ts";
import { splitPointing, stripPointing, voiceOrdersIn } from "../src/tasks/pointing.line.ts";
import { refLine, stripRef } from "../src/tasks/reply.line.ts";

// T-2373: a quick answer's note travels with his words in one form, and nothing shows or keeps it as something he said.

const CHIP = "With a note on this order";
const POINTING = 'Owner is pointing at: button "Save" on /workspace (ref button:Save)';
const bubble = (text: string) => renderToStaticMarkup(<SentText text={text}>{(said) => <p>{said}</p>}</SentText>);
/** A message as sendWorkspaceMessage builds it. */
const sent = (words: string, note: string, pointing?: string) => {
  // An id of its own: other test files leave unsent notes under "m1".
  stashNote("chip", words, note);
  return `${words}\n\n[${withNote("chip", words, pointing)}]`;
};

test("stopQuickRow stops only that chat's running row", () => {
  let stops = 0;
  const row = { managerId: "m1", turn: 1, page: "p1", heard: "buka Safari", mac: "Studio", step: null, did: [], unsure: [], end: null, stop: () => { stops++; } };
  setQuickRow(null);
  client.stopQuickRow("m1");
  setQuickRow(row);
  client.stopQuickRow("m2");
  setQuickRow({ ...row, end: { how: "done" } });
  client.stopQuickRow("m1");
  expect(stops).toBe(0);
  setQuickRow(row);
  client.stopQuickRow("m1");
  expect(stops).toBe(1);
  setQuickRow(null);
});

test("words and note: his words and the chip, no bracket; the note is the chip's title", () => {
  const text = sent("buka Safari", "Safari is open");
  expect(text).toBe("buka Safari\n\n[By voice: Safari is open]");
  const html = bubble(text);
  expect(html).toContain("<p>buka Safari</p>");
  expect(html).toContain(CHIP);
  expect(html).toContain('title="Safari is open"');
  expect(html).not.toContain("[By voice");
});

test("a note that names its order: taken out the same, the key read back, also from joined messages and after a cut", () => {
  stashNote("chip", "buka Safari", "Safari is open", "ab-12:3");
  const text = `buka Safari\n\n[${withNote("chip", "buka Safari", POINTING)}]`;
  expect(text).toStartWith("buka Safari\n\n[By voice (order ab-12:3): Safari is open]\n\n[Owner");
  expect(splitPointing(text)).toMatchObject({ text: "buka Safari", voice: "Safari is open", pointing: { label: "Save" } });
  expect(stripPointing(text)).toBe("buka Safari");
  expect(voiceOrdersIn(`${text}\n\ndua\n\n[By voice (order cd:4): done]`)).toEqual(["ab-12:3", "cd:4"]);
  expect(voiceOrdersIn("dua\n\n[By voice: done]")).toEqual([]);
  const alone = "buka Safari\n\n[By voice (order ab-12:3): Safari is open]";
  for (let cut = alone.indexOf("[") + 4; cut < alone.length; cut++) expect(stripPointing(alone.slice(0, cut))).toBe("buka Safari");
});

test("13: a typed order's line is read and taken out as the spoken one is", () => {
  stashNote("chip", "buka Safari", "Safari is open", "p:3", true);
  const text = `buka Safari\n\n[${withNote("chip", "buka Safari", POINTING)}]`;
  expect(text).toStartWith("buka Safari\n\n[On screen (order p:3): Safari is open]\n\n[Owner");
  expect(splitPointing(text)).toMatchObject({ text: "buka Safari", voice: "Safari is open" });
  expect(stripPointing(text)).toBe("buka Safari");
  expect(voiceOrdersIn(text)).toEqual(["p:3"]);
  const alone = "buka Safari\n\n[On screen (order p:3): Safari is open]";
  for (let cut = alone.indexOf("[") + 4; cut < alone.length; cut++) expect(stripPointing(alone.slice(0, cut))).toBe("buka Safari");
  for (const own of ["x\n\n[On screen: y]", "see [On screen (order p:3): y] here", "it is on screen", "a\n\n[On screen share]"]) {
    expect(splitPointing(own)).toEqual({ text: own, pointing: null, voice: null });
    expect(stripPointing(own)).toBe(own);
    expect(voiceOrdersIn(own)).toEqual([]);
  }
});

test("words, note and pointing line: his words and both chips", () => {
  const html = bubble(sent("simpan ini", "Already answered", POINTING));
  expect(html).toContain("<p>simpan ini</p>");
  expect(html).toContain(CHIP);
  expect(html).toContain("Pointing at: Save");
  expect(html).not.toContain("[By voice");
  expect(html).not.toContain("<p>[");
});

test("words only, or his own brackets: unchanged", () => {
  for (const text of ["buka Safari", "lihat\n\n[By the way: x]", "see [By voice: x] here", "[By voice: x] and more"]) {
    expect(splitPointing(text)).toEqual({ text, pointing: null, voice: null });
    expect(stripPointing(text)).toBe(text);
    expect(bubble(text)).not.toContain(CHIP);
  }
});

test("a note with quotes, a bracket and line breaks is taken out whole", () => {
  const text = sent("klik", 'Clicked "OK"] then\r\n\nstopped', POINTING);
  expect(splitPointing(text)).toMatchObject({ text: "klik", voice: 'Clicked "OK"] then stopped' });
  expect(stripPointing(text)).toBe("klik");
});

test("stored text: a note in the middle of joined messages goes alone", () => {
  expect(stripPointing(`${sent("satu", "done")}\n\ndua`)).toBe("satu\n\ndua");
});

test("a length cap inside the note leaves nothing of it", () => {
  const text = sent("buka Safari", "Safari is open on the Studio");
  for (let cut = text.indexOf("[") + 4; cut < text.length; cut++) expect(stripPointing(text.slice(0, cut))).toBe("buka Safari");
});

test("with the ref line at the end: stored text loses the note, the bubble gets it after the ref is stripped", () => {
  const text = sent("buka Safari", "Safari is open", POINTING) + refLine("ab12cd34-0000");
  expect(stripPointing(text)).toBe("buka Safari");
  expect(splitPointing(stripRef(text))).toMatchObject({ text: "buka Safari", voice: "Safari is open", pointing: { label: "Save" } });
});
