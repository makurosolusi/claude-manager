import { sendJson } from "@/lib/api.write.ts";
import { PEERS_PATH } from "@/lib/peers.client.ts";

// Files in a conversation with another device (server: peers.files.ts checks every byte again). The owner attaches one small
// png, jpg, txt, md or json file; a file from another device shows as plain text, or as an image only through a data URL that
// passed the server's byte check and the check here. Nothing is ever rendered as HTML.

export const PEER_FILE_MAX = 32 * 1024;
export const PEER_FILE_ACCEPT = ".png,.jpg,.jpeg,.txt,.md,.json";
const EXT_RE = /\.(png|jpe?g|txt|md|json)$/i;
const DATA_URL_RE = /^data:image\/(png|jpeg);base64,[A-Za-z0-9+/]+={0,2}$/;

export interface PeerFileUpload { name: string; b64: string }
/** A file in a thread as the server shows it to the owner. */
export interface PeerFileView { name: string; type: string; size: number; image?: string; text?: string; missing?: boolean }

/** Reads a picked file for sending; throws with the reason when it is too big or not an allowed kind (the server checks the content). */
export async function readPeerFile(f: Pick<File, "name" | "size" | "arrayBuffer">): Promise<PeerFileUpload> {
  if (!EXT_RE.test(f.name)) throw new Error("only png, jpg, txt, md and json files can be sent");
  if (f.size > PEER_FILE_MAX) throw new Error(`a file holds at most ${PEER_FILE_MAX / 1024} KiB`);
  const bytes = new Uint8Array(await f.arrayBuffer());
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return { name: f.name, b64: btoa(bin) };
}

/** The image source only when it is a png or jpeg data URL and nothing else; null otherwise. */
export const safeImageSrc = (s: unknown): string | null => (typeof s === "string" && DATA_URL_RE.test(s) ? s : null);

export const postWithFile = (thread: string, text: string, file?: PeerFileUpload) =>
  sendJson<{ id: string; notes: string[] }>("POST", `${PEERS_PATH}/post`, file ? { thread, text, file } : { thread, text }, "*");

/** One file under a message: an image, a collapsed plain-text body, or a note that it is gone. */
export function PeerFileBlock({ file }: { file: PeerFileView }) {
  const src = safeImageSrc(file.image);
  const head = `${file.name} · ${Math.max(1, Math.round(file.size / 1024))} KiB`;
  if (src) return <figure className="flex flex-col gap-1"><img src={src} alt={file.name} className="max-h-60 max-w-full rounded-md border object-contain" /><figcaption className="text-xs text-muted-foreground">{head}</figcaption></figure>;
  if (typeof file.text === "string") {
    return (
      <details className="rounded-md border px-2 py-1 text-sm">
        <summary className="cursor-pointer text-xs text-muted-foreground">{head}</summary>
        <pre className="max-h-60 overflow-auto font-mono text-xs whitespace-pre-wrap break-words">{file.text}</pre>
      </details>
    );
  }
  return <p className="text-xs text-muted-foreground">{head} · {file.missing ? "no longer stored here" : "can't be shown"}</p>;
}
