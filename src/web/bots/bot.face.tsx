import { isBotId } from "./bots.catalog.ts";
import type { FaceProps } from "./bot.paint.tsx";
import { PersonFace } from "./person.face.tsx";

/** Corner rounding of every face; what rings a face follows it. */
export const FACE_RADIUS = "26%";

type Props = FaceProps & {
  /** One of BOT_IDS; anything else draws the person without a trade, with its `letter`. */
  id: string;
  /** First letter of the name, on the badge of an agent he made himself. */
  letter?: string;
  /** A hash of the name of an agent he made himself: picks its look, or another background for a trade's person. */
  seed?: number;
};

/** An agent's face: always a person. The robot (RobotFace) is the product's logo only. */
export function BotFace({ id, letter = "", style, ...rest }: Props) {
  // Inline, so a `rounded-full` class of a caller cannot cut the tile into a circle.
  const props = { ...rest, style: { borderRadius: FACE_RADIUS, overflow: "hidden", ...style } };
  if (isBotId(id)) return <PersonFace id={id} {...props} />;
  return <PersonFace id="default" letter={letter} {...props} />;
}
