// What editing a picture from the preview needs: loading it, copying and saving the result, and the drawings kept with their results.

import { words } from "../../lang/lang.ts";
import type { History } from "@/lib/screenshot.annotate.ts";
import type { Source } from "@/lib/screenshot.render.ts";

/** An SVG has no pixels of its own: it is drawn at least this long on its long side, so edits stay sharp. */
const SVG_MIN_SIDE = 1600;
/** How many unfinished drawings are kept. */
export const KEPT_DRAWINGS = 20;

const SAY = words(
  {
    elsewhere: { edit: "editing", copy: "copying" }, refused: (doing: string) => `This picture is on another site that does not allow ${doing} it here. Download it first.`,
    noClipboard: "This browser copies pictures only on a secure address. Use Download.", noOpen: (why: string) => `Could not open this picture: ${why}`, noCopy: (why: string) => `Could not copy: ${why}`,
  },
  {
    elsewhere: { edit: "edit", copy: "menyalin" }, refused: (doing) => `Gambar ini ada di situs lain yang tidak mengizinkan ${doing} di sini. Download dulu.`,
    noClipboard: "Browser ini hanya bisa menyalin gambar di alamat aman. Pakai Download.", noOpen: (why) => `Gambar ini tidak bisa dibuka: ${why}`, noCopy: (why) => `Tidak bisa menyalin: ${why}`,
  },
);

class OtherSite extends Error {}
class NoClipboard extends Error {}

/** The words for a picture that could not be loaded (`doing`: what he wanted it for). */
export const openProblem = (e: unknown, doing: "edit" | "copy"): string => {
  const t = SAY();
  if (e instanceof OtherSite) return t.refused(t.elsewhere[doing]);
  return (doing === "copy" ? t.noCopy : t.noOpen)((e as Error).message);
};
/** The words for a copy that failed. */
export const copyProblem = (e: unknown): string => (e instanceof NoClipboard ? SAY().noClipboard : openProblem(e, "copy"));

async function decodeImage(blob: Blob, minSide: number): Promise<Source> {
  const address = URL.createObjectURL(blob);
  try {
    const img = new Image();
    img.src = address;
    await img.decode();
    // An SVG without a size of its own reports 0: it gets a square.
    const w = img.naturalWidth || SVG_MIN_SIDE, h = img.naturalHeight || SVG_MIN_SIDE;
    const scale = Math.max(1, minSide / Math.max(w, h));
    const canvas = document.createElement("canvas");
    canvas.width = Math.round(w * scale); canvas.height = Math.round(h * scale);
    canvas.getContext("2d")!.drawImage(img, 0, 0, canvas.width, canvas.height);
    return canvas;
  } catch (e) {
    throw new Error(`the browser cannot read this ${blob.type || "file"}: ${(e as Error).message}`, { cause: e });
  } finally {
    URL.revokeObjectURL(address);
  }
}

/** The picture at `url` as something to draw on. */
export async function pictureSource(url: string): Promise<Source> {
  const res = await fetch(url).catch((e: unknown) => {
    // Our own addresses are relative; a refused fetch of a full web address is the other site saying no.
    if (/^https?:/i.test(url)) throw new OtherSite(`fetch refused: ${(e as Error).message}`, { cause: e });
    throw e;
  });
  if (!res.ok) throw new Error(`the server answered ${res.status}`);
  const blob = await res.blob();
  if (blob.type.includes("svg")) return decodeImage(blob, SVG_MIN_SIDE);
  return createImageBitmap(blob).catch(() => decodeImage(blob, 0));
}

/** Puts a PNG on the clipboard. Call it inside the click: Safari accepts only a ClipboardItem built from the promise there and then. */
export function copyPng(png: Promise<Blob>): Promise<void> {
  const clipboard = globalThis.navigator?.clipboard;
  if (!clipboard?.write || typeof ClipboardItem === "undefined") return png.then(() => { throw new NoClipboard("no picture clipboard"); });
  // A browser reports a failed picture as its own vague error: awaiting it again brings out the real one.
  return clipboard.write([new ClipboardItem({ "image/png": png })]).catch(async (e: unknown) => { await png; throw e; });
}

/** The file name an edited picture is saved under. */
export const editedName = (name: string): string => `${name.replace(/\.[a-z0-9]{1,5}$/i, "").replace(/[/\\:]/g, "") || "picture"}-edited.png`;

/** Saves `blob` as a file called `name`. */
export function saveFile(blob: Blob, name: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 0);
}

/** Names a picture's bytes (cyrb53 and the length). Not a security hash; unlike `crypto.subtle` it is there on a plain http address too. */
export async function contentOf(blob: Blob): Promise<string> {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  let a = 0xdeadbeef, b = 0x41c6ce57;
  for (const byte of bytes) { a = Math.imul(a ^ byte, 2654435761); b = Math.imul(b ^ byte, 1597334677); }
  a = Math.imul(a ^ (a >>> 16), 2246822507) ^ Math.imul(b ^ (b >>> 13), 3266489909);
  b = Math.imul(b ^ (b >>> 16), 2246822507) ^ Math.imul(a ^ (a >>> 13), 3266489909);
  return `${(4294967296 * (2097151 & b) + (a >>> 0)).toString(36)}-${bytes.length}`;
}

/** A kept drawing, the picture it gives once made, and whether it was copied or downloaded. */
export interface Kept { drawing: History; taken: boolean; png?: Blob }

const kept = new Map<string, Kept>();
export const keptOf = (id: string): Kept | undefined => kept.get(id);
export const drawingOf = (id: string): History | undefined => kept.get(id)?.drawing;
export const dropDrawing = (id: string): void => { kept.delete(id); };
/** Keeps a drawing; the oldest goes when there are too many. Marks left as they were keep their picture and stay taken. */
export function keepDrawing(id: string, drawing: History, taken = false): Kept {
  const before = kept.get(id);
  const same = before?.drawing.now === drawing.now ? before : undefined;
  const entry: Kept = { drawing, taken: taken || !!same?.taken, png: same?.png };
  kept.delete(id);
  kept.set(id, entry);
  if (kept.size > KEPT_DRAWINGS) kept.delete(kept.keys().next().value!);
  return entry;
}
