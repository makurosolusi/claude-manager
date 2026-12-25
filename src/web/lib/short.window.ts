import { useSyncExternalStore } from "react";

/** A window lower than this leaves too little for the conversation: a small phone, or any phone with its keyboard open. */
export const SHORT_MAX_PX = 700;

function subscribe(changed: () => void): () => void {
  window.addEventListener("resize", changed);
  // The keyboard of a phone shrinks only what is seen, not the window.
  window.visualViewport?.addEventListener("resize", changed);
  return () => {
    window.removeEventListener("resize", changed);
    window.visualViewport?.removeEventListener("resize", changed);
  };
}

function isShort(): boolean {
  const seen = window.visualViewport;
  const height = seen ? seen.height * seen.scale : window.innerHeight; // scale: zooming in does not make the window short
  return height > 0 && height < SHORT_MAX_PX;
}

/** True on a short window; false when server-rendered. */
export const useShortWindow = (): boolean => useSyncExternalStore(subscribe, isShort, () => false);
