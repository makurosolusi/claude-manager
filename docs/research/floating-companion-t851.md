# Floating companion: research (T-851, accessed 2026-12-21)

Ringkas (owner):
1. Avatar: gambar anime-cyberpunk berlapis (WebP/SVG) + animasi CSS; mulut ikut suara manager. Tanpa library, ringan, offline.
2. Percakapan pindah ke "kerangka" dashboard, jadi tetap jalan saat ganti halaman; bisa dilepas ke jendela mengambang (Picture-in-Picture).
3. Tangan: manager bisa mengetik di kotak teks dan menjalankan beberapa langkah; aksi berisiko tetap minta klik Anda.
4. Mata dan jari: manager "melihat" lewat daftar elemen (murah); kursor maya menunjuk elemen/teks secara tepat; "yang ini" = elemen yang Anda tunjuk/pilih.
5. Browser sungguhan: sesi agent-browser tampil live di dashboard dengan kursor manager; login/bayar/kirim selalu minta "ya" Anda.

## 1. Avatar (confidence: medium)
| Option | Cost | Notes |
|---|---|---|
| **Layered WebP/SVG + CSS/WAAPI (pick)** | 0 KB JS; art ~150-400 KB | Blink, breathe, glow and state poses via CSS; the mouth comes from an AnalyserNode on our own playback |
| Rive canvas-lite | WASM 285-373 KB br/gz ([PR](https://github.com/uwmadison-chm/teddy-static/pull/50)) | Best state machines; Free-plan exports show a Rive splash; Cadet $17/mo ([pricing](https://rive.app/docs/account-admin/pricing)) |
| dotLottie | JS ~35-45 KB + WASM ~500 KB from a CDN by default ([docs](https://docs.lottiefiles.com/en/runtimes)) | WASM must be self-hosted; weak at audio-reactive motion |
| VRM (three + @pixiv/three-vrm) | three ~134-181 KB gz ([bundlephobia](https://bundlephobia.com/package/three)) + a 5-15 MB model; constant GPU | Real 3D anime (VRoid); WebGPU from three-vrm v3 ([repo](https://github.com/pixiv/three-vrm)) |
| Live2D | Proprietary Cubism Core plus PixiJS | License terms ([Live2D](https://www.live2d.com/en/sdk/license/)); skip |
Lip-sync: RMS plus 2-3 frequency bands give 4-6 mouth shapes; this is wawa-lipsync's rule-based method (MIT, a few KB) ([repo](https://github.com/wass08/wawa-lipsync/)). Write ~80 lines of our own rather than add the dependency.

## 2. Conversation across pages (high)
- The dashboard is one SPA with hash routes (src/web/app.tsx:90 renderPage), so an app-level conversation is enough. SharedWorker or BroadcastChannel is not needed, and workers have no getUserMedia or AudioContext anyway.
- Today it lives in each chat composer (conversation.button.tsx:36) and stops when the tab is hidden (:49).
- Document PiP: an always-on-top window that never outlives its opener; needs a click; styles are copied once. Chrome/Edge 116+, Firefox 151, no Safari ([Chrome](https://developer.chrome.com/docs/web-platform/document-picture-in-picture)). Render it with createPortal; the mic and audio stay in the opener.
- View Transitions: not needed.

## 3. Hands: actions in the page (medium-high)
- Keep our executor (drive.run.ts, drive.target.ts).
- page-agent (Alibaba, MIT) uses text DOM indexing derived from browser-use, but it calls the LLM from the browser with an API key ([repo](https://github.com/alibaba/page-agent)). Borrow the ideas only.
- WebMCP (document.modelContext) is for the browser's own agent. It is in origin trial from Chrome 149, and the "ship in 157" claim is unverified ([Chrome](https://developer.chrome.com/docs/ai/webmcp/imperative-api)). Not for us now.
- Text into React-controlled inputs: call the prototype's native value setter, then dispatch a bubbling `input` event ([guide](https://fakesignup.com/blog/react-controlled-inputs-ignore-value-use-events)).
- Multi-step: one confirmation card lists the steps, then they run in order with Esc, Undo and a single snapshot at the end.

## 4. Eyes (high)
- The current text snapshot (60 items or fewer) costs about 0.3-1k tokens.
- A 1280x800 screenshot costs ceil(w/28)*ceil(h/28) = 1,334 visual tokens; the cap is 4,784 on 4.7+ models ([Claude docs](https://platform.claude.com/docs/en/build-with-claude/vision)).
- Screenshots only on demand:
  - snapdom: zero dependencies, fastest by its own benchmarks ([bench](https://github.com/zumerlab/snapdom/blob/main/BENCHMARKS.md)); modern-screenshot was more accurate in a third-party test ([test](https://renderscreenshot.com/blog/html-to-image-javascript)).
  - Mask input values, passwords and [data-drive=owner] in the clone.
  - getDisplayMedia shows a picker ([MDN](https://developer.mozilla.org/en-US/docs/Web/API/Screen_Capture_API/Element_Region_Capture)).
  - HTML-in-canvas only paints canvas children, so it does not fit.

## 5. Pointing both ways (medium)
- **Manager to owner:** anchor the cursor to the ref's rect, read again on scroll or resize with requestAnimationFrame, never stored coordinates (container-relative, as [Liveblocks](https://liveblocks.io/docs/use-cases/presence) does). Sub-targets:
  - `text`: a Range in the ref painted with the CSS Custom Highlight API, Baseline since June 2025, no DOM changes ([MDN](https://developer.mozilla.org/en-US/docs/Web/API/CSS_Custom_Highlight_API));
  - `cell`: by row label and column header;
  - a chart point via data-spot.
  The label chip uses the existing spotlight.
- **Owner to manager:** when speech starts, take the focus context: the text selection (readSelection, selection.use.ts:15), else the last click, else a hover held 300 ms or more. Ignore short hovers as noise ([put-that-there, 2025](https://arxiv.org/pdf/2511.02378)). Map it to {ref, role, label, route} and send it with the turn. Hold Alt for point mode: a reticle and the chip "Manager sees: <label>".
- **Privacy:** never values; passwords, owner-locked parts and fields of ownerOnly keys are skipped; the host masks labels with maskText.

## 6. Real browser, hands-free (medium)
- We have agent-browser sessions with `snapshot -i` refs (claimed ~200-400 tokens; [repo](https://github.com/vercel-labs/agent-browser)), a CDP screencast to the dashboard canvas (browser.seen.view.ts:139), owner input (browser.input.ts), takeover and pause (browser.control.ts), the loop guard and secret masking.
- State of the art:
  - Stagehand v3/v4 moved to CDP-native, about 44% faster on iframes, with an action cache ([guide](https://apiscout.dev/guides/stagehand-vs-playwright-ai-browser-automation-2026)).
  - Screencast speed follows the page's paints, about 10-30 fps; ack pacing matters ([PR](https://github.com/vercel-labs/agent-browser/pull/1200)).
- Borrow: cache successful action sequences per site; batch steps; one snapshot per batch.
- Cursor on the live view: the element's box from CDP, scaled to the canvas.
- "Klik yang ini" (owner points in the live view): Alt-click sends `bpoint{x,y}`. The server calls DOM.getNodeForLocation plus AX role/name (allowlist check needed), and the result goes with the turn.
- Narration: one short TTS line per step.
- The owner's yes is required for login, payment, send, submit and publish; secrets come only from browser.secret.ts, never spoken or typed.

## Recommended stack
Zero new dependencies for phases 1-3; in phase 4 only snapdom, as a lazy-loaded chunk. Reuse Web Audio, CSS, Document PiP, the Custom Highlight API, the drive executor and agent-browser.

## Phased build
- **P1 Companion and persistent conversation**
  - New: src/web/lib/conversation.app.ts (one conversation for the app: owns createConversation, sends with sendWorkspaceMessage from workspace.client.ts:32, reads `working` from managers.model.ts);
  - New: companion.layer.tsx (draggable, reusing usePanelPlacement from notes.float.use.ts), companion.avatar.tsx, companion.mouth.ts (an analyser tap in conversation.play.ts:10), companion.pip.ts;
  - Changes: conversation.button.tsx uses the shared conversation; SubtitleBar becomes the speech bubble; app.tsx:105 mounts it; while PiP is open the tab staying hidden does not end the conversation.
- **P2 Hands and the manager's pointer**
  - Ops in drive.types.ts and drive.run.ts: `type{target,value}` (native setter; guard plus refused for password, owner-locked and ownerOnly), `plan{steps<=8}` (one confirmation), `point{target,text?|cell?}` (highlight).
  - Tests in the FakeEl style.
- **P3 Eyes and the owner's pointer**
  - Focus context on the spoken turn (new src/web/lib/companion.focus.ts) and Alt point mode.
  - `look{shot:true}` as a masked snapdom image, about 1.3k tokens.
- **P4 Real browser**
  - The companion drives to the Browser page and starts a session.
  - Cursor overlay on the live view, `bpoint`, per-step narration, confirmation gates.

## Risks
- AEC and barge-in are unchanged (full-duplex-barge-in-2026.md).
- Hidden-tab throttling with the PiP window open is unverified; test on Ego Lite.
- Art quality decides "imaginative"; someone has to make the art.
- A wrong `type` into the wrong field: mitigated by the preview, Undo and the guard.
- The WebMCP and HTML-in-canvas version facts come from blogs.

## Questions for the owner
1. 2D layered art (light) or 3D VRM (richer anime, +~200 KB plus the model)?
2. Who makes the art: AI-generated layers, or does the owner supply them?
3. Should the conversation follow one fixed manager, or whichever chat is open?
