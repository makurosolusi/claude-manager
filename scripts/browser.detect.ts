// Manual evidence run: `bun scripts/browser.detect.ts`. Visits the three bot-detection pages with our launch recipe and
// prints where the screenshots went. Needs the pinned agent-browser installed and uses the real internet.
import { findChrome } from "../src/browser/browser.chrome.ts";
import { runDetection } from "../src/browser/browser.detect.ts";
import { installedAgentBrowser } from "../src/browser/browser.install.ts";

const bin = await installedAgentBrowser();
if (!bin) {
  console.error("agent-browser is not installed; run a `browser open` once to install it");
  process.exit(1);
}
const chrome = await findChrome();
console.log(chrome ? `Chrome ${chrome.version} at ${chrome.path}` : "no Chrome found: stealth off, default build");
const { detection, pages } = await runDetection({ bin, chrome });
for (const p of pages) console.log(`${p.name}: ${p.shot ?? `FAILED ${p.error}`}`);
console.log(JSON.stringify(detection, null, 2));
