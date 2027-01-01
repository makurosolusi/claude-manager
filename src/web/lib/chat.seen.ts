import { chatOnScreen, onAppConversation } from "@/lib/conversation.app.ts";

// The chat he is looking at, in whichever tab of this browser that is (T-2760). The tab that listens for "hai manager" may be a hidden one;
// its own chat is then not the one he means. Every tab writes down what it shows while he looks at it.

/** localStorage: the tab he looked at last, and the chat in it ("" on a page without one), as `<tab> <chat>`. */
export const SEEN_KEY = "cm.chat.seen";

let tab = "";
const seen = (): { tab: string; chat: string } | null => {
  let text: string | null = null;
  try { text = localStorage.getItem(SEEN_KEY); } catch { /* storage can be off in private modes: this tab's own chat counts */ }
  const at = text?.indexOf(" ") ?? -1;
  return at > 0 ? { tab: text!.slice(0, at), chat: text!.slice(at + 1) } : null;
};
function write(): void {
  const text = `${tab} ${chatOnScreen() ?? ""}`;
  try { if (localStorage.getItem(SEEN_KEY) !== text) localStorage.setItem(SEEN_KEY, text); } catch { /* as above */ }
}

/** The chat on screen in the tab he looked at last; null on a page without one. */
export function chatHeSees(): string | null {
  const s = seen();
  return !s || s.tab === tab ? chatOnScreen() : s.chat || null;
}

/** Writes down what this tab shows while he looks at it; returns what ends that. */
export function watchSeenChat(): () => void {
  tab = crypto.randomUUID();
  const here = () => { if (document.visibilityState !== "hidden") write(); };
  const moved = () => { if (seen()?.tab === tab) write(); };
  const left = () => { if (seen()?.tab === tab) try { localStorage.removeItem(SEEN_KEY); } catch { /* as above */ } };
  here();
  const offChat = onAppConversation(moved);
  window.addEventListener("focus", here);
  window.addEventListener("pagehide", left);
  document.addEventListener("visibilitychange", here);
  return () => {
    offChat();
    window.removeEventListener("focus", here);
    window.removeEventListener("pagehide", left);
    document.removeEventListener("visibilitychange", here);
    left();
  };
}
