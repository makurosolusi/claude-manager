// Draws the installed app's PNG icons from its SVG into src/server/icons/. Run it again when the robot's face or colour changes:
// `bun scripts/app.icons.ts`. Needs `rsvg-convert` (librsvg) on this computer only; the PNGs are committed and embedded in the binary.
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { APP_ICON_SVG } from "../src/server/webapp.icon.ts";

const SIZES = [192, 512];
const dir = join(import.meta.dir, "../src/server/icons");
mkdirSync(dir, { recursive: true });
for (const px of SIZES) {
  const out = join(dir, `app-${px}.png`);
  const run = Bun.spawnSync(["rsvg-convert", "-w", String(px), "-h", String(px), "-o", out], { stdin: new TextEncoder().encode(APP_ICON_SVG) });
  if (!run.success) throw new Error(`rsvg-convert failed for ${out}: ${run.stderr.toString().trim()}`);
  console.log(`${out}: ${Bun.file(out).size} bytes`);
}
