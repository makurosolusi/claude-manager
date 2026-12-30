// The real code of a dashboard page, bundled by voice.lease.world.ts so that each page there has its own copy.
export { ManagersSocket } from "../src/web/lib/managers.socket.ts";
export { claimClips, clipHeld, listenVoice, noteInput, PREF_EVENT, setBrowserVoice, talking, tellPage } from "../src/web/lib/voice.browser.ts";
export { onStorage } from "../src/web/lib/use.voice.seen.ts";
export { clipQueued, givenClips } from "../src/web/lib/voice.given.ts";
export { openTabAudio } from "../src/web/lib/voice.unlock.ts";
export { getSpeech, pausedByOwner, pauseSpeech, resumeSpeech } from "../src/web/lib/voice.stop.ts";
