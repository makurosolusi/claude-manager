import { THUMB_MAX_BYTES } from "../../people/people.types.ts";

// Pictures before they are sent: redrawn small (which drops the location and every other hidden field), with a tiny preview that
// travels inside the message. And the checks that decide whether bytes from the other side may be shown as a picture.

/** Longest edge and JPEG quality of a sent picture. */
export const PICTURE_EDGE = 2048;
const PICTURE_QUALITY = 0.85;
/** A PNG up to this size stays a PNG (sharp text of a screenshot). */
export const PNG_KEEP_BYTES = 1024 * 1024;
/** Tried in turn until the preview fits into the message. */
const THUMB_STEPS = [[480, 0.6], [360, 0.5], [280, 0.4], [180, 0.35], [96, 0.3]] as const;

export interface Size { width: number; height: number }
/** The browser's drawing, behind a seam so tests run without a canvas. */
export interface Painter {
  /** Decodes a picture, turned the right way up; rejects when the browser cannot. */
  decode(file: Blob): Promise<Size & { close?: () => void }>;
  /** Draws it at this size on white and encodes it as JPEG. */
  jpeg(picture: Size, size: Size, quality: number): Promise<Blob>;
}

const browserPainter: Painter = {
  decode: (file) => createImageBitmap(file, { imageOrientation: "from-image" }),
  async jpeg(picture, size, quality) {
    const c = Object.assign(document.createElement("canvas"), size);
    const ctx = c.getContext("2d");
    if (!ctx) throw new Error("this browser gave no canvas to draw on");
    ctx.fillStyle = "#fff"; // JPEG has no transparency: it would turn black
    ctx.fillRect(0, 0, size.width, size.height);
    ctx.drawImage(picture as ImageBitmap, 0, 0, size.width, size.height);
    return new Promise((resolve, reject) => c.toBlob((b) => (b ? resolve(b) : reject(new Error("this browser could not encode the picture"))), "image/jpeg", quality));
  },
};

/** The size with its longest edge at most `edge`; never larger than it was. */
export function fitInto({ width, height }: Size, edge: number): Size {
  const k = Math.min(1, edge / Math.max(width, height, 1));
  return { width: Math.max(1, Math.round(width * k)), height: Math.max(1, Math.round(height * k)) };
}

/** Picked or pasted as a picture. SVG is a document that can hold scripts, so it goes as a file. */
export const isPicture = (f: Pick<File, "type">): boolean => f.type.startsWith("image/") && f.type !== "image/svg+xml";

/** What a PNG needs to look right; the rest (EXIF, text, dates) is dropped. */
const PNG_KEEP = new Set(["IHDR", "PLTE", "IDAT", "IEND", "tRNS", "gAMA", "cHRM", "sRGB", "iCCP", "cICP", "sBIT", "pHYs", "acTL", "fcTL", "fdAT"]);
const PNG_HEAD = 8;
/** A PNG without its hidden fields; null when the bytes are not a whole PNG. */
export function stripPng(bytes: Uint8Array<ArrayBuffer>): Blob | null {
  if (pictureType(bytes) !== "image/png") return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const parts = [bytes.subarray(0, PNG_HEAD)];
  for (let at = PNG_HEAD; at + 12 <= bytes.length;) {
    const end = at + 12 + view.getUint32(at);
    const type = String.fromCharCode(...bytes.subarray(at + 4, at + 8));
    if (end > bytes.length) return null;
    if (PNG_KEEP.has(type)) parts.push(bytes.subarray(at, end));
    if (type === "IEND") return new Blob(parts, { type: "image/png" });
    at = end;
  }
  return null;
}

export function toBase64(bytes: Uint8Array): string {
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin);
}

async function drawThumb(picture: Size, paint: Painter): Promise<string | null> {
  for (const [edge, quality] of THUMB_STEPS) {
    const small = await paint.jpeg(picture, fitInto(picture, edge), quality);
    if (small.size <= THUMB_MAX_BYTES) return toBase64(new Uint8Array(await small.arrayBuffer()));
  }
  return null;
}

/** Ready to upload. `note`: something the owner should know before sending. */
export interface Prepared { file: File; thumb: string | null; note: string | null }

export const UNREADABLE = "This picture can't be made smaller here. It is sent as it is, with its location if it has one.";

/** A picture made ready: at most 2048 px as JPEG; a PNG under 1 MB and a GIF (which may move) keep their kind. */
export async function preparePicture(file: File, paint: Painter = browserPainter): Promise<Prepared> {
  let picture: Awaited<ReturnType<Painter["decode"]>>;
  try {
    picture = await paint.decode(file);
  } catch {
    return { file, thumb: null, note: UNREADABLE }; // a format this browser cannot read: said, and the original goes
  }
  try {
    const thumb = await drawThumb(picture, paint);
    if (file.type === "image/gif") return { file, thumb, note: null };
    if (file.type === "image/png" && file.size < PNG_KEEP_BYTES) {
      const clean = stripPng(new Uint8Array(await file.arrayBuffer()));
      if (clean) return { file: new File([clean], file.name || "picture.png", { type: "image/png" }), thumb, note: null };
    }
    const jpeg = await paint.jpeg(picture, fitInto(picture, PICTURE_EDGE), PICTURE_QUALITY);
    const name = `${(file.name || "picture").replace(/\.[^.]{1,5}$/, "")}.jpg`;
    return { file: new File([jpeg], name, { type: "image/jpeg" }), thumb, note: null };
  } catch {
    return { file, thumb: null, note: UNREADABLE }; // it opened but could not be drawn (too large for a canvas)
  } finally {
    picture.close?.();
  }
}

/** The type the first bytes say, for the four kinds that are shown; null for everything else, whatever its name claims. */
export function pictureType(b: Uint8Array): string | null {
  const ascii = (from: number, to: number) => String.fromCharCode(...b.subarray(from, to));
  if (b[0] === 0x89 && ascii(1, 4) === "PNG") return "image/png";
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return "image/jpeg";
  if (/^GIF8[79]a$/.test(ascii(0, 6))) return "image/gif";
  return ascii(0, 4) === "RIFF" && ascii(8, 12) === "WEBP" ? "image/webp" : null;
}

function jpegSize(b: Uint8Array): Size | null {
  for (let at = 2; at + 9 < b.length && b[at] === 0xff;) {
    const mark = b[at + 1]!;
    // C0-CF are the frame heads, apart from C4, C8 and CC.
    if (mark >= 0xc0 && mark <= 0xcf && mark !== 0xc4 && mark !== 0xc8 && mark !== 0xcc) return { height: (b[at + 5]! << 8) | b[at + 6]!, width: (b[at + 7]! << 8) | b[at + 8]! };
    at += 2 + ((b[at + 2]! << 8) | b[at + 3]!);
  }
  return null;
}

/** A preview from a message as an address to show, with its shape so the bubble keeps its height while it loads. Null: not a picture. */
export function thumbView(base64: string | null): { src: string; size: Size | null } | null {
  if (!base64) return null;
  let bytes: Uint8Array;
  try {
    bytes = Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
  } catch {
    return null; // not base64: no preview
  }
  const type = pictureType(bytes);
  if (!type || bytes.length > THUMB_MAX_BYTES) return null;
  const png = type === "image/png" && bytes.length > 24 ? new DataView(bytes.buffer, bytes.byteOffset) : null;
  const size = png ? { width: png.getUint32(16), height: png.getUint32(20) } : type === "image/jpeg" ? jpegSize(bytes) : null;
  return { src: `data:${type};base64,${base64}`, size: size && size.width > 0 && size.height > 0 ? size : null };
}

/** The files of a paste, or none when it is text that also comes as a picture (a copied table). A file copied in Finder brings its own name as text. */
export function pastedFiles(data: Pick<DataTransfer, "files" | "getData">): File[] {
  const files = [...data.files];
  const text = data.getData("text/plain").trim();
  return !text || files.every((f) => text.includes(f.name)) ? files : [];
}
