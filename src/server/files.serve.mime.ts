/** What the serve route sends for a file: its Content-Type and whether a browser may show it inline. */
export type ServeKind = { type: string; inline: boolean; text: boolean };

const DOWNLOAD: ServeKind = { type: "application/octet-stream", inline: false, text: false };
const IMAGE = ["png", "jpg", "jpeg", "gif", "webp", "avif", "bmp", "ico"];
const AUDIO: Record<string, string> = { mp3: "audio/mpeg", wav: "audio/wav", ogg: "audio/ogg", oga: "audio/ogg", m4a: "audio/mp4", aac: "audio/aac", flac: "audio/flac" };
const VIDEO: Record<string, string> = { mp4: "video/mp4", m4v: "video/mp4", mov: "video/quicktime", webm: "video/webm" };
const PLAIN = ["txt", "log", "json", "jsonl", "csv", "tsv", "yml", "yaml", "toml", "ini", "ts", "tsx", "js", "jsx", "mjs", "py", "rb", "go", "rs", "java", "c", "h", "cpp", "sh", "sql", "css", "diff", "patch"];
const MARKDOWN = ["md", "markdown"];

// What "Open" may hand to the system's default app: documents and media only. Scripts, apps and bundles are never opened
// (the opener would run them), whatever the preview shows; they can only be revealed in the file manager.
const OPEN_EXT = [...IMAGE, "pdf", ...Object.keys(AUDIO), ...Object.keys(VIDEO), "md", "markdown", "txt", "log", "csv", "json"];

/** True when the default app may open this file name (never a folder: the caller checks that). */
export function openable(name: string): boolean {
  return OPEN_EXT.includes(/\.([a-z0-9]+)$/i.exec(name)?.[1]?.toLowerCase() ?? "");
}

/** How the chat previews a file, or null when it only offers Open. */
export type PreviewKind = "image" | "pdf" | "audio" | "video" | "markdown" | "text";

/** The preview kind of a file name. */
export function previewOf(name: string): PreviewKind | null {
  const k = kindOf(name);
  if (!k.inline) return null;
  if (k.text) return k.type.startsWith("text/markdown") ? "markdown" : "text";
  return k.type === "application/pdf" ? "pdf" : (k.type.split("/")[0] as PreviewKind);
}

/** The serve kind of a file name; html, svg and anything unknown are downloads (never inline: they could run script in our origin). */
export function kindOf(name: string): ServeKind {
  const ext = /\.([a-z0-9]+)$/i.exec(name)?.[1]?.toLowerCase() ?? "";
  if (IMAGE.includes(ext)) return { type: ext === "jpg" ? "image/jpeg" : ext === "ico" ? "image/x-icon" : `image/${ext}`, inline: true, text: false };
  if (ext === "pdf") return { type: "application/pdf", inline: true, text: false };
  if (AUDIO[ext]) return { type: AUDIO[ext]!, inline: true, text: false };
  if (VIDEO[ext]) return { type: VIDEO[ext]!, inline: true, text: false };
  if (MARKDOWN.includes(ext)) return { type: "text/markdown; charset=utf-8", inline: true, text: true };
  if (PLAIN.includes(ext)) return { type: "text/plain; charset=utf-8", inline: true, text: true };
  return DOWNLOAD;
}
