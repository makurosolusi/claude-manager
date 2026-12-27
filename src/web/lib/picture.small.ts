// A smaller copy of a chat picture with the same pixel size, so it goes up fast on a lossy link. Whenever no clearly smaller
// copy can be made, the original is sent and the user hears nothing.

/** Up to this size a picture goes as it is: small logos and icons stay exact. */
const AS_IS_BYTES = 150 * 1024;
/** A copy has to be at most this share of the original to be worth its loss. */
const WORTH_RATIO = 0.8;
const QUALITY = 0.9;
/** The chip must not wait on an encoder that hangs. */
const ENCODE_LIMIT_MS = 3000;

/** The browser's decoding and canvas, passed in so tests run without them. */
export interface SmallDeps {
  decode: (file: Blob, options: ImageBitmapOptions) => Promise<ImageBitmap>;
  canvas: () => HTMLCanvasElement;
  limitMs?: number;
}

const BROWSER: SmallDeps = { decode: (file, options) => createImageBitmap(file, options), canvas: () => document.createElement("canvas") };

const encode = (c: HTMLCanvasElement, type: string) => new Promise<Blob | null>((resolve) => c.toBlob(resolve, type, QUALITY));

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
    c.width = bitmap.width;
    c.height = bitmap.height;
    ctx = c.getContext("2d");
    if (!ctx) return null;
    ctx.drawImage(bitmap, 0, 0);
  } finally {
    bitmap.close();
  }
  let blob = await encode(c, "image/webp");
  let ext = "webp";
  // A browser that cannot write WebP answers with a PNG instead. JPEG has no transparency, so only an opaque picture may take it.
  if (blob && blob.type !== "image/webp") {
    if (!opaque(ctx, c.width, c.height)) return null;
    blob = await encode(c, "image/jpeg");
    ext = "jpg";
  }
  if (!blob || blob.type !== (ext === "jpg" ? "image/jpeg" : "image/webp") || blob.size > file.size * WORTH_RATIO) return null;
  return new File([blob], `${file.name.replace(/\.(png|jpe?g)$/i, "")}.${ext}`, { type: blob.type });
}

/** `file`, or its smaller copy when it is a large PNG or JPEG. Never rejects. */
export async function smallPicture(file: File, deps: SmallDeps = BROWSER): Promise<File> {
  // GIF may move, and WebP is small already.
  if ((file.type !== "image/png" && file.type !== "image/jpeg") || file.size <= AS_IS_BYTES) return file;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<null>((resolve) => { timer = setTimeout(resolve, deps.limitMs ?? ENCODE_LIMIT_MS, null); });
  try {
    return (await Promise.race([copy(file, deps), late])) ?? file;
  } catch {
    return file; // the copy is only a shortcut: the original can always be sent
  } finally {
    clearTimeout(timer);
  }
}
