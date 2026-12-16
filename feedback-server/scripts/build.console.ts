import { resolve } from "node:path";
import tailwind from "bun-plugin-tailwind";

const ROOT = resolve(import.meta.dir, "..");
export const CONSOLE_DIST = resolve(ROOT, "console/dist");

/** Bundles console/src/main.tsx (JS plus the Tailwind CSS it imports) into console/dist/app.js and app.css; src/console.route.ts inlines them. */
export async function buildConsole(): Promise<void> {
  const result = await Bun.build({
    entrypoints: [resolve(ROOT, "console/src/main.tsx")],
    outdir: CONSOLE_DIST,
    naming: "app.[ext]",
    target: "browser",
    plugins: [tailwind],
    minify: true,
    // React's production build, not the dev build.
    define: { "process.env.NODE_ENV": JSON.stringify("production") },
  });
  if (!result.success) throw new AggregateError(result.logs, "console build failed");
}

if (import.meta.main) {
  await buildConsole();
  console.log(`built ${CONSOLE_DIST}/app.js and app.css`);
}
