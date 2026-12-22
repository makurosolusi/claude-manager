import {
  PAGE_DEFAULT, PAGE_MAX, type ChatPatch, type ChatSummary, type FileView, type MessageView, type PeopleSettings,
} from "../../people/people.types.ts";
import { troubleOf, type PeopleApi, type Trouble } from "./people.client.ts";
import type { ShownMessage } from "./people.text.ts";
import { startVisiblePoll } from "./poll.visible.ts";
import { whyFailed } from "./workspace.files.ts";

// One copy of the chats for the whole page. The header button, the floating panel and the Inbox all read it, so it asks the server
// once however many of them are open. It asks again on a `peopleChat` event and otherwise slowly.

export const SLOW_MS = 30_000;
/** While a file moves in an open chat, or this computer's dashboard does not answer. */
export const FAST_MS = 4_000;
/** Older pages fetched at most to reach one message. */
const REACH_PAGES = 20;
/** Reads repeated at most because the owner wrote meanwhile. */
const STEADY_TRIES = 4;

export interface ThreadState {
  chat: ChatSummary | null;
  /** Oldest first; the owner's messages still on their way to the dashboard are last. */
  messages: readonly ShownMessage[];
  /** Null until the first answer. */
  firstUnread: number | null;
  loaded: boolean;
  more: boolean;
  older: boolean;
  trouble: Trouble | null;
}
export interface PeopleState {
  /** Null until the first answer. */
  chats: readonly ChatSummary[] | null;
  unread: number;
  settings: PeopleSettings | null;
  trouble: Trouble | null;
  threads: ReadonlyMap<string, ThreadState>;
}

export interface OutFile { file: File; thumb: string | null; picture: boolean; /** Preview on this page; freed once sent. */ url: string | null }
export interface Outgoing { text: string; re?: Pick<MessageView, "id" | "mine" | "text" | "file"> | null; file?: OutFile }
interface Pending { out: Outgoing; view: ShownMessage; uploaded: string | null; /** Goes with every try, so the server knows a message it already took. */ key: string }
/** 32 hex digits; `crypto.randomUUID` is missing on a phone that opens the page over plain http. */
export const sendKey = (): string => [...crypto.getRandomValues(new Uint8Array(16))].map((b) => b.toString(16).padStart(2, "0")).join("");

const EMPTY: ThreadState = { chat: null, messages: [], firstUnread: null, loaded: false, more: false, older: false, trouble: null };

const sameParts = <T extends object>(a: T | null, b: T | null): boolean =>
  a === b || (!!a && !!b && (Object.keys(b) as (keyof T)[]).every((k) => a[k] === b[k]));
const sameFile = (a: FileView | null, b: FileView | null): boolean =>
  a === b || (!!a && !!b && sameParts({ ...a, pause: null }, { ...b, pause: null }) && sameParts(a.pause, b.pause));
const same = (a: MessageView, b: MessageView): boolean =>
  sameParts({ ...a, quote: null, file: null }, { ...b, quote: null, file: null }) && sameParts(a.quote, b.quote) && sameFile(a.file, b.file);

/**
 * The newest page put over what is loaded. It decides everything from its first message on (a message missing there is gone);
 * older ones stay. If it does not reach what is loaded, only the page stays. Unchanged messages keep their object, so their rows don't draw again.
 */
export function mergePage(prev: readonly MessageView[], page: readonly MessageView[], more: boolean, prevMore: boolean): { messages: readonly MessageView[]; more: boolean } {
  const from = page[0]?.seq ?? 0;
  const reaches = more && prev.some((m) => m.seq >= from);
  const older = reaches ? prev.filter((m) => m.seq < from) : [];
  const known = new Map(prev.map((m) => [`${m.mine}/${m.id}`, m]));
  const messages = [...older, ...page.map((m) => { const old = known.get(`${m.mine}/${m.id}`); return old && same(old, m) ? old : m; })];
  const unchanged = messages.length === prev.length && messages.every((m, i) => m === prev[i]);
  return { messages: unchanged ? prev : messages, more: older.length ? prevMore : more };
}

type Poll = typeof startVisiblePoll;

export class PeopleStore {
  private state: PeopleState = { chats: null, unread: 0, settings: null, trouble: null, threads: new Map() };
  private listeners = new Set<() => void>();
  private watchers = 0;
  private open = new Map<string, number>();
  private pending = new Map<string, Pending[]>();
  private queue = new Map<string, Promise<void>>();
  private readTo = new Map<string, number>();
  private stopPoll: (() => void) | null = null;
  private pace = SLOW_MS;
  private running: Promise<void> | null = null;
  private again = false;
  private writing = new Set<Promise<unknown>>();
  private writes = 0;
  private keys = 0;

  constructor(private readonly api: PeopleApi, private readonly poll: Poll = startVisiblePoll) {}

  subscribe = (fn: () => void): (() => void) => { this.listeners.add(fn); return () => this.listeners.delete(fn); };
  snapshot = (): PeopleState => this.state;
  get watched(): boolean { return this.watchers > 0; }
  private set(patch: Partial<PeopleState>): void {
    this.state = { ...this.state, ...patch };
    for (const fn of this.listeners) fn();
  }
  /** Its conversation is on this page. */
  isOpen = (device: string): boolean => this.open.has(device);
  private thread(device: string): ThreadState { return this.state.threads.get(device) ?? EMPTY; }
  private setThread(device: string, patch: Partial<ThreadState>): void {
    this.set({ threads: new Map(this.state.threads).set(device, { ...this.thread(device), ...patch }) });
  }
  private kept = (device: string): MessageView[] => this.thread(device).messages.filter((m) => !m.local);
  /** The server's messages, then the ones still on their way. */
  private withPending(device: string, messages: readonly MessageView[]): readonly ShownMessage[] {
    const mine = this.pending.get(device) ?? [];
    return mine.length ? [...messages, ...mine.map((p) => p.view)] : messages;
  }

  /** One user of the chats (`device`: with this conversation open). Asking starts with the first and ends with the last. */
  watch(device: string | null): () => void {
    this.watchers++;
    if (device !== null) {
      const users = this.open.get(device) ?? 0;
      this.open.set(device, users + 1);
      if (!users) { this.readTo.delete(device); this.setThread(device, { ...EMPTY, chat: this.thread(device).chat }); }
    }
    if (this.watchers === 1) this.arm();
    void this.changed();
    return () => {
      this.watchers--;
      if (device !== null) {
        const left = (this.open.get(device) ?? 1) - 1;
        if (left > 0) this.open.set(device, left); else this.open.delete(device);
      }
      if (!this.watchers) { this.stopPoll?.(); this.stopPoll = null; }
    };
  }

  private arm(): void {
    this.stopPoll?.();
    this.stopPoll = this.poll(() => this.changed(), this.pace);
  }
  private setPace(): void {
    const moving = [...this.open.keys()].some((d) => this.thread(d).messages.some((m) => m.file?.state === "moving" && !m.file.pause));
    const pace = moving || this.state.trouble?.kind === "offline" ? FAST_MS : SLOW_MS;
    if (pace === this.pace) return;
    this.pace = pace;
    if (this.stopPoll) this.arm();
  }

  /** Something changed: asks for the list and the open conversations. Calls during an answer become one more round. */
  changed = (): Promise<void> => {
    if (this.running) { this.again = true; return this.running; }
    const run = async () => {
      do {
        this.again = false;
        await Promise.all([this.loadList(), ...[...this.open.keys()].map((d) => this.loadThread(d))]);
        this.setPace();
      } while (this.again && this.watchers > 0);
    };
    this.running = run().finally(() => { this.running = null; });
    return this.running;
  };

  /** An answer no write of the owner crossed, so a list from before it never takes back what was just sent, read or deleted. */
  private async steady<T>(get: () => Promise<T>): Promise<T> {
    for (let i = 1; ; i++) {
      await Promise.allSettled([...this.writing]);
      const before = this.writes;
      const answer = await get();
      if (before === this.writes || i >= STEADY_TRIES) return answer;
    }
  }
  private write<T>(job: () => Promise<T>): Promise<T> {
    this.writes++;
    const run = job().finally(() => { this.writes++; this.writing.delete(run); });
    this.writing.add(run);
    return run;
  }

  private async loadList(): Promise<void> {
    try {
      const { chats, unread, settings } = await this.steady(() => this.api.list());
      this.set({ chats, unread, settings, trouble: null });
    } catch (e) {
      const trouble = troubleOf(e);
      this.set({ trouble, ...(trouble.kind === "privacy" ? { chats: null, unread: 0, threads: new Map() } : {}) });
    }
  }

  private async loadThread(device: string): Promise<void> {
    try {
      const limit = Math.min(PAGE_MAX, Math.max(PAGE_DEFAULT, this.kept(device).length));
      const a = await this.steady(() => this.api.open(device, { limit }));
      const was = this.thread(device);
      const { messages, more } = mergePage(this.kept(device), a.messages, a.more, was.more);
      this.setThread(device, { chat: a.chat, messages: this.withPending(device, messages), more, firstUnread: a.firstUnread, trouble: null });
      // The first look starts at the first unread message, however far back it is.
      if (!was.loaded && a.firstUnread !== null) await this.reach(device, (m) => m.seq <= a.firstUnread!);
      if (!was.loaded) this.setThread(device, { loaded: true });
    } catch (e) {
      this.setThread(device, { trouble: troubleOf(e) });
    }
  }

  /** One page further back. */
  async older(device: string): Promise<void> {
    const t = this.thread(device);
    const first = this.kept(device)[0];
    if (t.older || !t.more || !first) return;
    this.setThread(device, { older: true });
    try {
      const a = await this.api.open(device, { before: first.seq, limit: PAGE_DEFAULT });
      const now = this.kept(device);
      this.setThread(device, { messages: this.withPending(device, [...a.messages.filter((m) => m.seq < (now[0]?.seq ?? Infinity)), ...now]), more: a.more });
    } catch (e) {
      this.setThread(device, { trouble: troubleOf(e) });
    } finally {
      this.setThread(device, { older: false });
    }
  }
  /** Loads back until a message fits; false when none does. */
  async reach(device: string, fits: (m: MessageView) => boolean): Promise<boolean> {
    for (let i = 0; i < REACH_PAGES; i++) {
      const t = this.thread(device);
      if (t.messages.some(fits)) return true;
      if (!t.more || t.trouble) return false;
      await this.older(device);
    }
    return this.thread(device).messages.some(fits);
  }
  /** The whole chat, oldest first, for the export. */
  async all(device: string): Promise<MessageView[]> {
    let out: MessageView[] = [];
    for (let before: number | undefined; ;) {
      const a = await this.api.open(device, { before, limit: PAGE_MAX });
      out = [...a.messages, ...out];
      if (!a.more || !a.messages.length) return out;
      before = a.messages[0]!.seq;
    }
  }

  /** Puts messages into the chat at once and sends them one after another; files wait in their own line, so text never waits for one. */
  send(device: string, items: readonly Outgoing[]): void {
    for (const out of items) {
      const key = `local-${++this.keys}`;
      const f = out.file;
      const view: ShownMessage = {
        id: key, mine: true, seq: Number.MAX_SAFE_INTEGER, at: Date.now(), kind: "msg", text: out.text, state: "waiting",
        quote: out.re ? { id: out.re.id, mine: out.re.mine, text: out.re.text.slice(0, 200), fileName: out.re.file?.name ?? null, gone: false } : null,
        file: f ? { id: "", name: f.file.name, size: f.file.size, state: "staged", moved: 0, picture: f.picture, program: false, thumb: f.thumb, pause: null } : null,
        local: { key, progress: f ? 0 : null, error: null, url: f?.url ?? null },
      };
      const item: Pending = { out, view, uploaded: null, key: sendKey() };
      this.setPending(device, [...(this.pending.get(device) ?? []), item]);
      this.enqueue(device, item);
    }
  }
  private setPending(device: string, list: Pending[]): void {
    this.pending.set(device, list);
    this.setThread(device, { messages: this.withPending(device, this.kept(device)) });
  }
  private patchPending(device: string, key: string, patch: Partial<NonNullable<ShownMessage["local"]>>, state: "waiting" | "failed" = "waiting"): void {
    const list = (this.pending.get(device) ?? []).map((p) => (p.view.local!.key === key ? Object.assign(p, { view: { ...p.view, state, local: { ...p.view.local!, ...patch } } }) : p));
    this.setPending(device, list);
  }
  private enqueue(device: string, item: Pending): void {
    const line = `${device}/${item.out.file ? "file" : "text"}`;
    this.queue.set(line, (this.queue.get(line) ?? Promise.resolve()).then(() => this.deliver(device, item)));
  }
  private async deliver(device: string, item: Pending): Promise<void> {
    const key = item.view.local!.key;
    if (!this.pending.get(device)?.includes(item)) return; // deleted while it waited
    const { text, re, file } = item.out;
    try {
      if (file) item.uploaded ??= (await this.api.upload(file.file, file.file.name, (progress) => this.patchPending(device, key, { progress }))).file.id;
      const body = { text, key: item.key, ...(re ? { re: { id: re.id, mine: re.mine } } : {}), ...(item.uploaded ? { file: item.uploaded } : {}), ...(file?.thumb ? { thumb: file.thumb } : {}) };
      const { message } = await this.write(() => this.api.send(device, body));
      this.drop(device, key, message);
      void this.changed();
    } catch (e) {
      this.patchPending(device, key, { error: whyFailed(e), progress: null }, "failed");
    }
  }
  private drop(device: string, key: string, sent?: MessageView): void {
    const list = this.pending.get(device) ?? [];
    const url = list.find((p) => p.view.local!.key === key)?.view.local?.url;
    this.pending.set(device, list.filter((p) => p.view.local!.key !== key));
    const kept = this.kept(device);
    this.setThread(device, { messages: this.withPending(device, sent && !kept.some((m) => m.mine && m.id === sent.id) ? [...kept, sent] : kept) });
    if (url) URL.revokeObjectURL(url);
  }

  /** A short answer from a notice: waits for the dashboard and throws when it did not go, so the notice can say so. Answering also reads the chat. */
  async reply(device: string, text: string, key: string): Promise<void> {
    const body = { text, key };
    const { message } = await this.write(() => this.api.send(device, body));
    void this.read(device, message.seq);
  }
  /** "Not sent. Try again": one that never reached the dashboard, or one the dashboard could not send. */
  async retry(device: string, m: ShownMessage): Promise<void> {
    const item = m.local && this.pending.get(device)?.find((p) => p.view.local!.key === m.local!.key);
    if (item) {
      this.patchPending(device, m.local!.key, { error: null, progress: item.out.file && !item.uploaded ? 0 : null });
      return this.enqueue(device, item);
    }
    await this.write(() => this.api.send(device, { retry: m.id }));
    await this.changed();
  }
  async remove(device: string, m: ShownMessage, both: boolean): Promise<void> {
    if (m.local) return this.drop(device, m.local.key);
    await this.write(() => this.api.removeMessage(device, m.id, m.mine, both));
    await this.changed();
  }
  /** Everything up to `seq` was on screen. Each place in the chat is told once. */
  async read(device: string, seq: number): Promise<void> {
    const before = this.readTo.get(device) ?? -1;
    if (seq <= before) return;
    this.readTo.set(device, seq);
    try {
      await this.write(() => this.api.read(device, seq));
      await this.changed();
    } catch (e) {
      this.readTo.set(device, before);
      this.setThread(device, { trouble: troubleOf(e) });
    }
  }
  async patch(device: string, patch: ChatPatch): Promise<void> {
    await this.write(() => this.api.patch(device, patch));
    await this.changed();
  }
  async receipts(on: boolean): Promise<void> {
    const { settings } = await this.write(() => this.api.settings({ receipts: on }));
    this.set({ settings });
  }
  async removeChat(device: string): Promise<void> {
    for (const p of this.pending.get(device) ?? []) this.drop(device, p.view.local!.key);
    await this.write(() => this.api.removeChat(device));
    this.setThread(device, { messages: [], more: false, firstUnread: null });
    await this.changed();
  }
  file = (id: string): Promise<Blob> => this.api.file(id);
}
