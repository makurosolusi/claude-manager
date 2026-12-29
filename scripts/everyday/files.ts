// The made-up documents, pictures and words of the everyday tasks; the checks compare with the same values.
import { deflateSync } from "node:zlib";

export const SHORT_LETTER = ["Halo Rina,", "Rapat kita pindah ke hari Senin pukul 10.", "Salam, Bram"];
export const LETTER = [
  "Kepada tim proyek, berikut kabar dari Budi untuk minggu ini.",
  "Budi sudah menyiapkan bahan, dan Budi akan mengirimnya kepada Budiman.",
  "Pertemuan berikutnya diadakan hari Senin di ruang rapat; Budi yang membuka.",
  "Terima kasih, salam dari Budi.",
];
export const INSERTED = "Tolong bawa laporan.";
export const FILE_WORDS = { "a.txt": "anggaran", "b.txt": "belanja" };
export const PHOTOS = [1, 2, 3, 4, 5, 6].map((n) => `foto-${n}.png`);
export const DATED = ["b.txt", "d.txt", "f.txt", "h.txt", "j.txt", "k.txt", "p.txt", "m.txt"];
export const NEWEST_TEXT = "Catatan gudang.\nKode: 7413\n";
export const BAHAN = ["daftar.txt", "rencana.txt", "catatan.txt"];
export const ARCHIVED = "catatan-lama.txt";
export const AMOUNTS = [125000, 87500, 240000, 56250, 310000, 99750];
export const ONE = "Dokumen satu: daftar pekerjaan.";
export const TWO = "Dokumen dua: daftar belanja.";

/** RTF of plain paragraphs; a phrase in `bold` is set bold where it first stands. */
export function rtf(paragraphs: string[], bold: string[] = [], picture?: { after: number; name: string }): string {
  const escape = (s: string) => s.replace(/[\\{}]/g, "\\$&").replace(/[^\x00-\x7f]/g, (c) => `\\u${c.charCodeAt(0)}?`);
  const lines = paragraphs.map((p) => bold.reduce((line, phrase) => line.replace(escape(phrase), `\\b ${escape(phrase)}\\b0 `), escape(p)));
  if (picture) lines.splice(picture.after, 0, `{{\\NeXTGraphic ${picture.name} \\width4000 \\height3000\n}\\'ac}`);
  return `{\\rtf1\\ansi\\ansicpg1252{\\fonttbl\\f0\\fswiss\\fcharset0 Helvetica;}\n\\f0\\fs28 ${lines.join("\\\n")}}\n`;
}

export type Color = [number, number, number];
export const RED: Color = [220, 30, 30];
export const YELLOW: Color = [240, 210, 30];
const BLUE: Color = [40, 90, 170];

export interface Box { x: number; y: number; w: number; h: number; color: Color }

/** An RGB PNG: one ground color and boxes on it. */
export function png(width: number, height: number, ground: Color, boxes: Box[] = []): Buffer {
  const row = width * 3 + 1;
  const raw = Buffer.alloc(row * height);
  for (const { x, y, w, h, color } of [{ x: 0, y: 0, w: width, h: height, color: ground }, ...boxes]) {
    const line = Buffer.alloc(w * 3, Buffer.from(color));
    for (let i = y; i < y + h; i++) line.copy(raw, i * row + 1 + x * 3);
  }
  const chunk = (type: string, data: Buffer) => {
    const body = Buffer.concat([Buffer.from(type), data]);
    const out = Buffer.alloc(body.length + 8);
    out.writeUInt32BE(data.length, 0);
    body.copy(out, 4);
    out.writeUInt32BE(Bun.hash.crc32(body), body.length + 4);
    return out;
  };
  const head = Buffer.alloc(13);
  head.writeUInt32BE(width, 0);
  head.writeUInt32BE(height, 4);
  head.set([8, 2, 0, 0, 0], 8);
  return Buffer.concat([Buffer.from("89504e470d0a1a0a", "hex"), chunk("IHDR", head), chunk("IDAT", deflateSync(raw)), chunk("IEND", Buffer.alloc(0))]);
}

export const photo = (n: number) => png(320, 240, [30 * n, 200 - 25 * n, 120], [{ x: 20 * n, y: 40, w: 100, h: 100, color: YELLOW }]);
export const cornerPhoto = () => png(1200, 800, BLUE, [{ x: 0, y: 0, w: 220, h: 220, color: RED }]);
export const boxPhoto = () => png(1200, 800, BLUE, [{ x: 400, y: 250, w: 400, h: 300, color: YELLOW }]);
export const bigPhoto = () => png(2400, 1600, BLUE, [{ x: 600, y: 400, w: 900, h: 700, color: YELLOW }]);
export const report = () => png(900, 600, [245, 245, 245], [120, 260, 190, 340].map((h, i) => ({ x: 120 + i * 180, y: 500 - h, w: 100, h, color: BLUE })));
