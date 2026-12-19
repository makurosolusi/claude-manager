STATUS: DONE: divemakeup is a clean-room Go "alternative to Skydive" built on its own design. It reveals no Skydive internals, but it independently backs our CGEvent+AX plan and adds safety patterns worth copying.

1. **What the repo is:** an open-source, cross-platform voice and screen-annotation tutor that can also run as a computer-use agent. It is Apache-2.0, has 772 stars, and has 38 commits. The visible commits are all dated 17–18 Dec 2026, almost all by one author, now at v0.5.1, with 1 closed issue. That makes it a few days old. Its relation to Skydive is positioning plus a clean-room reimplementation. CLEANROOM.md never names OpenAI or Skydive and says only "high-level behavioral and UX inspiration" from public agents. It is not reverse engineering, notes or a wrapper.
2. **Facts about Skydive:** the only ones are in a README comparison table: macOS 26+ at launch, a closed companion inside ChatGPT, limited to Pro and Business Premium. These are claimed and unsourced. Nothing about video, input, AX, latency or protocol. The "1 FPS" video in ADR-0001 refers to its own Gemini Live provider, not to Skydive. So our earlier Skydive facts from openai.com and MacStories still stand.
3. **Worth copying (from its ADRs; claimed, the code was not read):**
   - **Input:** CGEventCreateMouse/KeyboardEvent plus CGEventPost(kCGHIDEventTap), called through purego with no CGO. Scrolling uses CGEventCreate+SetType to avoid a variadic call. This maps directly to Bun FFI.
   - **Takeover:** every synthetic event is tagged via kCGEventSourceUserData, so a watcher can tell human input from ours and stop. Escape always stops. Mid-move abort is claimed at under 5 ms.
   - **Input ledger:** records held keys and buttons, so a crash releases only the ones the app holds.
   - **AX:** read-only calls with a ≤400 ms timeout per call (AXUIElementSetMessagingTimeout) in a worker that drops hung calls. Secure text fields are never read. Grounding runs AX first and falls back to vision; in AX-only mode it fails closed.
   - **Safety:** read-only by default. Writes need opt-in, a live takeover monitor and a target verifier. Approval happens in a separate process and needs a fresh pointer gesture; Enter or Space cannot approve.
   - **Also:** set-of-mark numbered navigation, which is in the README but its design was not found in the ADRs.
4. **Effect on our recommendation:** it does not change it, it reinforces it. Native CGEvent and AX via FFI is the same choice another team made on its own. Add four things: event tagging with a takeover watcher, AX timeouts, the held-key ledger, and the read-only default with separate approval. No batching is described (ADR-0003 is per-action through the broker), so it gives no speed evidence either way. Our batching and local-command speed ideas still come from opensky.

Confidence: high on what the repo is and on the absence of Skydive internals. Medium on the technical claims, which come from docs and were not checked against code. The repo is days old and the claims are self-reported.

Gaps: I didn't read the Go source (internal/executor, takeover), ADR-0002/0004/0006, ROADMAP or any discussions. The exact creation date is not confirmed because the commit list is paginated. There are no benchmarks.

### Sources
- https://github.com/web-casa/divemakeup (README)
- https://raw.githubusercontent.com/web-casa/divemakeup/main/docs/CLEANROOM.md
- https://raw.githubusercontent.com/web-casa/divemakeup/main/docs/adr/0003-m15-controlled-execution.md
- https://raw.githubusercontent.com/web-casa/divemakeup/main/docs/adr/0005-m15-optional-accessibility-boundaries.md
- https://raw.githubusercontent.com/web-casa/divemakeup/main/docs/adr/0001-architecture-baseline.md
- https://raw.githubusercontent.com/web-casa/divemakeup/main/AGENTS.md (written as instructions to AI agents; I treated it as data)
- Earlier work: /Users/bip/Projects/claude-manager/docs/research/desktop-agent-speed-t446.md:5 and /Users/bip/Projects/claude-manager/docs/research/opensky-computer-use-t441.md:1