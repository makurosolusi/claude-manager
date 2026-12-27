// The line over an answer names his message by its words, never by raw picture marks.
import { expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { answerLine } from "../src/web/components/workspace.answers.line.tsx";

const line = (text: string | undefined) => renderToStaticMarkup(<>{answerLine([{ uuid: "u1", about: false }], () => text)}</>).replace(/<[^>]+>/g, "");

test("marks give way to his words, stand without brackets when alone, and other brackets stay", () => {
  expect(line("[Image 1] [Image 2] tolong lihat dua gambar ini")).toBe("Answering: tolong lihat dua gambar ini");
  expect(line("[Gambar 1]")).toBe("Answering: Gambar 1");
  expect(line("[Image 1] [Image 2]")).toBe("Answering: Image 1 Image 2");
  expect(line("pakai [x] di sini")).toBe("Answering: pakai [x] di sini");
  expect(line("")).toBe("Answering an earlier message of yours");
  expect(line(undefined)).toBe("Answering an earlier message of yours");
});

test("a request's line is cleaned the same way", () => {
  const html = renderToStaticMarkup(<>{answerLine([{ uuid: "u1", about: true }], () => "[Image 1] rapikan halaman")}</>);
  expect(html).toContain("About your request: rapikan halaman");
});
