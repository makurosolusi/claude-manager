import { isBotId, type PersonId, type RobotId } from "./bots.catalog.ts";
import type { FaceProps } from "./bot.paint.tsx";
import { RobotFace } from "./bot.robot.tsx";
import { PEOPLE } from "./person.drawings.ts";
import { PersonFace } from "./person.face.tsx";

/** Corner rounding of every face; what rings a face follows it. */
export const FACE_RADIUS = "26%";

const isPerson = (id: string): id is PersonId => isBotId(id) && Object.hasOwn(PEOPLE, id);

type Props = FaceProps & {
  /** One of BOT_IDS; anything else draws the person without a trade, with its `letter`. */
  id: string;
  /** First letter of the name, on the badge of an agent he made himself. */
  letter?: string;
};

/** An agent's face: the 13 preset roles and any unknown id are people, the 20 other ids robots. */
export function BotFace({ id, letter = "", style, ...rest }: Props) {
  // Inline, so a `rounded-full` class of a caller cannot cut the tile into a circle.
  const props = { ...rest, style: { borderRadius: FACE_RADIUS, overflow: "hidden", ...style } };
  if (isPerson(id)) return <PersonFace id={id} {...props} />;
  if (isBotId(id)) return <RobotFace id={id as RobotId} {...props} />;
  return <PersonFace id="default" letter={letter} {...props} />;
}
