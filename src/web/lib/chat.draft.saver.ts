import { clearDraft, loadDraft, saveDraft, type ChatDraft, type DraftImage, type DraftStore } from "./chat.draft.ts";

type Images = DraftImage[];
const sigOf = (text: string, images: Images) => JSON.stringify([text, images]);

/** The save/clear rules of one message box's draft, apart from React (see `useChatDraft`). */
export class DraftSaver {
  /** What was stored when the box opened. */
  readonly stored: ChatDraft;
  private cur: { text: string; images: Images };
  private savedSig: string;
  // A send is on its way and emptied the box: the stored draft stays until it succeeds, and the empty box is not saved over it.
  private held = false;
  // Until the stored images are back in the box, a flush must not save the box without them.
  private ready: boolean;
  /** What the box holds could not be stored. */
  unkept = false;

  constructor(private readonly key: string, private readonly store?: DraftStore) {
    this.stored = loadDraft(key, Date.now(), store) ?? { text: "", images: [], at: 0 };
    this.cur = { text: this.stored.text, images: this.stored.images };
    this.savedSig = sigOf(this.stored.text, this.stored.images);
    this.ready = this.stored.images.length === 0;
  }

  /** The box now holds `text` and `images`. */
  update(text: string, images: Images): void {
    this.cur = { text, images };
    if (text !== "" || images.length) this.held = false;
    if (!this.ready && this.stored.images.every((i) => images.some((x) => x.id === i.id))) this.ready = true;
  }

  /** Writes the box to storage if it changed (debounce timer, unmount, pagehide). */
  flush(): void {
    const sig = sigOf(this.cur.text, this.cur.images);
    if (this.held || !this.ready) return;
    if (sig === this.savedSig) { this.unkept = false; return; }
    const kept = saveDraft(this.key, this.cur.text, this.cur.images, Date.now(), this.store);
    if (kept) this.savedSig = sig; // else the next change tries again
    this.unkept = !kept && (this.cur.text !== "" || this.cur.images.length > 0);
  }

  /** Words put at the end of the stored draft since this box last wrote it (a call or a conversation that could not send them, T-2760); null when there are none or the box holds something newer. */
  added(): string | null {
    if (this.held || !this.ready || sigOf(this.cur.text, this.cur.images) !== this.savedSig) return null;
    const text = loadDraft(this.key, Date.now(), this.store)?.text ?? "";
    return (text.startsWith(this.cur.text) && text.slice(this.cur.text.length).trim()) || null;
  }

  /** The box was emptied by a send that is not settled yet. */
  hold(): void { this.held = true; this.unkept = false; }

  /** The send was accepted: the draft goes, unless the owner already typed a new one. A failed send never calls this. */
  sent(): void {
    if (!this.held) return;
    clearDraft(this.key, this.store);
    this.savedSig = "";
    this.held = false;
  }
}
