// A chat or note picture made smaller before it goes up. A large PNG or JPEG gets a copy of the same pixel size, so it goes up fast
// on a lossy link; whenever no clearly smaller copy can be made, the original is sent and the user hears nothing. A picture that is
// still over the limit after that is scaled down until it fits.
import { imageNotShrunkText, MAX_IMAGE_BYTES } from "../../workspace.limits.ts";
import { shrinkFactor } from "./screenshot.annotate.ts";

/** Up to this size a picture goes as it is: small logos and icons stay exact. */
const AS_IS_BYTES = 150 * 1024;
/** A copy has to be at most this share of the original to be worth its loss. */
const WORTH_RATIO = 0.8;
const QUALITY = 0.9;
/** The chip must not wait on an encoder that hangs. */
const ENCODE_LIMIT_MS = 3000;
/** Scaling down has to be done, so it may take longer than the copy that is only a shortcut. */
const SHRINK_LIMIT_MS = 20_000;
const SHRINK_STEPS = 6;
/** Above these an iPhone gives an empty canvas, and WebP cannot hold a longer side. */
const CANVAS_MAX_AREA = 16_777_216;
const CANVAS_MAX_SIDE = 16_383;

/** The browser's decoding and canvas, passed in so tests run without them. */
export interface SmallDeps {
  decode: (file: Blob, options: ImageBitmapOptions) => Promise<ImageBitmap>;
  canvas: () => HTMLCanvasElement;
  limitMs?: number;
  shrinkLimitMs?: number;
}

const BROWSER: SmallDeps = { decode: (file, options) => createImageBitmap(file, options), canvas: () => document.createElement("canvas") };

const encode = (c: HTMLCanvasElement, type: string) => new Promise<Blob | null>((resolve) => c.toBlob(resolve, type, QUALITY));

const renamed = (file: File, blob: Blob): File => {
  const ext = blob.type === "image/jpeg" ? "jpg" : "webp";
  return new File([blob], `${file.name.replace(/\.(png|jpe?g|gif|webp)$/i, "")}.${ext}`, { type: blob.type });
};

/** The largest scale (never above 1) at which a picture of this size fits a canvas. */
const canvasScale = (width: number, height: number): number => Math.min(1, CANVAS_MAX_SIDE / width, CANVAS_MAX_SIDE / height, Math.sqrt(CANVAS_MAX_AREA / (width * height)));

/** What `work` answers, or null when it takes longer than `ms`. */
async function within<T>(work: Promise<T>, ms: number): Promise<T | null> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<null>((resolve) => { timer = setTimeout(resolve, ms, null); });
  try {
    return await Promise.race([work, late]);
  } finally {
    clearTimeout(timer);
  }
}

function opaque(ctx: CanvasRenderingContext2D, width: number, height: number): boolean {
  const { data } = ctx.getImageData(0, 0, width, height);
  for (let i = 3; i < data.length; i += 4) if (data[i]! < 255) return false;
  return true;
}

async function copy(file: File, deps: SmallDeps): Promise<File | null> {
  // A rotated photo says so in a field the copy loses, so the pixels are turned upright here.
  const bitmap = await deps.decode(file, { imageOrientation: "from-image" });
  const c = deps.canvas();
  let ctx: CanvasRenderingContext2D | null;
  try {
    if (canvasScale(bitmap.width, bitmap.height) < 1) return null;
    c.width = bitmap.width;
    c.height = bitmap.height;
    ctx = c.getContext("2d");
    if (!ctx) return null;
    ctx.drawImage(bitmap, 0, 0);
  } finally {
    bitmap.close();
  }
  let blob = await encode(c, "image/webp");
  let type = "image/webp";
  // A browser that cannot write WebP answers with a PNG instead. JPEG has no transparency, so only an opaque picture may take it.
  if (blob && blob.type !== type) {
    if (!opaque(ctx, c.width, c.height)) return null;
    type = "image/jpeg";
    blob = await encode(c, type);
  }
  if (!blob || blob.type !== type || blob.size > file.size * WORTH_RATIO) return null;
  return renamed(file, blob);
}

/** `file` scaled down until it is at most `max` bytes (a GIF becomes its first frame), or null when no step gets there. */
async function shrink(file: File, bytes: number, max: number, deps: SmallDeps, stop: { late: boolean }): Promise<File | null> {
  const bitmap = await deps.decode(file, { imageOrientation: "from-image" });
  try {
    const c = deps.canvas();
    let scale = Math.min(shrinkFactor(bytes, max), canvasScale(bitmap.width, bitmap.height));
    let type = "image/webp";
    const attempt = () => {
      c.width = Math.max(1, Math.floor(bitmap.width * scale));
      c.height = Math.max(1, Math.floor(bitmap.height * scale));
      const ctx = c.getContext("2d");
      if (!ctx) throw new Error("no canvas context");
      if (type === "image/jpeg") {
        ctx.fillStyle = "#fff"; // JPEG has no transparency: clear parts would turn black
        ctx.fillRect(0, 0, c.width, c.height);
      }
      ctx.drawImage(bitmap, 0, 0, c.width, c.height);
      return encode(c, type);
    };
    for (let step = 0; step < SHRINK_STEPS && !stop.late; step++) {
      let blob = await attempt();
      if (blob && type === "image/webp" && blob.type !== type) {
        type = "image/jpeg";
        blob = await attempt();
      }
      if (!blob || blob.type !== type) return null;
      if (blob.size <= max) return renamed(file, blob);
      scale *= shrinkFactor(blob.size, max);
    }
    return null;
  } finally {
    bitmap.close();
  }
}

/** `file`, or a smaller copy of it that is at most `max` bytes. Rejects, with words for the user, only when `file` is over `max` and cannot be made to fit. */
export async function smallPicture(file: File, deps: SmallDeps = BROWSER, max: number = MAX_IMAGE_BYTES): Promise<File> {
  if (file.size <= AS_IS_BYTES) return file;
  let out = file;
  // GIF may move, and WebP is small already.
  if (file.type === "image/png" || file.type === "image/jpeg") {
    // The copy is only a shortcut: when it fails, the original goes on.
    out = (await within(copy(file, deps), deps.limitMs ?? ENCODE_LIMIT_MS).catch(() => null)) ?? file;
  }
  if (out.size <= max) return out;
  const stop = { late: false };
  let cause: unknown = new Error("no result within the limits");
  try {
    const small = await within(shrink(file, out.size, max, deps, stop), deps.shrinkLimitMs ?? SHRINK_LIMIT_MS);
    if (small) return small;
  } catch (e) {
    cause = e;
  } finally {
    stop.late = true;
  }
  throw new Error(imageNotShrunkText(file.name, file.size), { cause });
}
