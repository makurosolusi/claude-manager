// What the chat header calls a chat whose own title says nothing. Display only: the stored title is not touched.
import type { Journey } from "../../board/journey.types.ts";
import { fallbackTitle } from "../../control/chat.title.fallback.ts";
import { orderJourneys } from "./workspace.journey.ts";

/** Words that open a chat without saying what it is about; a title made only of these is generic. */
const FILLER = new Set("baru lanjut lanjutkan halo hai hi hey hello test tes testing cek check lagi coba ok oke okay ya yes sip go continue again new chat kerjakan mulai start pagi siang sore malam selamat pak bapak manager please tolong".split(" "));
/** A title that is a file, or only points at one ("Read /x/plan.md and ..."). */
const PATH = /^(?:(?:read|open|see|baca|buka|lihat)\s+)?@?(?:(?:~|\.{1,2})?\/\S+|(?:[\w.@-]+\/)+[\w.-]+\.\w+$)/i;

/** True for a title that does not say what the chat is about: empty, only filler words, or a file path. */
export function isGenericTitle(title: string): boolean {
  const t = title.trim();
  if (!t || PATH.test(t)) return true;
  const words = t.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
  return words.every((w) => FILLER.has(w));
}

interface Titled { name?: string; title?: string; titleRank?: number; cwd: string; createdAt: string }
/** The live request's title when the chat's own is empty or generic, else null (keep the chat's own). A name the owner gave always wins. */
export function headTitle(chat: Titled, journeys: readonly Journey[] | undefined): string | null {
  if (chat.name?.trim()) return null;
  const own = chat.title ?? "";
  if (!isGenericTitle(own) && own !== fallbackTitle(chat.cwd, chat.createdAt)) return null;
  return orderJourneys(journeys)[0]?.title.trim() || null;
}
