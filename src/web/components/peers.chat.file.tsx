import { useEffect, useState } from "react";
import { getSession, loadSession, sendJson } from "@/lib/api.write.ts";
import { shown } from "@/lib/inbox.thread.view.ts";
import { PEERS_PATH } from "@/lib/peers.client.ts";
import { PEERS_SAY } from "@/lib/peers.words.ts";

// Files in a conversation with another device (server: peers.files.ts checks every byte again). The owner attaches one small
// png, jpg, txt, md or json file. A thread lists only each file's reference; its bytes are fetched once, by hash, from
// GET /api/peers/files/<sha256>: an image is shown through a blob URL after its type and first bytes are checked here too, a text
// file only when the owner opens it, as plain text. Nothing is ever rendered as HTML.

export const PEER_FILE_MAX = 32 * 1024;
export const PEER_FILE_ACCEPT = ".png,.jpg,.jpeg,.txt,.md,.json";
const EXT_RE = /\.(png|jpe?g|txt|md|json)$/i;
const SHA_RE = /^[0-9a-f]{64}$/;
const PNG_SIG = [0x89, 0x50, 0x4e, 0x47];
const JPEG_SIG = [0xff, 0xd8, 0xff];

export interface PeerFileUpload { name: string; b64: string }
/** A file in a thread as the server lists it: a reference, no bytes. */
export interface PeerFileView { name: string; type: string; size: number; sha256: string }

/** Reads a picked file for sending; throws with the reason when it is too big or not an allowed kind (the server checks the content). */
export async function readPeerFile(f: Pick<File, "name" | "size" | "arrayBuffer">): Promise<PeerFileUpload> {
  if (!EXT_RE.test(f.name)) throw new Error(PEERS_SAY().badKind);
  if (f.size > PEER_FILE_MAX) throw new Error(PEERS_SAY().tooBig(PEER_FILE_MAX / 1024));
  const bytes = new Uint8Array(await f.arrayBuffer());
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return { name: f.name, b64: btoa(bin) };
}

/** True when the bytes really are a png or jpeg, as `type` says; the only way a peer's file becomes an <img>. */
export function isSafeImage(type: string, bytes: Uint8Array): boolean {
  const sig = type === "image/png" ? PNG_SIG : type === "image/jpeg" ? JPEG_SIG : null;
  return !!sig && bytes.length <= PEER_FILE_MAX && sig.every((v, i) => bytes[i] === v);
}

export const postWithFile = (thread: string, text: string, file?: PeerFileUpload) =>
  sendJson<{ id: string; notes: string[] }>("POST", `${PEERS_PATH}/post`, file ? { thread, text, file } : { thread, text }, "*");

/** A stored file's bytes and the type the server read from them. */
export async function fetchPeerFile(sha: string): Promise<{ type: string; bytes: Uint8Array }> {
  if (!SHA_RE.test(sha)) throw new Error(PEERS_SAY().notHash);
  const token = (getSession() ?? (await loadSession())).token;
  const res = await fetch(`${PEERS_PATH}/files/${sha}`, { headers: token ? { "X-CM-Token": token } : {} });
  if (!res.ok) throw new Error(res.status === 404 ? PEERS_SAY().goneFile : PEERS_SAY().answered(res.status));
  const bytes = new Uint8Array(await res.arrayBuffer());
  if (bytes.length > PEER_FILE_MAX) throw new Error(PEERS_SAY().tooLarge);
  return { type: (res.headers.get("content-type") ?? "").split(";")[0]!.trim(), bytes };
}

const sizeText = (n: number) => `${Math.max(1, Math.round(n / 1024))} KiB`;

/** An image file: fetched once, shown through a blob URL only after the check; the URL is revoked when it goes. */
function PeerImage({ file, head }: { file: PeerFileView; head: string }) {
  const [src, setSrc] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let url: string | null = null;
    let alive = true;
    fetchPeerFile(file.sha256).then((f) => {
      if (!alive) return;
      if (!isSafeImage(f.type, f.bytes) || f.type !== file.type) return setError(PEERS_SAY().cantShow);
      url = URL.createObjectURL(new Blob([f.bytes as BlobPart], { type: f.type }));
      setSrc(url);
    }, (e: unknown) => alive && setError(e instanceof Error ? e.message : String(e)));
    return () => { alive = false; if (url) URL.revokeObjectURL(url); };
  }, [file.sha256, file.type]);
  if (src) return <figure className="flex flex-col gap-1"><img src={src} alt={shown(file.name)} className="max-h-60 max-w-full rounded-md object-contain" /><figcaption className="text-xs text-muted-foreground">{head}</figcaption></figure>;
  return <p className="text-xs text-muted-foreground">{head}{error ? ` · ${error}` : ""}</p>;
}

/** A text file: its bytes are fetched only when the owner opens it, and shown as plain text. */
function PeerText({ file, head }: { file: PeerFileView; head: string }) {
  const [text, setText] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const open = () => {
    if (text !== null) return;
    fetchPeerFile(file.sha256).then((f) => setText(new TextDecoder().decode(f.bytes)), (e: unknown) => setError(e instanceof Error ? e.message : String(e)));
  };
  return (
    <details className="rounded-md bg-foreground/[0.04] px-2 py-1 text-sm" onToggle={(e) => { if ((e.currentTarget as HTMLDetailsElement).open) open(); }}>
      <summary className="cursor-pointer text-xs text-muted-foreground max-sm:flex max-sm:min-h-11 max-sm:items-center">{head}</summary>
      {error ? <p className="text-xs text-tone-danger-fg">{error}</p> : <pre className="max-h-60 overflow-auto font-mono text-xs whitespace-pre-wrap break-words">{text ?? PEERS_SAY().loading}</pre>}
    </details>
  );
}

/** One file under a message. */
export function PeerFileBlock({ file }: { file: PeerFileView }) {
  // The sender chose the name: hidden characters in it must not disguise what the file is.
  const head = `${shown(file.name)} · ${sizeText(file.size)}`;
  if (file.type === "image/png" || file.type === "image/jpeg") return <PeerImage file={file} head={head} />;
  return <PeerText file={file} head={head} />;
}

/** "plan.md · text/markdown · 3 KiB": what the owner sees of a file before letting a message through. */
export const fileLine = (f: Pick<PeerFileView, "name" | "type" | "size">): string => `${shown(f.name)} · ${f.type} · ${sizeText(f.size)}`;
