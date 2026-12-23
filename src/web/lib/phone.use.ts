import { useSyncExternalStore } from "react";

/** Below Tailwind's `sm` (640 px): the width where the header keeps only the title and More. */
const PHONE_QUERY = "(max-width: 639.98px)";

function subscribe(changed: () => void): () => void {
  const mq = matchMedia(PHONE_QUERY);
  mq.addEventListener("change", changed);
  return () => mq.removeEventListener("change", changed);
}

/** True on a phone-wide screen; false when server-rendered. */
export const usePhone = (): boolean => useSyncExternalStore(subscribe, () => matchMedia(PHONE_QUERY).matches, () => false);
