import { randomUUID } from "node:crypto";
import { CliError } from "../cli.error.ts";
import type { HostHandler, HostHandlers } from "../host/host.socket.ts";
import type { CallbackGrant, PhotoDeps, TelegramPhotos } from "./telegram.contracts.ts";
import type { TelegramGate } from "./telegram.gate.ts";
import { sendPhoto } from "./telegram.outbox.ts";
import { readScreenshot, type ScreenshotFile } from "./telegram.photo.file.ts";
import { clipText } from "./telegram.text.ts";
import { TgApiError, type OutItem } from "./telegram.types.ts";
import type { TelegramPhotoVerbs } from "./telegram.verbs.types.ts";

// Screenshots to the owner (`telegram.photo`). The main manager names a file; it is checked (telegram.photo.file.ts) and,
// by default (`send`) the picture goes out at once, no button: safety comes from limits (allowed folders, secret paths
// refused, PHOTOS_PER_HOUR, PHOTO_MAX_BYTES then a document, the masked caption). In `ask` mode, an opt-in, the owner first
// gets Send / Discard buttons. Only the file's name and size are shown or logged and its bytes are never stored: a Send
// reads the file again and sends only when it is still the same file (device, inode, size and mtime). The policy hook
// denies workers the command and the tool (`worker:owner-channel`), but not a script file that wraps it, and this host
// cannot tell a worker from its main session (they share the session id): the limits above are the guard (docs/policy.md).

/** Telegram's sendPhoto limit; a larger file goes as a document. */
export const PHOTO_MAX_BYTES = 10 * 1024 * 1024;
/** Screenshots sent or asked about per rolling hour. */
export const PHOTOS_PER_HOUR = 30;
/** Screenshots waiting for the owner's Send at once. */
export const PHOTO_ASKS_MAX = 10;
/** How long Send / Discard stay valid. */
export const PHOTO_ASK_TTL_MS = 30 * 60_000;
/** One upload's timeout; two fit in the host call timeout of `telegram.photo` (host.client.ts). */
export const PHOTO_UPLOAD_TIMEOUT_MS = 45_000;
const HOUR_MS = 3_600_000;
const FORBIDDEN = 403;
const TOO_MANY = 429;

/** A screenshot waiting for the owner: the file as checked, never its bytes. */
interface Ask {
  path: string;
  file: Pick<ScreenshotFile, "dev" | "ino" | "size" | "mtimeMs" | "name">;
  caption: string;
  managerId: string;
  expiresAt: number;
  /** A video or animation (`telegram.video`), not a still image. */
  video: boolean;
}

type PhotoResult = TelegramPhotoVerbs["telegram.photo"]["result"];
type PhotoSentAs = Extract<PhotoResult, { status: "sent" }>["as"];

const msg = (err: unknown) => (err instanceof Error ? err.message : String(err));
const sizeText = (n: number) => (n >= 1024 * 1024 ? `${(n / 1024 / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`);

/** `route`: the gate judges a picture before it is uploaded or asked about; default: everything goes out. */
export function createPhotos(d: PhotoDeps & { route?: TelegramGate["route"] }): TelegramPhotos {
  const asks = new Map<string, Ask>();
  const recent: number[] = [];
  const read = (path: string, video: boolean) => {
    const s = d.settings();
    return readScreenshot(path, s.screenshotDirs, { video, defaults: s.screenshotDefaults, projects: s.screenshotDefaults ? projectFolders() : undefined, appDir: d.appDir, home: d.home, log: d.log });
  };
  // The project list is a bonus on top of the other default folders: when it cannot be read, say so once and send from the rest.
  const projectFolders = (): string[] | undefined => {
    try {
      return d.projects?.();
    } catch (err) {
      d.log(`telegram: project folders skipped for this screenshot: ${msg(err)}`);
      return undefined;
    }
  };

  /** Refuses when screenshots are off or there is nobody to send to. */
  function ready(): void {
    if (d.settings().screenshots === "off") throw new CliError("screenshots are off; the owner turns them on in Settings › Telegram", 1, "conflict", "screenshots-off");
    if (!d.api()) throw new CliError("Telegram has no usable bot token", 1, "conflict");
    if (!d.owner()) throw new CliError("Telegram is not paired with the owner yet", 1, "conflict");
  }

  /** Sends the file (`send`), then keeps it in the conversation history. */
  async function deliver(managerId: string, f: ScreenshotFile, caption: string, video = false): Promise<{ messageId: number; as: PhotoSentAs }> {
    const sent = await send(f, caption, video);
    const kept = { ...sent, name: f.name, bytes: f.size, mime: f.mime, data: f.bytes, caption, managerId };
    d.record?.(kept);
    return sent;
  }

  /** Sends as a photo up to PHOTO_MAX_BYTES (a 400, e.g. its dimensions, is retried once as a file), else as a file. */
  async function send(f: ScreenshotFile, caption: string, video = false): Promise<{ messageId: number; as: PhotoSentAs }> {
    const deps = { api: d.api, chatId: () => d.owner()?.chatId ?? null, redact: d.redact };
    const blob = new Blob([f.bytes], { type: f.mime });
    const o = { filename: f.name, silent: d.quiet(d.now()), timeoutMs: PHOTO_UPLOAD_TIMEOUT_MS };
    // A video is up to the bot limit (50 MB, checked when the file was read); a still image is sent as a photo only up to PHOTO_MAX_BYTES.
    if (video || f.size <= PHOTO_MAX_BYTES) {
      const as = !video ? "photo" : f.mime === "image/gif" || f.mime === "image/webp" ? "animation" : "video";
      try {
        return { messageId: await sendPhoto(deps, blob, caption, { ...o, ...(video ? { method: as === "video" ? "sendVideo" : "sendAnimation" } : {}) }), as };
      } catch (err) {
        if (!(err instanceof TgApiError && err.code === 400)) throw new CliError(`sending the screenshot ${f.name} failed: ${msg(err)}`, 1, "server");
        d.log(`telegram: ${f.name} (${sizeText(f.size)}) refused as a photo (${err.description}); sending it as a file`);
      }
    }
    try {
      return { messageId: await sendPhoto(deps, blob, caption, { ...o, method: "sendDocument" }), as: "document" };
    } catch (err) {
      throw new CliError(`sending the screenshot ${f.name} as a file failed: ${msg(err)}`, 1, "server");
    }
  }

  function prune(now: number): void {
    while (recent.length && now - recent[0]! >= HOUR_MS) recent.shift();
    for (const [id, a] of asks) if (a.expiresAt <= now) asks.delete(id);
  }

  /** One handler for `telegram.photo` and `telegram.video`: the same guards, limit and send / ask mode; `video` only changes the file checks and the Telegram method. */
  const handle = async (a: { managerId: string; path: string; caption?: string }, video: boolean): Promise<PhotoResult> => {
    const managerId = typeof a?.managerId === "string" ? a.managerId : "";
    const m = managerId ? d.managers().find((x) => x.id === managerId || x.sessionId === managerId) : undefined;
    if (!m) throw new CliError(`only a manager chat of this host may send a ${video ? "video" : "screenshot"}`, FORBIDDEN, "invalid", "not-a-manager");
    if (a.caption !== undefined && typeof a.caption !== "string") throw new CliError("caption must be text");
    ready();
    const now = d.now();
    prune(now);
    if (recent.length >= PHOTOS_PER_HOUR) throw new CliError(`at most ${PHOTOS_PER_HOUR} screenshots an hour; try again later`, TOO_MANY, "conflict", "rate-limited");
    const f = read(String(a.path ?? ""), video);
    const caption = clipText(a.caption ?? "");
    const send = d.settings().screenshots === "send";
    if (!send && asks.size >= PHOTO_ASKS_MAX) throw new CliError(`${PHOTO_ASKS_MAX} screenshots already wait for the owner's answer`, TOO_MANY, "conflict", "rate-limited");
    // One line, so the bundle shows the caption with the file's name.
    const line = [f.name, caption.replace(/\s+/g, " ").trim()].filter(Boolean).join(": ");
    const item: OutItem = { kind: "done", managerId: m.id, urgent: true, text: line };
    const routed: ReturnType<TelegramGate["route"]> = d.route?.(item) ?? { via: "direct", item };
    if (routed.via === "central") {
      recent.push(now);
      d.log(`telegram: ${video ? "video" : "screenshot"} ${f.name} kept for Central, not uploaded, for ${d.nameOf(m.id)}`);
      return { status: "to-central" };
    }
    // What the gate put in front of the line names the sender; it goes above the caption.
    const shown = clipText(`${routed.item.text.slice(0, routed.item.text.length - line.length)}${caption}`.trimEnd());
    if (send) {
      recent.push(now);
      const sent = await deliver(m.id, f, shown, video);
      routed.sent?.();
      d.log(`telegram: ${video ? "video" : "screenshot"} ${f.name} (${sizeText(f.size)}) sent as a ${sent.as} for ${d.nameOf(m.id)}`);
      return { status: "sent", ...sent };
    }
    const id = randomUUID();
    const expiresAt = now + PHOTO_ASK_TTL_MS;
    const button = (text: string, action: "photo.send" | "photo.discard") => ({ text, callback_data: d.issue(action, id, PHOTO_ASK_TTL_MS) });
    const text = `${d.nameOf(m.id)} wants to send you a ${video ? "video" : "screenshot"}: ${f.name} (${sizeText(f.size)}).${caption ? `\nCaption: ${caption}` : ""}`;
    if (!d.push({ kind: "approvals", managerId: m.id, urgent: true, why: "ask", dedupe: `photo:${id}`, text, buttons: [[button("Send", "photo.send"), button("Discard", "photo.discard")]] })) {
      throw new CliError("the owner's Telegram settings do not take approval messages, so nobody can say Send; nothing was sent", 1, "conflict");
    }
    recent.push(now);
    asks.set(id, { path: f.real, file: { dev: f.dev, ino: f.ino, size: f.size, mtimeMs: f.mtimeMs, name: f.name }, caption: shown, managerId: m.id, expiresAt, video });
    return { status: "asked", expiresAt: new Date(expiresAt).toISOString() };
  };
  const photo: HostHandler<"telegram.photo"> = (a) => handle(a, false);
  const videoClip: HostHandler<"telegram.video"> = (a) => handle(a, true);

  async function answer(g: CallbackGrant, by: string): Promise<string> {
    const ask = asks.get(g.target);
    asks.delete(g.target);
    if (!ask || ask.expiresAt <= d.now()) return "This screenshot request expired; nothing was sent.";
    if (g.action === "photo.discard") return "Discarded; nothing was sent.";
    try {
      ready();
      const f = read(ask.path, ask.video);
      if (f.dev !== ask.file.dev || f.ino !== ask.file.ino || f.size !== ask.file.size || f.mtimeMs !== ask.file.mtimeMs) return "The file changed after the request; nothing was sent.";
      const sent = await deliver(ask.managerId, f, ask.caption, ask.video);
      d.log(`telegram: ${ask.video ? "video" : "screenshot"} ${f.name} (${sizeText(f.size)}) sent as a ${sent.as} after ${by} tapped Send`);
      return "Sent.";
    } catch (err) {
      d.log(`telegram: screenshot ${ask.file.name} was not sent after ${by} tapped Send: ${msg(err)}`);
      return `Not sent: ${msg(err)}`;
    }
  }

  const handlers: { [V in keyof TelegramPhotoVerbs]: HostHandler<V> } = { "telegram.photo": photo, "telegram.video": videoClip };
  return { handlers: handlers as HostHandlers, answer };
}
