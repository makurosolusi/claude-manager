// Pages for the `browser qc` tests: each path is one case, served on a free port.
const head = (style = "") => `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>Settings</title><link rel="icon" href="data:,"><style>
:root{--bg:#fff;--fg:#1a1a1a}@media (prefers-color-scheme: dark){:root{--bg:#121417;--fg:#eee}a{color:#8ab4ff}}
body{margin:0;background:var(--bg);color:var(--fg);font:16px/1.5 sans-serif}main{padding:16px}
button{min-height:36px;padding:0 14px;font:inherit;color:var(--fg);background:var(--bg);border:1px solid #888}
.icon{width:18px;height:18px;min-height:0;padding:0}
${style}</style></head><body>`;
const repeat = (n: number, one: (i: number) => string) => Array.from({ length: n }, (_, i) => one(i)).join("");
const toolbar = `<div class="toolbar" style="display:flex;width:412px">${repeat(4, (i) => `<button style="flex:0 0 103px">Tool ${i}</button>`)}</div>`;
const wideTable = `<div style="overflow-x:auto"><table><tr>${repeat(14, (i) => `<td style="min-width:120px">Column ${i}</td>`)}</tr></table></div>`;
const bar = (height: number) => `<div class="bar" style="position:fixed;left:0;right:0;bottom:0;height:${height}px;background:#246;color:#fff">Fixed bar</div>`;
const rows = `<main>${repeat(40, (i) => `<p><button>Row ${i}</button></p>`)}</main>`;
const themed = (script: string) => `${head("@media (prefers-color-scheme: dark){:root{--bg:#fff;--fg:#1a1a1a}}html[data-theme=dark],html[data-mantine-color-scheme=dark],html.dark{--bg:#111;--fg:#eee}.grey{color:#666}")}<main><p class="grey">Grey words here</p>
<div id="box" style="height:80px;overflow:auto"><p style="height:900px">Tall</p></div><input id="field" aria-label="Field"><div style="height:3000px"></div></main><script>
window.added=0;new MutationObserver(l=>{for(const m of l)added+=m.addedNodes.length}).observe(document,{childList:true,subtree:true});window.moved=0;addEventListener("scroll",()=>moved++,true);${script}</script>`;

const FAULTS = `${head(".hint{color:#555}@media (prefers-color-scheme: dark){.hint{color:#5e5e5e}}")}${toolbar}<main>
<p class="cut" style="width:160px;height:24px;overflow:hidden;white-space:nowrap">This sentence is cut in the middle of a word</p>
<p><span class="hint">Last saved 3 minutes ago</span></p>
<p><button class="icon" aria-label="Up">+</button><button class="icon" aria-label="Down">-</button></p>
<p><button class="noname"><svg width="16" height="16"><rect width="16" height="16"/></svg></button></p>
<img src="/nope.png" alt="A chart" width="60" height="40">
<div style="position:relative;height:40px"><button class="under" style="position:absolute;left:0;top:0">Delete all</button><div class="veil" style="position:absolute;inset:0"></div></div></main>
<script>console.error("Boom from the page")</script>`;

const CLEAN = `${head()}<main><p>Some text with <a href="#x">a small link</a> inside a sentence that goes on.</p>
<p style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${"A very long line that is cut on purpose. ".repeat(8)}</p>
${wideTable}<p style="padding:30px"><button class="icon" aria-label="Close">x</button></p><p><label>Name <input></label></p></main>`;

const PAGES: Record<string, string> = {
  "/faults": FAULTS,
  "/clean": CLEAN,
  "/light": `<!doctype html><html lang="en"><head><title>Only light</title></head><body style="background:#fff;color:#111"><p>Words</p></body></html>`,
  "/attr": themed(`document.documentElement.setAttribute("data-theme","light")`),
  "/mantine": themed(`document.documentElement.setAttribute("data-mantine-color-scheme","light")`),
  "/class": themed(`document.documentElement.className="app dark wide"`),
  "/free": `${head()}${rows}<div style="height:90px"></div>${bar(60)}`,
  "/stuck": `${head()}${rows}${bar(90)}`,
  "/long": `${head()}${repeat(6000, (i) => `<p>Row ${i} <a href="#r${i}">link ${i}</a> <button>Do ${i}</button></p>`)}`,
  "/empty": "",
  "/busy": `${head()}<main><p id="n">0</p></main><script>let n=0;setInterval(()=>{document.getElementById("n").textContent=++n},20)</script>`,
};

export function startQcPages(): { url: string; stop(): Promise<void> } {
  const server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    fetch(req) {
      const { pathname } = new URL(req.url);
      if (pathname === "/file.pdf") return new Response("%PDF-1.4\n%%EOF", { headers: { "content-type": "application/pdf" } });
      const page = PAGES[pathname];
      return page === undefined ? new Response("none", { status: 404 }) : new Response(page, { headers: { "content-type": "text/html" } });
    },
  });
  return { url: `http://127.0.0.1:${server.port}`, stop: () => server.stop(true) };
}
