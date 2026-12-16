import { existsSync } from "node:fs";
import { buildConsole, CONSOLE_DIST } from "../scripts/build.console.ts";

// The console route imports the built files as text, so they must exist before any test loads src/app.ts.
if (!existsSync(`${CONSOLE_DIST}/app.js`) || !existsSync(`${CONSOLE_DIST}/app.css`)) await buildConsole();
