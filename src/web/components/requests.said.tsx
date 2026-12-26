// The one place his message on a request is printed: its words, with each picture mark opening its picture, and the pictures under
// them. A deleted or missing picture is said in words.
import type { RequestMessage } from "../../tasks/requests.types.ts";
import { pictureNumbers, splitMarks } from "../../attachments/picture.marks.ts";
import { ImageGrid, viewableImages } from "@/components/chat.images.tsx";
import { PictureContext, PictureText } from "@/components/chat.picture.mark.tsx";
import { useDeletedMarks } from "@/lib/attachments.deleted.ts";
import { picturesOf } from "@/lib/picture.trail.ts";
import { taskText } from "@/lib/workspace.team.ts";
import { words } from "../../lang/lang.ts";

const SAY = words(
  { deleted: (n: number) => `(picture ${n} was deleted)`, missing: (n: number) => `(picture ${n} is not available)` },
  { deleted: (n) => `(gambar ${n} sudah dihapus)`, missing: (n) => `(gambar ${n} tidak tersedia)` },
);

/** `text` false: the words are already on screen as the title, only the pictures follow. */
export function SaidWords({ message, hidePaths, text = true }: { message: RequestMessage; hidePaths: boolean | undefined; text?: boolean }) {
  const images = message.images ?? [];
  const numbers = pictureNumbers(images);
  const openable = new Set(viewableImages(images, message.uuid, useDeletedMarks()).map((v) => numbers[v.at]));
  const said = splitMarks(message.text, () => true).map((p) => {
    if (!p.n || openable.has(p.n)) return p.text;
    return images[numbers.indexOf(p.n)]?.deleted ? SAY().deleted(p.n) : SAY().missing(p.n);
  }).join("");
  return (
    <>
      {text && (
        <PictureContext.Provider value={picturesOf(images, message.uuid)}>
          <PictureText text={said}>{(part) => taskText(part, hidePaths)}</PictureText>
        </PictureContext.Provider>
      )}
      {images.length > 0 && <div className="py-1.5 whitespace-normal"><ImageGrid images={images} owner={message.uuid} numbered /></div>}
    </>
  );
}
