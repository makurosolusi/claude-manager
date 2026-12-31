import {
  CHAT_PAGE, type ChatPage, type ChatReadAnswer, type ChatSendAnswer, type ChatSendBody, type ChatsError, type ChatsState, type LinkBody,
} from "../../chats/chats.types.ts";
import { getSession, loadSession } from "./api.write.ts";
import { CHATS_SAY } from "./chats.say.ts";
import { troubleOf, type Trouble } from "./people.client.ts";
import { clock } from "./people.words.ts";
import { apiJson, FilesError, whyFailed } from "./workspace.files.ts";

// The page's calls to /api/chats, the owner's own Telegram conversations. Every one carries the page token, reads and pictures too.

export const CHATS_PATH = "/api/chats";
const chatPath = (chat: string, rest = ""): string => `${CHATS_PATH}/${encodeURIComponent(chat)}${rest}`;
const WRITE = { "If-Match": "*" };

/** What the store needs from the server (tests pass their own). */
export interface ChatsApi {
  state(): Promise<ChatsState>;
  page(chat: string, before?: number): Promise<ChatPage>;
  send(chat: string, body: ChatSendBody): Promise<ChatSendAnswer>;
  read(chat: string, upTo: number): Promise<ChatReadAnswer>;
  link(body: LinkBody): Promise<ChatsState>;
  password(password: string): Promise<ChatsState>;
  unlink(): Promise<ChatsState>;
  avatar(chat: string, version: string): Promise<Blob>;
  /** `file`: a photo's file id, "<chat>/<message>". */
  photo(file: string): Promise<Blob>;
}

const token = async (): Promise<string> => (getSession() ?? (await loadSession())).token ?? "";

async function picture(url: string): Promise<Blob> {
  let res: Response;
  try {
    res = await fetch(url, { cache: "no-store", headers: { "X-CM-Token": await token() } });
  } catch (cause) {
    throw new FilesError("GET", url, 0, "The dashboard did not answer", "network", { cause: String(cause) });
  }
  if (res.ok) return res.blob();
  const err = (await res.json().catch(() => ({}))) as Partial<ChatsError>; // no JSON: the status alone says it
  throw new FilesError("GET", url, res.status, err.error ?? `The dashboard answered ${res.status}`, err.code);
}

export const chatsApi: ChatsApi = {
  state: () => apiJson("GET", CHATS_PATH),
  page: (chat, before) => apiJson("GET", chatPath(chat, `?limit=${CHAT_PAGE}${before === undefined ? "" : `&before=${before}`}`)),
  send: (chat, json) => apiJson("POST", chatPath(chat, "/send"), { json, headers: WRITE }),
  read: (chat, upTo) => apiJson("POST", chatPath(chat, "/read"), { json: { upTo }, headers: WRITE }),
  link: (json) => apiJson("POST", `${CHATS_PATH}/link`, { json, headers: WRITE }),
  password: (password) => apiJson("POST", `${CHATS_PATH}/password`, { json: { password }, headers: WRITE }),
  unlink: () => apiJson("DELETE", `${CHATS_PATH}/link`, { headers: WRITE }),
  avatar: (chat, version) => picture(chatPath(chat, `/avatar?v=${encodeURIComponent(version)}`)),
  photo: (file) => {
    const cut = file.lastIndexOf("/");
    return picture(chatPath(file.slice(0, cut), `/photo/${encodeURIComponent(file.slice(cut + 1))}`));
  },
};

/** absent: this page may not see the conversations at all, so the card stays as it is without them. watched: hidden while an agent's browser is open. */
export type ChatsTrouble = Trouble | { kind: "absent" } | { kind: "watched" };

/** "network": the dashboard did not answer. */
export const codeOf = (e: unknown): ChatsError["code"] | "network" | undefined => (e instanceof FilesError ? (e.code as ChatsError["code"] | "network" | undefined) : undefined);

/** 409: he asked while an agent's browser is open; 403: the asker is an agent itself. */
export const chatsTroubleOf = (e: unknown): ChatsTrouble => (codeOf(e) !== "agent" ? troubleOf(e) : (e as FilesError).status === 409 ? { kind: "watched" } : { kind: "absent" });

/** Why a message was not sent, in the owner's words. */
export function sendFailed(e: unknown): string {
  const t = CHATS_SAY();
  switch (codeOf(e)) {
    case "wait": {
      const until = (e as FilesError).body.until;
      return typeof until === "number" ? t.sendWait(clock(until)) : t.waitSoon;
    }
    case "offline": return t.sendOffline;
    case "too-long": return t.tooLong;
    case "no-write": return t.onlyAdmins;
    case "agent": return t.sendWatched;
    default: return whyFailed(e);
  }
}
