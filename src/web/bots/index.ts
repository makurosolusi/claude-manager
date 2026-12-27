/** Bot kit: 33 faces as people, the logo robot, palette, picker and gallery. Self-contained; copied into agent-market by scripts/bots.sync.ts. */
export * from "./bots.catalog.ts";
export { BotFace, FACE_RADIUS } from "./bot.face.tsx";
export { BLINK_FROM, DISC_FROM, MINI_BELOW, RobotFace } from "./bot.robot.tsx";
export { BODY_FROM, FaceStateContext, SIGN_FROM, type FaceState } from "./person.face.tsx";
export { BotPicker, BotSwatches } from "./bot.picker.tsx";
export { BotGallery, BotGrid, GALLERY_SIZES, galleryColor } from "./bot.gallery.tsx";
